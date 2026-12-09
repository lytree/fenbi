using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;

namespace QBank.Server.Http;

/// <summary>
/// 自动发现共用的「对外地址」解析（docs/21 §16）：UDP 应答与 mDNS 广告必须报同一个端口，
/// 否则客户端按其中一路连上来会打到不存在的服务上。
///
/// 端口一律取 Kestrel 实际监听地址（`ApplicationStarted` 之后才定下来），不写死 8787；
/// 只有监听地址为空时才退回 `urls` / `ASPNETCORE_URLS`。
/// </summary>
internal static class DiscoveryEndpoints
{
    internal readonly record struct Endpoint(bool Tls, int Port)
    {
        public string Scheme => Tls ? "https" : "http";

        public string Url => $"{Scheme}://+:{Port}";
    }

    /// <summary>发布时 CI 用 <c>-p:Version=</c> 注入；本地开发是 1.0.0。</summary>
    public static string Version =>
        typeof(DiscoveryEndpoints).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";

    public static async Task<IReadOnlyList<Endpoint>> ResolveAsync(
        IServer server,
        IConfiguration config,
        IHostApplicationLifetime lifetime,
        ILogger logger,
        bool warnLoopbackOnly,
        CancellationToken cancellationToken)
    {
        try
        {
            await WaitForStartedAsync(lifetime, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return Array.Empty<Endpoint>();
        }

        IReadOnlyList<string> urls =
            server.Features.Get<IServerAddressesFeature>()?.Addresses?.ToList()
            ?? (IReadOnlyList<string>)Array.Empty<string>();

        if (urls.Count == 0)
        {
            var configured = config["urls"] ?? Environment.GetEnvironmentVariable("ASPNETCORE_URLS");
            if (!string.IsNullOrWhiteSpace(configured))
            {
                urls = configured.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            }
        }

        var endpoints = new List<Endpoint>();
        var loopbackOnly = urls.Count > 0;
        foreach (var raw in urls)
        {
            if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)) continue;
            if (uri.Scheme is not ("http" or "https")) continue;
            if (uri.Port is <= 0 or > 65535) continue;

            var host = uri.Host.Trim('[', ']');
            if (host is not ("127.0.0.1" or "localhost" or "::1")) loopbackOnly = false;

            var endpoint = new Endpoint(uri.Scheme == "https", uri.Port);
            if (!endpoints.Contains(endpoint)) endpoints.Add(endpoint);
        }

        // 只听回环时手机根本连不上：这里只提醒，不改变行为（本机浏览器照常可用）。
        if (warnLoopbackOnly && loopbackOnly && endpoints.Count > 0)
        {
            logger.LogWarning(
                "[qbank] 当前只监听回环地址，局域网客户端无法连接；" +
                "请用 ASPNETCORE_URLS=http://0.0.0.0:8787（或 --urls）启动后再用自动发现");
        }

        return endpoints;
    }

    private static Task WaitForStartedAsync(IHostApplicationLifetime lifetime, CancellationToken cancellationToken)
    {
        if (lifetime.ApplicationStarted.IsCancellationRequested) return Task.CompletedTask;

        var tcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        lifetime.ApplicationStarted.Register(() => tcs.TrySetResult());
        cancellationToken.Register(() => tcs.TrySetCanceled(cancellationToken));
        return tcs.Task;
    }
}
