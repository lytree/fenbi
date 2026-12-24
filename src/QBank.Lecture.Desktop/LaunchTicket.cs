using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace QBank.Lecture;
public record LaunchTicket(string Profile, string Ticket)
{
    public static Uri NormalizeOrigin(string input)
    {
        if (!Uri.TryCreate(input.Trim(), UriKind.Absolute, out var u) ||
            u.Scheme is not ("http" or "https") || u.UserInfo.Length != 0 ||
            u.AbsolutePath != "/" || u.Query.Length != 0 || u.Fragment.Length != 0)
            throw new ArgumentException("请输入中心服务器 origin（不含 /web/ 路径、账号、查询或片段）。");
        bool loopback = u.IdnHost.Equals("localhost",StringComparison.OrdinalIgnoreCase) ||
            IPAddress.TryParse(u.IdnHost.Trim('[',']'), out var ip) && IPAddress.IsLoopback(ip);
        if (u.Scheme == "http" && !loopback) throw new ArgumentException("非回环服务器必须使用 HTTPS。");
        return new Uri(u.GetLeftPart(UriPartial.Authority).ToLowerInvariant());
    }
    public static string ProfileFor(Uri origin) => Base64Url(SHA256.HashData(Encoding.UTF8.GetBytes(origin.GetLeftPart(UriPartial.Authority).ToLowerInvariant())));
    public static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    public static LaunchTicket Parse(string raw)
    {
        if (raw.Length>256 || !raw.StartsWith("qbank-lecture://launch?", StringComparison.Ordinal) ||
            raw.Any(char.IsControl)) throw new ArgumentException("无效讲题链接");
        var pairs = raw["qbank-lecture://launch?".Length..].Split('&');
        if (pairs.Length != 3) throw new ArgumentException("无效讲题链接");
        var dict = new Dictionary<string,string>(StringComparer.Ordinal);
        foreach (var pair in pairs)
        {
            var p=pair.Split('=');
            if (p.Length!=2 || p[0] is not ("v" or "profile" or "ticket") || !dict.TryAdd(p[0],p[1]))
                throw new ArgumentException("无效讲题链接");
        }
        if (!dict.TryGetValue("v",out var version) || version!="1" ||
            !dict.TryGetValue("profile",out var profile) || !Valid32(profile) ||
            !dict.TryGetValue("ticket",out var ticket) || !Valid32(ticket)) throw new ArgumentException("无效讲题链接");
        return new(profile,ticket);
    }
    private static bool Valid32(string v)
    {
        if (!Regex.IsMatch(v, "^[A-Za-z0-9_-]{43}$",RegexOptions.CultureInvariant)) return false;
        try { var b=Convert.FromBase64String(v.Replace('-','+').Replace('_','/')+"="); return b.Length==32 && Base64Url(b)==v; }
        catch(FormatException){return false;}
    }
}
