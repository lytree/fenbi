using System.Text.Json;
using System.Text.RegularExpressions;

namespace QBank.Server.Domain;

/// <summary>Checks only the explicit masked poem projection, never reads reference text to infer anchors.</summary>
public static class PoemInlineProjection
{
    public static bool HasExplicitProperty(string json)
    {
        try {
            using var doc=JsonDocument.Parse(json);
            return doc.RootElement.ValueKind==JsonValueKind.Object&&doc.RootElement.TryGetProperty("poemInline",out _);
        } catch(JsonException) { return false; }
    }
    public static bool ValidIfPresent(string json, string type, string stem, string material)
    {
        if (string.IsNullOrWhiteSpace(json)) return true;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("poemInline", out var p)) return true;
            if (type != "fill" || !string.IsNullOrWhiteSpace(material) || p.ValueKind != JsonValueKind.Object ||
                !p.EnumerateObject().Select(x => x.Name).OrderBy(x => x, StringComparer.Ordinal).SequenceEqual(new[] {"fingerprint","source","version"}) ||
                !Number(p,"version",1) || !Text(p,"source","stem") || !Number(root,"version",1) || !Text(root,"kind","blanks") ||
                root.TryGetProperty("cloze",out var cloze) && cloze.ValueKind == JsonValueKind.True ||
                !root.TryGetProperty("blankIds",out var raw) || raw.ValueKind != JsonValueKind.Array)
                return false;
            var ids = raw.EnumerateArray().Select(x => x.ValueKind == JsonValueKind.String ? x.GetString() ?? "" : "").ToArray();
            if (ids.Length is <1 or >30 || !Number(root,"expectedCount",ids.Length) ||
                ids.Any(id=>!Regex.IsMatch(id,"^[A-Za-z][A-Za-z0-9_-]{0,31}$")) || ids.Distinct(StringComparer.Ordinal).Count()!=ids.Length)
                return false;
            var marks = Regex.Matches(stem, @"\[([0-9]+)\]");
            return marks.Count==ids.Length && marks.Cast<Match>().Select((m,i)=>m.Groups[1].Value==(i+1).ToString()).All(x=>x) &&
                Text(p,"fingerprint",Fingerprint(stem,ids));
        }
        catch (JsonException) { return false; }
    }
    public static string Fingerprint(string stem, string[] ids)
    {
        var source = stem.Length + ":" + stem + string.Concat(ids.Select(id=>id.Length+":"+id));
        ulong n=14695981039346656037UL;
        foreach(var c in source) n=unchecked((n ^ c)*1099511628211UL);
        return n.ToString("x16");
    }
    private static bool Number(JsonElement o,string key,int value)=>o.TryGetProperty(key,out var n)&&n.ValueKind==JsonValueKind.Number&&n.TryGetInt32(out var v)&&v==value;
    private static bool Text(JsonElement o,string key,string value)=>o.TryGetProperty(key,out var n)&&n.ValueKind==JsonValueKind.String&&n.GetString()==value;
}
