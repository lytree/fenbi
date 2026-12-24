using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting.Server;

namespace QBank.Server.Http;

/// <summary>
/// 局域网自动发现之一：UDP 广播应答（docs/21 §16）。
///
/// 客户端往各网卡广播地址发 `QBANK/1 DISCOVER`，这里回「机器名 + 实际监听端口」，
/// 客户端拿「报文源 IP + port」拼出可登录的服务地址，不用再手输 IP。
///
/// 与 <see cref="MdnsAdvertiserService"/> 互补：这里的广播不依赖 mDNS 实现，
/// 那边则让 dns-sd / Avahi / Bonjour 这类现成工具也能看到服务端。
///
/// 端口：UDP 48787（<c>Discovery:Port</c> 可改），<c>Discovery:Enabled=false</c> 可整体关闭。
/// </summary>
public sealed class DiscoveryService : BackgroundService
{
    public const int DefaultPort = 48787;
    public const string Magic = "QBANK/1 DISCOVER";

    private const string AppId = "qbank";
    private const int Proto = 1;

    private static readonly byte[] MagicBytes = System.Text.Encoding.ASCII.GetBytes(Magic);

    private readonly IConfiguration _config;
    private readonly IServer _server;
    private readonly IHostApplicationLifetime _lifetime;
    private readonly ILogger<DiscoveryService> _logger;

    public DiscoveryService(
        IConfiguration config,
        IServer server,
        IHostApplicationLifetime lifetime,
        ILogger<DiscoveryService> logger)
    {
        _config = config;
        _server = server;
        _lifetime = lifetime;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_config.GetValue("Discovery:Enabled", true))
        {
            _logger.LogInformation("[qbank] 局域网自动发现已关闭（Discovery:Enabled=false）");
            return;
        }

        var port = _config.GetValue("Discovery:Port", DefaultPort);
        if (port is <= 0 or > 65535)
        {
            _logger.LogWarning("[qbank] Discovery:Port={Port} 不合法，已跳过自动发现", port);
            return;
        }

        var endpoints = await DiscoveryEndpoints.ResolveAsync(
            _server, _config, _lifetime, _logger, warnLoopbackOnly: true, stoppingToken);
        if (endpoints.Count == 0)
        {
            _logger.LogWarning("[qbank] 没有解析到 HTTP 监听地址，已跳过自动发现");
            return;
        }

        UdpClient udp;
        try
        {
            udp = new UdpClient(AddressFamily.InterNetwork);
            // 允许与「同机第二次启动」共用端口：抢不到就安静跳过，不影响主服务。
            udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            udp.Client.Bind(new IPEndPoint(IPAddress.Any, port));
            udp.EnableBroadcast = true;
        }
        catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
        {
            _logger.LogWarning("[qbank] UDP {Port} 绑定失败，已跳过自动发现：{Message}", port, ex.Message);
            return;
        }

        var reply = BuildReply(endpoints);
        _logger.LogInformation(
            "[qbank] 局域网自动发现已开启：UDP {Port}，广告 {Targets}（防火墙需放行 UDP {Port}）",
            port, string.Join(", ", endpoints.Select(e => e.Url)), port);

        using (udp)
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                IPEndPoint remote;
                byte[] payload;
                try
                {
                    var packet = await udp.ReceiveAsync(stoppingToken);
                    remote = packet.RemoteEndPoint;
                    payload = packet.Buffer;
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (SocketException ex)
                {
                    // Windows 上收到 ICMP 端口不可达后，下一次 Receive 会抛 ConnectionReset；
                    // 这不是致命错误，继续等下一条探测包即可。
                    _logger.LogDebug("[qbank] 自动发现接收异常（忽略）：{Message}", ex.Message);
                    continue;
                }

                if (!LooksLikeProbe(payload)) continue;

                try
                {
                    await udp.SendAsync(reply, remote, stoppingToken);
                }
                catch (Exception ex) when (ex is SocketException or OperationCanceledException)
                {
                    _logger.LogDebug("[qbank] 自动发现应答失败（忽略）：{Message}", ex.Message);
                }
            }
        }
    }

    // ---------------------------------------------------------------- 协议

    private static bool LooksLikeProbe(ReadOnlySpan<byte> payload)
    {
        if (payload.Length < MagicBytes.Length) return false;
        return payload[..MagicBytes.Length].SequenceEqual(MagicBytes);
    }

    /// <summary>
    /// 应答体：<c>app</c> 让客户端确认对端是本项目（避免把别的 UDP 服务当成服务器），
    /// <c>port</c> / <c>ports</c> 是 Kestrel 实际监听端口，<c>name</c> 用于选择列表里区分多台机器。
    /// </summary>
    private static byte[] BuildReply(IReadOnlyList<DiscoveryEndpoints.Endpoint> endpoints)
    {
        var payload = new
        {
            app = AppId,
            proto = Proto,
            name = Environment.MachineName,
            version = DiscoveryEndpoints.Version,
            port = endpoints[0].Port,
            tls = endpoints[0].Tls,
            ports = endpoints.Select(e => new { port = e.Port, tls = e.Tls }).ToArray(),
        };
        return JsonSerializer.SerializeToUtf8Bytes(payload);
    }
}
