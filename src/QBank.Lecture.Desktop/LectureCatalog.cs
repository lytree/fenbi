using System.Text.RegularExpressions;
using System.Text.Json.Nodes;
using QBank.Rendering;

namespace QBank.Lecture;

/// <summary>Question overview matching Web: exact sequence number or case-insensitive stem summary.</summary>
internal static partial class LectureCatalog
{
    internal const int PageSize=30;
    [GeneratedRegex(@"^#?[0-9]+$")]
    private static partial Regex NumberQuery();
    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();
    private static readonly IReadOnlyDictionary<string,string> NoAssets=new Dictionary<string,string>();
    // The same qtext parser/converter as native rendering; only consume the returned data.
    // No formula generation, asset requests or raw image URLs in the overview.
    private static string Plain(JsonNode? node,string separator=" ")
    {
        if(node is JsonArray array)return string.Join(separator,array.Select(x=>Plain(x)));
        if(node is not JsonObject obj)return "";
        return (string?)obj["type"] switch
        {
            "image" or "missing-image"=>"［图片］",
            "formula"=>(string?)obj["tex"]??"",
            "text" or "code"=>(string?)obj["text"]??"",
            "break"=>" ",
            "paragraph" or "heading" or "strong" or "strike"=>Plain(obj["children"],""),
            "list"=>Plain(obj["items"]),
            "table"=>Plain(obj["rows"]),
            "quote"=>Plain(obj["children"]),
            _=>""
        };
    }
    internal static string Summary(string? stem)
    {
        string text=Spaces().Replace(Plain(PaperMarkdownConverter.Convert(stem,NoAssets,NoAssets))," ").Trim();
        if(text.Length==0)return "题干为空";
        return text.Length>160?text[..160]+"…":text;
    }
    internal static int[] Filter(string[] summaries,string? query)
    {
        string term=(query??"").Trim();
        bool numbered=NumberQuery().IsMatch(term);
        int number=numbered&&int.TryParse(term.TrimStart('#'),out int n)?n:-1;
        return Enumerable.Range(0,summaries.Length).Where(i=>term.Length==0||(numbered?i+1==number:summaries[i].Contains(term,StringComparison.OrdinalIgnoreCase))).ToArray();
    }
}
