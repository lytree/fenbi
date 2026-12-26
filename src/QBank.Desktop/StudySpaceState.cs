using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace QBank.Desktop;

/// <summary>本机学习空间身份独立于 WebView origin；状态仅含安装 ID、来源和中心地址，不含会话。</summary>
internal sealed class StudySpaceState
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly string _path;
    private readonly object _gate = new();
    private Settings _settings;

    private sealed record Settings(string InstallationId, string LocalOrigin, string? PreviousOrigin, string? CenterOrigin);
    internal sealed record Info(string InstallationId, string LocalOrigin, string? PreviousOrigin, string? CenterOrigin, bool EmbeddedCenter);

    private StudySpaceState(string path, Settings settings)
    {
        _path = path;
        _settings = settings;
    }

    public static StudySpaceState Open(string dataDir, string localOrigin)
    {
        Directory.CreateDirectory(dataDir);
        var path = Path.Combine(dataDir, "study-space.json");
        var settings = File.Exists(path)
            ? JsonSerializer.Deserialize<Settings>(File.ReadAllText(path), JsonOptions)
                ?? throw new InvalidDataException("学习空间配置为空，不能重新认领原有数据。")
            : new Settings(Guid.NewGuid().ToString("D"), localOrigin, null, null);
        if (!Guid.TryParseExact(settings.InstallationId, "D", out _))
            throw new InvalidDataException("学习空间安装标识无效，原学习数据已保留。");
        if (!string.Equals(settings.LocalOrigin, localOrigin, StringComparison.Ordinal))
            settings = settings with { PreviousOrigin = settings.LocalOrigin, LocalOrigin = localOrigin };
        var state = new StudySpaceState(path, settings);
        state.Save(settings);
        return state;
    }

    public Info Read()
    {
        lock (_gate)
            return new Info(_settings.InstallationId, _settings.LocalOrigin, _settings.PreviousOrigin, _settings.CenterOrigin,
                OperatingSystem.IsWindows());
    }

    public void RememberCenter(Uri origin)
    {
        lock (_gate) Save(_settings with { CenterOrigin = origin.GetLeftPart(UriPartial.Authority) });
    }

    private void Save(Settings settings)
    {
        var temporary = _path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(settings, JsonOptions));
            File.Move(temporary, _path, true);
            _settings = settings;
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    // 禁止 URL 携带用户信息、任意路径、查询或片段。仅接收服务器来源，再自行定位 /client/。
    public static bool TryCenterOrigin(string? input, out Uri origin)
    {
        origin = null!;
        if (string.IsNullOrWhiteSpace(input) || input.Length > 2048 || input.Contains((char)0x5c) ||
            !Uri.TryCreate(input.Trim(), UriKind.Absolute, out var value) ||
            value.Scheme is not ("https" or "http") || string.IsNullOrEmpty(value.Host) ||
            !string.IsNullOrEmpty(value.UserInfo) || value.AbsolutePath != "/" ||
            !string.IsNullOrEmpty(value.Query) || !string.IsNullOrEmpty(value.Fragment))
            return false;
        origin = new Uri(value.GetLeftPart(UriPartial.Authority) + "/");
        return true;
    }

    public static Uri ClientUri(Uri origin) => new(origin, "/client/");
    public static bool SameOrigin(Uri origin, string? candidate)
    {
        if (candidate is null || !Uri.TryCreate(candidate, UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme == "blob" && Uri.TryCreate(candidate[5..], UriKind.Absolute, out var inner)) uri = inner;
        return uri.Scheme == origin.Scheme && uri.IdnHost == origin.IdnHost && uri.Port == origin.Port &&
            uri.UserInfo.Length == 0;
    }

    public static string CenterProfile(string dataDir, Uri origin)
    {
        // 按中心 origin 使用独立 WebView2 profile；本机 Wails profile、其他中心均不可见。
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(origin.GetLeftPart(UriPartial.Authority))));
        return Path.Combine(dataDir, "study-center-profiles", key);
    }

    public static bool IsLocalRequest(HttpContext context, string localOrigin, bool requireOrigin)
    {
        var remote = context.Connection.RemoteIpAddress;
        if (remote is null || (!IPAddress.IsLoopback(remote) &&
            !(remote.IsIPv4MappedToIPv6 && IPAddress.IsLoopback(remote.MapToIPv4())))) return false;

        // Fetch Metadata 不由脚本设定；拒绝跨站浏览器访问和 Host/DNS rebinding。
        if (context.Request.Headers["Sec-Fetch-Site"].ToString() != "same-origin") return false;
        if (!string.Equals(context.Request.Scheme + "://" + context.Request.Host.Value, localOrigin, StringComparison.OrdinalIgnoreCase))
            return false;
        var suppliedOrigin = context.Request.Headers.Origin.ToString();
        return (suppliedOrigin.Length == 0 && !requireOrigin) ||
            string.Equals(suppliedOrigin, localOrigin, StringComparison.Ordinal);
    }

    public static void Map(WebApplication app, StudySpaceState state, string dataDir, Action<Uri, string>? launch = null, bool hideCenterForQa = false)
    {
        app.MapGet("/desktop/study-space", (HttpContext context) =>
        {
            ProtectResponse(context);
            return IsLocalRequest(context, state.Read().LocalOrigin, false)
                ? (IResult)Results.Json(state.Read()) : Results.NotFound();
        });
        app.MapPost("/desktop/study-space/center", async Task<IResult> (HttpContext context) =>
        {
            ProtectResponse(context);
            var local = state.Read().LocalOrigin;
            if (!IsLocalRequest(context, local, true)) return Results.NotFound();
            if (context.Request.ContentLength is > 4096 || !context.Request.HasJsonContentType())
                return Results.BadRequest(new { error = "中心地址需要 JSON 格式。" });
            if (context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
                limit.MaxRequestBodySize = 4096;
            JsonElement body;
            try { body = await context.Request.ReadFromJsonAsync<JsonElement>(cancellationToken: context.RequestAborted); }
            catch (Exception ex) when (ex is JsonException or BadHttpRequestException) { return Results.BadRequest(new { error = "中心地址格式无效。" }); }
            if (body.ValueKind != JsonValueKind.Object || !body.TryGetProperty("centerOrigin", out var value) ||
                value.ValueKind != JsonValueKind.String || !TryCenterOrigin(value.GetString(), out var origin) ||
                (SameOrigin(origin, local) || (origin.IsLoopback && origin.Port == new Uri(local).Port)))
                return Results.BadRequest(new { error = "请输入不同于本机的 HTTP(S) 中心来源（不要包含用户名、路径或凭据）。" });

            try
            {
                // 不从本机会话/URL复制用户名或 token。Windows 独立进程不共享 Wails 原生桥。
                state.RememberCenter(origin);
                if (launch is not null) launch(origin, dataDir);
                else Launch(origin, dataDir, hideCenterForQa);
                return Results.Json(new { ok = true, embeddedCenter = OperatingSystem.IsWindows() });
            }
            catch (Exception ex) when (ex is IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                return Results.Problem("无法打开中心学习空间，请重试。", statusCode: 503);
            }
        });
    }

    private static void ProtectResponse(HttpContext context)
    {
        context.Response.Headers.Remove("access-control-allow-origin");
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers["Cross-Origin-Resource-Policy"] = "same-origin";
    }

    private static void Launch(Uri origin, string dataDir, bool qaHidden)
    {
        if (!OperatingSystem.IsWindows())
        {
            Process.Start(new ProcessStartInfo(ClientUri(origin).AbsoluteUri) { UseShellExecute = true })?.Dispose();
            return;
        }
        var executable = Environment.ProcessPath ?? throw new InvalidOperationException("无法启动中心窗口。");
        var start = new ProcessStartInfo(executable) { UseShellExecute = false };
        // 本机 WebView2 的环境覆盖（profile/调试参数）不得传入中心子进程。
        start.Environment.Remove("WEBVIEW2_USER_DATA_FOLDER");
        start.Environment.Remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
        start.Environment.Remove("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
        start.Environment.Remove("WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER");
        start.Environment.Remove("WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER");
        // dotnet QBank.Desktop.dll 和 apphost 两种启动方式。
        if (string.Equals(Path.GetFileNameWithoutExtension(executable), "dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(Assembly.GetEntryAssembly()!.Location);
        start.ArgumentList.Add("--study-center");
        start.ArgumentList.Add(origin.GetLeftPart(UriPartial.Authority));
        start.ArgumentList.Add(CenterProfile(dataDir, origin));
        if (qaHidden) start.ArgumentList.Add("--qa-hidden");
        using var launched = Process.Start(start) ?? throw new InvalidOperationException("无法启动中心窗口。");
    }
}
