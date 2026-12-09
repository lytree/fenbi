using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace QBank.Admin.Services;

/// <summary>服务端健康信息（<c>GET /healthz</c>）。</summary>
public sealed record HealthInfo(bool FormulaReady, bool PaperReady, string Renderer, string TemplateVersion);

/// <summary>题库统计（来自 <c>/v1/libraries</c> 等账号态接口）。</summary>
public sealed record LibraryStats(int Libraries, int Sets, int Papers, int Questions, int Devices, int Snapshots);

/// <summary>登录结果。</summary>
public sealed record LoginResult(bool Ok, string? Error, string? Identifier);

/// <summary>
/// 服务端管理接口客户端。只覆盖管理端需要的几个只读接口：
/// 探活、登录、题库统计；写操作仍然回 Web 管理台做，避免两套编辑逻辑分叉。
///
/// <para>
/// 所有接口都返回 camelCase 的裸 JSON（服务端 <c>Results.Json</c>，没有 <c>Resp&lt;T&gt;</c> 包装），
/// 出错时是 <c>{ error: { code, message } }</c>。
/// </para>
/// </summary>
public sealed class QBankApiClient : IDisposable
{
    private readonly HttpClient _http = new(new SocketsHttpHandler
    {
        // 服务端未来若给 /v1 加压缩，这里先开好自动解压，免得统计页突然读不到
        AutomaticDecompression = System.Net.DecompressionMethods.All,
    })
    {
        Timeout = TimeSpan.FromSeconds(10),
    };

    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web);

    public string? AccessToken { get; private set; }

    public string? Identifier { get; private set; }

    public bool HasToken => !string.IsNullOrEmpty(AccessToken);

    /// <summary>丢掉当前令牌（过期 / 统计接口返回 401 时由调用方触发下一次重新登录）。</summary>
    public void ResetToken()
    {
        AccessToken = null;
        Identifier = null;
    }

    /// <summary>登录：POST /v1/auth/login，拿到 Bearer 令牌。</summary>
    public async Task<LoginResult> LoginAsync(string baseUrl, string identifier, string password, CancellationToken ct = default)
    {
        AccessToken = null;
        Identifier = null;

        try
        {
            using var resp = await _http.PostAsJsonAsync($"{baseUrl.TrimEnd('/')}/v1/auth/login",
                new { identifier, password }, JsonOpts, ct);
            if (!resp.IsSuccessStatusCode)
            {
                var message = await ReadErrorAsync(resp, ct);
                return new LoginResult(false, message, null);
            }

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
            var root = doc.RootElement;
            var token = root.TryGetProperty("accessToken", out var t) ? t.GetString() : null;
            if (string.IsNullOrWhiteSpace(token)) return new LoginResult(false, "服务端没有返回访问令牌", null);

            AccessToken = token;
            Identifier = root.TryGetProperty("identifier", out var id) ? id.GetString() : identifier;
            return new LoginResult(true, null, Identifier);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return new LoginResult(false, "连不上服务端：" + ex.Message, null);
        }
        catch (JsonException)
        {
            return new LoginResult(false, "服务端返回的不是合法 JSON", null);
        }
    }

    /// <summary>健康检查：能拿到渲染能力（公式 / 整卷导出）。</summary>
    public async Task<HealthInfo?> GetHealthAsync(string baseUrl, CancellationToken ct = default)
    {
        try
        {
            using var resp = await _http.GetAsync($"{baseUrl.TrimEnd('/')}/healthz", ct);
            if (!resp.IsSuccessStatusCode) return null;

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
            if (!doc.RootElement.TryGetProperty("rendering", out var rendering)) return null;

            return new HealthInfo(
                ReadBool(rendering, "formula"),
                ReadBool(rendering, "paper"),
                ReadString(rendering, "renderer"),
                ReadString(rendering, "template"));
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// 题库统计：<c>/v1/libraries</c> 已按库返回 setCount / paperCount / questionCount，
    /// 求和即可；设备与快照各取一次列表长度。任一接口失败只把对应项留 0，不整体报错 ——
    /// 概览页要的是「大概多少」，不是一致性快照。
    /// </summary>
    public async Task<LibraryStats?> GetStatsAsync(string baseUrl, CancellationToken ct = default)
    {
        if (!HasToken) return null;

        var baseUri = baseUrl.TrimEnd('/');
        var libraries = await GetArrayAsync($"{baseUri}/v1/libraries", "libraries", ct);
        if (libraries is null) return null;

        var sets = 0;
        var papers = 0;
        var questions = 0;
        foreach (var lib in libraries.Value.EnumerateArray())
        {
            sets += ReadInt(lib, "setCount");
            papers += ReadInt(lib, "paperCount");
            questions += ReadInt(lib, "questionCount");
        }

        var devices = await GetArrayAsync($"{baseUri}/v1/devices", "devices", ct);
        var snapshots = await GetArrayAsync($"{baseUri}/v1/backups/files", "snapshots", ct);

        return new LibraryStats(
            libraries.Value.GetArrayLength(), sets, papers, questions,
            devices?.GetArrayLength() ?? 0,
            snapshots?.GetArrayLength() ?? 0);
    }

    private async Task<JsonElement?> GetArrayAsync(string url, string property, CancellationToken ct)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);

            using var resp = await _http.SendAsync(request, ct);
            if (!resp.IsSuccessStatusCode) return null;

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
            return doc.RootElement.TryGetProperty(property, out var arr) && arr.ValueKind == JsonValueKind.Array
                ? arr.Clone()
                : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>读服务端 <c>{ error: { message } }</c>；读不到就给一句通用文案。</summary>
    private static async Task<string> ReadErrorAsync(HttpResponseMessage resp, CancellationToken ct)
    {
        try
        {
            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
            if (doc.RootElement.TryGetProperty("error", out var err))
            {
                var message = ReadString(err, "message");
                if (!string.IsNullOrWhiteSpace(message)) return message;
            }
        }
        catch { /* 走下面的兜底 */ }

        return (int)resp.StatusCode == 401 ? "账号或密码不正确" : $"服务端返回 {(int)resp.StatusCode}";
    }

    private static bool ReadBool(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    private static int ReadInt(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.TryGetInt32(out var i) ? i : 0;

    private static string ReadString(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    public void Dispose() => _http.Dispose();
}
