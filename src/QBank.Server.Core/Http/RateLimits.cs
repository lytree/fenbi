using System.Security.Cryptography;
using System.Text;

namespace QBank.Server.Http;

/// <summary>
/// 进程内固定窗口限流（docs/21 §13）：
/// 读 600/min、写 120/min、同步 push 60/min、检索 60/min。
///
/// 以设备令牌（无令牌时退回来源 IP）为键，按规则分桶计数；单实例部署够用。
/// 多实例部署时应换成 Redis / 网关限流，否则每个实例各算一份。
/// </summary>
public static class RateLimits
{
    private sealed class Rule(string name, int limit)
    {
        public string Name { get; } = name;
        public int Limit { get; } = limit;
    }

    private sealed class Window
    {
        public long Start { get; set; } = -1;
        public int Count { get; set; }
    }

    private static readonly Rule ReadRule = new("read", 600);
    private static readonly Rule WriteRule = new("write", 120);
    private static readonly Rule SyncPushRule = new("sync_push", 60);
    private static readonly Rule SearchRule = new("search", 60);

    private static readonly Dictionary<string, Window> Windows = new();
    private static readonly object Gate = new();
    private static long _lastSweepWindow = -1;

    // 极端情况下（大量不同 token / IP）字典可能在一个窗口内膨胀到很大；
    // 超过上限先清过期桶，仍超量则整体清空。宁可短暂放宽限流，也不让内存被刷爆。
    private const int MaxWindows = 50_000;

    /// <summary>
    /// 记一次请求；超限返回 false，并给出客户端应等待的秒数。
    /// </summary>
    public static bool TryAcquire(HttpRequest request, long now, out int retryAfterSec, out string ruleName)
    {
        var rule = Classify(request);
        ruleName = rule.Name;
        var window = now / 60_000;
        var key = KeyOf(request) + "|" + rule.Name;

        lock (Gate)
        {
            EnsureCapacity(window);
            if (!Windows.TryGetValue(key, out var bucket))
            {
                bucket = new Window();
                Windows[key] = bucket;
            }
            if (bucket.Start != window)
            {
                bucket.Start = window;
                bucket.Count = 0;
            }
            bucket.Count++;
            Sweep(window);
            if (bucket.Count > rule.Limit)
            {
                var secondsLeft = 60 - (int)((now % 60_000) / 1000);
                retryAfterSec = Math.Max(1, secondsLeft);
                return false;
            }
        }
        retryAfterSec = 0;
        return true;
    }

    /// <summary>同步 push 优先于通用写额度；其余按方法粗分读 / 写，检索单独一档。</summary>
    private static Rule Classify(HttpRequest request)
    {
        var path = request.Path.Value ?? string.Empty;
        if (path.Equals("/v1/sync/push", StringComparison.OrdinalIgnoreCase)) return SyncPushRule;
        if (HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method))
        {
            return path.Contains("search", StringComparison.OrdinalIgnoreCase)
                ? SearchRule
                : ReadRule;
        }
        return WriteRule;
    }

    /// <summary>令牌先哈希再当键，避免把明文令牌留在内存字典里。</summary>
    private static string KeyOf(HttpRequest request)
    {
        var token = Api.Bearer(request);
        if (!string.IsNullOrWhiteSpace(token))
        {
            var hash = SHA256.HashData(Encoding.UTF8.GetBytes(token));
            return "t:" + Convert.ToHexString(hash.AsSpan(0, 8));
        }
        return "ip:" + (request.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown");
    }

    /// <summary>字典达到上限时先清理过期桶；仍然超量则整体清空，防止键空间无限增长。</summary>
    private static void EnsureCapacity(long window)
    {
        if (Windows.Count < MaxWindows) return;
        var stale = Windows
            .Where(pair => pair.Value.Start < window)
            .Select(pair => pair.Key)
            .ToList();
        foreach (var key in stale) Windows.Remove(key);
        if (Windows.Count >= MaxWindows) Windows.Clear();
    }

    /// <summary>每分钟最多清一次，回收两个窗口以前的桶，避免字典随历史请求无限增长。</summary>
    private static void Sweep(long window)
    {
        if (_lastSweepWindow == window) return;
        _lastSweepWindow = window;
        var stale = Windows
            .Where(pair => pair.Value.Start < window - 1)
            .Select(pair => pair.Key)
            .ToList();
        foreach (var key in stale) Windows.Remove(key);
    }
}
