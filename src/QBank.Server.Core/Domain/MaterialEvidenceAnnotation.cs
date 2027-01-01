using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace QBank.Server.Domain;

/// <summary>Annotation only: never impacts scoring or blocks publishing.</summary>
public static class MaterialEvidenceAnnotation
{
    public static string? Warning(string? gradingJson, string? material)
    {
        if (string.IsNullOrWhiteSpace(gradingJson)) return null;
        try
        {
            using var doc=JsonDocument.Parse(gradingJson);
            if (doc.RootElement.ValueKind!=JsonValueKind.Object || !doc.RootElement.TryGetProperty("materialEvidence",out var e))return null;
            if(e.ValueKind!=JsonValueKind.Object || !e.TryGetProperty("version",out var v)||v.ValueKind!=JsonValueKind.Number||!v.TryGetInt32(out var version)||version!=1)return "MATERIAL_EVIDENCE_STALE";
            if(!e.TryGetProperty("state",out var state)||state.ValueKind!=JsonValueKind.String)return "MATERIAL_EVIDENCE_STALE";
            if(state.GetString()=="pending")return "MATERIAL_EVIDENCE_PENDING";
            if(state.GetString()!="linked"||material is null||material.Length>100000||!ValidUnicode(material))return "MATERIAL_EVIDENCE_STALE";
            if(!e.TryGetProperty("start",out var a)||a.ValueKind!=JsonValueKind.Number||!a.TryGetInt32(out int start)||
                !e.TryGetProperty("end",out var b)||b.ValueKind!=JsonValueKind.Number||!b.TryGetInt32(out int end)||
                start<0||end>material.Length||end<=start||end-start>2000||SplitsSurrogate(material,start)||SplitsSurrogate(material,end))return "MATERIAL_EVIDENCE_STALE";
            string quote=material[start..end];
            if(string.IsNullOrWhiteSpace(quote)||!e.TryGetProperty("quote",out var q)||q.ValueKind!=JsonValueKind.String||q.GetString()!=quote||
                !e.TryGetProperty("materialSha256",out var h)||h.ValueKind!=JsonValueKind.String||h.GetString()!=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(material))).ToLowerInvariant())return "MATERIAL_EVIDENCE_STALE";
            return null;
        }
        catch(JsonException){return null;} // existing invalid grading JSON error handles malformed roots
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

