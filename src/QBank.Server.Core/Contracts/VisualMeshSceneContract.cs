using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Text;

namespace QBank.Server.Contracts;

/// <summary>Static geometry publication. Exact reviewed mesh bytes are bound to a server-issued review marker.</summary>
public static class VisualMeshSceneContract
{
    public const int MaxSceneBytes=1024*1024;
    public const int MaxMeshBytes=512*1024;
    private static readonly Regex Id=new("^[A-Za-z0-9_-]{1,64}\\z",RegexOptions.CultureInvariant|RegexOptions.NonBacktracking);
    private static readonly Regex Hash=new("^[a-f0-9]{64}\\z",RegexOptions.CultureInvariant|RegexOptions.NonBacktracking);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Review([property:JsonRequired] string MeshHash,[property:JsonRequired] long ReviewedAt,[property:JsonRequired] string Note);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Scene([property:JsonRequired] int SchemaVersion,[property:JsonRequired] string Kind,
        [property:JsonRequired] string SceneId,[property:JsonRequired] string QuestionGid,[property:JsonRequired] int QuestionRev,
        [property:JsonRequired] int SceneRev,[property:JsonRequired] string[] AssetHashes,[property:JsonRequired] string MeshJson,
        [property:JsonRequired] string MeshHash,[property:JsonRequired] Review? HumanReview);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Mesh([property:JsonRequired] double[][] Vertices,[property:JsonRequired] int[][] Triangles);
    public static string Sha(string text)=>Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
    private static bool Duplicates(JsonElement node)
    {
        if(node.ValueKind==JsonValueKind.Object)
        {
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var p in node.EnumerateObject())if(!seen.Add(p.Name)||Duplicates(p.Value))return true;
        }
        else if(node.ValueKind==JsonValueKind.Array)foreach(var child in node.EnumerateArray())if(Duplicates(child))return true;
        return false;
    }
    private static readonly JsonSerializerOptions JsonOptions=new(JsonSerializerDefaults.Web){PropertyNameCaseInsensitive=false,UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow};
    public static Scene? Parse(JsonElement root)
    {
        try
        {
            if(root.ValueKind!=JsonValueKind.Object||Duplicates(root))return null;
            return root.Deserialize<Scene>(JsonOptions);
        }
        catch(JsonException){return null;}
    }
    private static bool SafeId(string? id)=>id is not null&&Id.IsMatch(id);
    public static bool ValidHash(string? hash)=>hash is not null&&Hash.IsMatch(hash);
    public static bool ValidNote(string? note)=>!string.IsNullOrWhiteSpace(note)&&note.Length<=500&&!note.Any(c=>char.IsControl(c)&&c!='\n'&&c!='\r'&&c!='\t');
    public static string[] Validate(Scene s)
    {
        if(s.SchemaVersion!=1||s.Kind!="static-mesh")return ["VERSION_OR_KIND"];
        if(!SafeId(s.SceneId)||!SafeId(s.QuestionGid)||s.QuestionRev<1||s.SceneRev<1)return ["IDENTITY"];
        if(s.AssetHashes is not {Length:0})return ["RESOURCE_UNSUPPORTED"];
        if(s.MeshJson is null||!ValidHash(s.MeshHash)||Encoding.UTF8.GetByteCount(s.MeshJson)>MaxMeshBytes||Sha(s.MeshJson)!=s.MeshHash)return ["MESH_HASH"];
        if(ParseMesh(s.MeshJson) is null)return ["MESH_GEOMETRY"];
        if(s.HumanReview is { } r&&(r.MeshHash!=s.MeshHash||r.ReviewedAt<=0||!ValidNote(r.Note)))return ["MESH_REVIEW"];
        return [];
    }
    public static Mesh? ParseMesh(string raw)
    {
        if(raw.Length==0||Encoding.UTF8.GetByteCount(raw)>MaxMeshBytes)return null;
        try
        {
            using var doc=JsonDocument.Parse(raw,new JsonDocumentOptions{MaxDepth=8});
            if(doc.RootElement.ValueKind!=JsonValueKind.Object||Duplicates(doc.RootElement))return null;
            var m=doc.RootElement.Deserialize<Mesh>(JsonOptions);
            if(m?.Vertices is not {Length:>=3 and <=4096} vs||m.Triangles is not {Length:>=1 and <=8192} ts||
                vs.Any(v=>v is not {Length:3}||v.Any(n=>!double.IsFinite(n)||Math.Abs(n)>1000)))return null;
            var seen=new HashSet<string>();
            foreach(var t in ts)
            {
                if(t is not {Length:3}||t.Distinct().Count()!=3||t.Any(i=>i<0||i>=vs.Length)||!seen.Add(string.Join(",",t.Order())))return null;
                var a=vs[t[0]];var b=vs[t[1]];var c=vs[t[2]];
                var x=b[0]-a[0];var y=b[1]-a[1];var z=b[2]-a[2];var u=c[0]-a[0];var v=c[1]-a[1];var w=c[2]-a[2];
                if(Math.Abs(y*w-z*v)<1e-12&&Math.Abs(z*u-x*w)<1e-12&&Math.Abs(x*v-y*u)<1e-12)return null;
            }
            return m;
        }
        catch(JsonException){return null;}
    }
}