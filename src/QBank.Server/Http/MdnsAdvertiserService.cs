using System.Text;
using Makaretu.Dns;
using Microsoft.AspNetCore.Hosting.Server;

namespace QBank.Server.Http;

/// <summary>
/// 局域网自动发现之二：mDNS / DNS-SD 广告（docs/21 §16），服务类型 `_qbank._tcp.local`。
///
/// 和 UDP 广播互补：
/// <list type="bullet">
///   <item>dns-sd / Avahi / Bonjour Browser 这类现成工具能直接列出服务端，不用为本项目写客户端；</item>
///   <item>路由器的「广播过滤」常拦广播但不拦组播，mDNS 就成了另一条通路；</item>
///   <item>安卓端也可以用系统 NsdManager 浏览，不必自己解 DNS 报文。</item>
/// </list>
///
/// 记录由 Makaretu.Dns 生成：PTR（服务类型 → 实例）、SRV（实例 → 主机 + 端口）、TXT（app / proto / version / tls）、
/// A / AAAA（主机 → 各网卡地址）。进程退出时发一次 TTL=0 的 goodbye，其他工具会立刻清掉这条记录。
///
/// <c>Discovery:MdnsEnabled=false</c> 可关闭；<c>Discovery:Name</c> 可覆盖实例名（默认机器名）。
/// </summary>
public sealed class MdnsAdvertiserService : BackgroundService
{
    public const string ServiceType = "_qbank._tcp";

    private readonly IConfiguration _config;
    private readonly IServer _server;
    private readonly IHostApplicationLifetime _lifetime;
    private readonly ILogger<MdnsAdvertiserService> _logger;

    public MdnsAdvertiserService(
        IConfiguration config,
        IServer server,
        IHostApplicationLifetime lifetime,
        ILogger<MdnsAdvertiserService> logger)
    {
        _config = config;
        _server = server;
        _lifetime = lifetime;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_config.GetValue("Discovery:MdnsEnabled", true))
        {
            _logger.LogInformation("[qbank] mDNS 广告已关闭（Discovery:MdnsEnabled=false）");
            return;
        }

        var endpoints = await DiscoveryEndpoints.ResolveAsync(
            _server, _config, _lifetime, _logger, warnLoopbackOnly: false, stoppingToken);
        if (endpoints.Count == 0)
        {
            _logger.LogWarning("[qbank] 没有解析到 HTTP 监听地址，已跳过 mDNS 广告");
            return;
        }

        // 优先广告明文 HTTP：局域网里自签 https 会让客户端先撞证书错误。
        var primary = endpoints.FirstOrDefault(e => !e.Tls);
        if (primary.Port == 0) primary = endpoints[0];

        var instance = SanitizeInstanceName(_config["Discovery:Name"] ?? Environment.MachineName);
        ServiceProfile profile;
        MulticastService? mdns = null;
        ServiceDiscovery? discovery = null;
        try
        {
            profile = new ServiceProfile(instance, ServiceType, (ushort)primary.Port);
            profile.AddProperty("app", "qbank");
            profile.AddProperty("proto", "1");
            profile.AddProperty("version", DiscoveryEndpoints.Version);
            profile.AddProperty("tls", primary.Tls ? "1" : "0");
            mdns = new MulticastService();
            discovery = new ServiceDiscovery(mdns);
            mdns.Start();
            discovery.Advertise(profile);
        }
        catch (Exception ex)
        {
            // 5353 被占用、无网卡、权限不足都只会让 mDNS 少一条路，UDP 广播与手填地址照常。
            _logger.LogWarning("[qbank] mDNS 广告启动失败，已跳过：{Message}", ex.Message);
            try { discovery?.Dispose(); } catch { /* 启动失败路径不抛 */ }
            try { mdns?.Dispose(); } catch { /* 启动失败路径不抛 */ }
            return;
        }

        _logger.LogInformation(
            "[qbank] mDNS 广告已开启：{Instance}.{Service}.local → {Scheme}://+:{Port}（app=qbank）",
            instance, ServiceType, primary.Scheme, primary.Port);

        try
        {
            await Task.Delay(Timeout.Infinite, stoppingToken);
        }
        catch (OperationCanceledException)
        {
            // 正常停机
        }

        try
        {
            discovery.Unadvertise(profile);
        }
        catch (Exception ex)
        {
            _logger.LogDebug("[qbank] mDNS goodbye 发送失败（忽略）：{Message}", ex.Message);
        }
        finally
        {
            try { discovery.Dispose(); } catch { /* 停机路径不抛 */ }
            try { mdns.Dispose(); } catch { /* 停机路径不抛 */ }
        }
    }

    /// <summary>
    /// DNS-SD 实例名会成为主机名标签（`&lt;实例&gt;.local`），只保留字母数字与 `-`，
    /// 免得中文机器名 / 空格让部分解析器直接报错。
    /// </summary>
    private static string SanitizeInstanceName(string raw)
    {
        var text = raw.Trim();
        if (text.Length == 0) return "qbank-server";

        var sb = new StringBuilder(text.Length);
        foreach (var ch in text)
        {
            sb.Append(char.IsAsciiLetterOrDigit(ch) || ch == '-' ? ch : '-');
        }

        var cleaned = sb.ToString().Trim('-');
        if (cleaned.Length == 0) cleaned = "qbank-server";
        if (cleaned.Length > 63) cleaned = cleaned[..63].TrimEnd('-');
        return cleaned;
    }
}
