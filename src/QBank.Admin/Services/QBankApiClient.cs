using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Admin.Services;

/// <summary>服务端健康信息（<c>GET /healthz</c>）。</summary>
public sealed record HealthInfo(bool FormulaReady, bool PaperReady, string Renderer, string TemplateVersion);

/// <summary>题库统计（来自 <c>/v1/libraries</c> 等账号态接口）。</summary>
public sealed record LibraryStats(int Libraries, int Sets, int Papers, int Questions, int Devices, int Snapshots);

/// <summary>登录结果。</summary>
public sealed record LoginResult(bool Ok, string? Error, string? Identifier);

/// <summary>导入上传结果（<c>POST /v1/imports</c>）。</summary>
public sealed record ImportUploadResult(string ImportId, string Status, string FileName, string Error);

/// <summary>媒体上传结果（<c>POST /v1/files</c>）。</summary>
public sealed record MediaUploadResult(string Id, string Url, string Name);

/// <summary>导入提交结果（<c>POST /v1/imports/{id}/commit</c>）。</summary>
public sealed record ImportCommitOutcome(
    bool Ok,
    string Error,
    string TargetPaperGid,
    int Created,
    int Updated,
    int Skipped,
    int Invalid,
    int NeedsChoice);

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

    /// <summary>上传 / 导入专用：不设整体超时，大文件按调用方 CancellationToken 控制。</summary>
    private readonly HttpClient _uploadHttp = new(new SocketsHttpHandler
    {
        AutomaticDecompression = System.Net.DecompressionMethods.All,
    })
    {
        Timeout = Timeout.InfiniteTimeSpan,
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
        var raw = await resp.Content.ReadAsStringAsync(ct);
        return ErrorMessage(raw, (int)resp.StatusCode);
    }

    private static string ErrorMessage(string raw, int statusCode)
    {
        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.TryGetProperty("error", out var err))
            {
                var message = ReadString(err, "message");
                if (!string.IsNullOrWhiteSpace(message)) return message;
            }
        }
        catch { /* 走下面的兜底 */ }

        return statusCode == 401 ? "账号或密码不正确" : $"服务端返回 {statusCode}";
    }

    // ---------------------------------------------------------------- 导入 / 媒体上传

    /// <summary>上传题库文件到 <c>POST /v1/imports</c>；服务端只解析，不入库。</summary>
    public async Task<ImportUploadResult?> UploadImportAsync(string baseUrl, string filePath, CancellationToken ct = default)
    {
        if (!HasToken) return null;

        await using var stream = File.OpenRead(filePath);
        using var form = new MultipartFormDataContent();
        using var content = new StreamContent(stream);
        content.Headers.ContentType = new MediaTypeHeaderValue(GuessContentType(filePath));
        form.Add(content, "file", Path.GetFileName(filePath));

        using var request = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl.TrimEnd('/')}/v1/imports")
        {
            Content = form,
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);

        using var resp = await _uploadHttp.SendAsync(request, ct);
        var raw = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
        {
            return new ImportUploadResult("", "failed", Path.GetFileName(filePath),
                ErrorMessage(raw, (int)resp.StatusCode));
        }

        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        return new ImportUploadResult(
            ReadString(root, "importId"),
            ReadString(root, "status"),
            ReadString(root, "fileName"),
            ReadString(root, "error"));
    }

    /// <summary>读取一次导入任务（候选题目 + 文件级问题）。</summary>
    public async Task<JsonObject?> GetImportAsync(string baseUrl, string importId, CancellationToken ct = default)
    {
        if (!HasToken || string.IsNullOrWhiteSpace(importId)) return null;

        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"{baseUrl.TrimEnd('/')}/v1/imports/{Uri.EscapeDataString(importId)}");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);

        using var resp = await _uploadHttp.SendAsync(request, ct);
        if (!resp.IsSuccessStatusCode) return null;
        var raw = await resp.Content.ReadAsStringAsync(ct);
        return JsonNode.Parse(raw) as JsonObject;
    }

    /// <summary>确认导入：整批原子提交到服务端题库。</summary>
    public async Task<ImportCommitOutcome> CommitImportAsync(
        string baseUrl, string importId, JsonObject payload, CancellationToken ct = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"{baseUrl.TrimEnd('/')}/v1/imports/{Uri.EscapeDataString(importId)}/commit")
        {
            Content = JsonContent.Create(payload, options: JsonOpts),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);

        using var resp = await _uploadHttp.SendAsync(request, ct);
        var raw = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
        {
            return new ImportCommitOutcome(false, ErrorMessage(raw, (int)resp.StatusCode), "", 0, 0, 0, 0, 0);
        }

        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        var created = 0;
        var updated = 0;
        var skipped = 0;
        var invalid = 0;
        var needsChoice = 0;
        if (root.TryGetProperty("results", out var results) && results.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in results.EnumerateArray())
            {
                switch (ReadString(item, "action"))
                {
                    case "created": created += 1; break;
                    case "updated": updated += 1; break;
                    case "skipped": skipped += 1; break;
                    case "invalid": invalid += 1; break;
                    case "needs_choice": needsChoice += 1; break;
                }
            }
        }

        return new ImportCommitOutcome(true, "", ReadString(root, "targetPaperGid"),
            created, updated, skipped, invalid, needsChoice);
    }

    /// <summary>上传一张图片 / 音频 / 视频到 <c>POST /v1/files</c>。</summary>
    public async Task<MediaUploadResult?> UploadMediaAsync(string baseUrl, string filePath, CancellationToken ct = default)
    {
        if (!HasToken) return null;

        await using var stream = File.OpenRead(filePath);
        using var form = new MultipartFormDataContent();
        using var content = new StreamContent(stream);
        content.Headers.ContentType = new MediaTypeHeaderValue(GuessContentType(filePath));
        form.Add(content, "file", Path.GetFileName(filePath));
        form.Add(new StringContent(Path.GetFileName(filePath)), "name");

        using var request = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl.TrimEnd('/')}/v1/files")
        {
            Content = form,
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);

        using var resp = await _uploadHttp.SendAsync(request, ct);
        if (!resp.IsSuccessStatusCode) return null;
        var raw = await resp.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        return new MediaUploadResult(ReadString(root, "id"), ReadString(root, "url"), ReadString(root, "name"));
    }

    /// <summary>把整库备份 zip 上传到服务端云端备份（<c>POST /v1/backups/files</c>）。</summary>
    public async Task<string?> UploadBackupAsync(
        string baseUrl, string filePath, string manifestJson, CancellationToken ct = default)
    {
        if (!HasToken) return null;

        await using var stream = File.OpenRead(filePath);
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl.TrimEnd('/')}/v1/backups/files")
        {
            Content = new StreamContent(stream),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", AccessToken);
        request.Headers.Add("x-qbank-manifest",
            Convert.ToBase64String(Encoding.UTF8.GetBytes(manifestJson)));
        request.Headers.Add("x-qbank-device", "admin-desktop");
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/zip");

        using var resp = await _uploadHttp.SendAsync(request, ct);
        if (!resp.IsSuccessStatusCode) return null;
        var raw = await resp.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(raw);
        return ReadString(doc.RootElement, "id");
    }

    internal static string GuessContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".csv" => "text/csv",
        ".tsv" => "text/tab-separated-values",
        ".txt" => "text/plain",
        ".zip" => "application/zip",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".heic" => "image/heic",
        ".svg" => "image/svg+xml",
        ".mp3" => "audio/mpeg",
        ".m4a" => "audio/mp4",
        ".wav" => "audio/wav",
        ".mp4" => "video/mp4",
        ".mov" => "video/quicktime",
        _ => "application/octet-stream",
    };

    private static bool ReadBool(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    private static int ReadInt(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.TryGetInt32(out var i) ? i : 0;

    private static string ReadString(JsonElement el, string name) =>
        el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    public void Dispose()
    {
        _http.Dispose();
        _uploadHttp.Dispose();
    }
}
