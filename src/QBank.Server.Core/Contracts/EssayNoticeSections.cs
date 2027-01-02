using System.Text.Json;
namespace QBank.Server.Contracts;

/// <summary>Explicit, private input projection. The canonical answer remains plain text.</summary>
public sealed record EssayNoticeSections(string Title, string Salutation, string Body, string Signature)
{
    public const string Format="notice-v1";
    public string Compose() => string.Join("\n",Title,Salutation,Body,Signature);
    public static EssayNoticeSections? Parse(JsonElement value,string text)
    {
        if(value.ValueKind!=JsonValueKind.Object)return null;
        var fields=new Dictionary<string,string>(StringComparer.Ordinal);
        foreach(var p in value.EnumerateObject())
            if(p.Name is not ("title" or "salutation" or "body" or "signature")||p.Value.ValueKind!=JsonValueKind.String||!fields.TryAdd(p.Name,p.Value.GetString()!))return null;
        if(fields.Count!=4)return null;
        var sections=new EssayNoticeSections(fields["title"],fields["salutation"],fields["body"],fields["signature"]);
        return sections.Compose()==text?sections:null;
    }
    public static EssayNoticeSections? ParseStored(string? json,string text)
    {
        if(json is null)return null;
        try{using var doc=JsonDocument.Parse(json);return Parse(doc.RootElement,text);}
        catch(JsonException){return null;}
    }
}
