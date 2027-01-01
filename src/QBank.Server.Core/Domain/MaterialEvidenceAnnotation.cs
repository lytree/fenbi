using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace QBank.Server.Domain;

/// <summary>Annotation only: never impacts scoring. Explicitly unresolved v2 stale references block publishing.</summary>
public static class MaterialEvidenceAnnotation
{
    public static bool BlocksPublish(string? gradingJson,string? material)
    {
        if(string.IsNullOrWhiteSpace(gradingJson))return false;
        try{
            using var doc=JsonDocument.Parse(gradingJson);
            return doc.RootElement.ValueKind==JsonValueKind.Object&&doc.RootElement.TryGetProperty("materialEvidence",out var raw)&&
                IsVersion(raw,2)&&CheckV2(raw,material)=="MATERIAL_EVIDENCE_STALE";
        }catch(JsonException){return false;}
    }
    public static string? Warning(string? gradingJson,string? material)
    {
        if(string.IsNullOrWhiteSpace(gradingJson))return null;
        try{
            using var doc=JsonDocument.Parse(gradingJson);
            if(doc.RootElement.ValueKind!=JsonValueKind.Object||!doc.RootElement.TryGetProperty("materialEvidence",out var raw))return null;
            if(IsVersion(raw,2))return CheckV2(raw,material);
            if(!IsVersion(raw,1))return "MATERIAL_EVIDENCE_STALE";
            if(State(raw)=="pending")return "MATERIAL_EVIDENCE_PENDING";
            return ValidAnchor(raw,material)?null:"MATERIAL_EVIDENCE_STALE";
        }catch(JsonException){return null;}
    }
    private static string? CheckV2(JsonElement raw,string? material)
    {
        if(!raw.TryGetProperty("refs",out var refs)||refs.ValueKind!=JsonValueKind.Array||refs.GetArrayLength() is <1 or >64)
            return "MATERIAL_EVIDENCE_STALE";
        var ids=new HashSet<string>(StringComparer.Ordinal);
        bool pending=false;
        foreach(var entry in refs.EnumerateArray()){
            if(entry.ValueKind!=JsonValueKind.Object||!entry.TryGetProperty("id",out var key)||key.ValueKind!=JsonValueKind.String||
                key.GetString() is not {Length:>0 and <=64} id||id.Any(c=>!char.IsAsciiLetterOrDigit(c)&&c!='_'&&c!='-')||!ids.Add(id))
                return "MATERIAL_EVIDENCE_STALE";
            if(State(entry)=="pending"){
                // No stale quote, offsets or editor-only content in shared published grading metadata.
                if(entry.EnumerateObject().Any(p=>p.Name is not ("id" or "state")))return "MATERIAL_EVIDENCE_STALE";
                pending=true;continue;
            }
            if(!ValidAnchor(entry,material))return "MATERIAL_EVIDENCE_STALE";
        }
        return pending?"MATERIAL_EVIDENCE_PENDING":null;
    }
    private static bool IsVersion(JsonElement raw,int version)=>raw.ValueKind==JsonValueKind.Object&&
        raw.TryGetProperty("version",out var v)&&v.ValueKind==JsonValueKind.Number&&v.TryGetInt32(out var n)&&n==version;
    private static string? State(JsonElement raw)=>raw.ValueKind==JsonValueKind.Object&&raw.TryGetProperty("state",out var s)&&s.ValueKind==JsonValueKind.String?s.GetString():null;
    private static bool ValidAnchor(JsonElement e,string? material)
    {
        if(State(e)!="linked"||material is null||material.Length>100000||!ValidUnicode(material))return false;
        if(!e.TryGetProperty("start",out var a)||a.ValueKind!=JsonValueKind.Number||!a.TryGetInt32(out int start)||
            !e.TryGetProperty("end",out var b)||b.ValueKind!=JsonValueKind.Number||!b.TryGetInt32(out int end)||
            start<0||end>material.Length||end<=start||end-start>2000||SplitsSurrogate(material,start)||SplitsSurrogate(material,end))return false;
        string quote=material[start..end];
        return !string.IsNullOrWhiteSpace(quote)&&e.TryGetProperty("quote",out var q)&&q.ValueKind==JsonValueKind.String&&q.GetString()==quote&&
            e.TryGetProperty("materialSha256",out var h)&&h.ValueKind==JsonValueKind.String&&h.GetString()==Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(material))).ToLowerInvariant();
    }
    private static bool ValidUnicode(string value)
    {
        for(int i=0;i<value.Length;i++)
        {
            if(char.IsHighSurrogate(value[i]))
            {
                if(++i>=value.Length||!char.IsLowSurrogate(value[i]))return false;
            }
            else if(char.IsLowSurrogate(value[i]))return false;
        }
        return true;
    }
    private static bool SplitsSurrogate(string value,int index)=>index>0&&index<value.Length&&char.IsHighSurrogate(value[index-1])&&char.IsLowSurrogate(value[index]);
}
