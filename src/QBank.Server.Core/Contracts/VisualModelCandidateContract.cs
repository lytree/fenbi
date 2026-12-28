using System.Text.Json;
using System.Text.Json.Serialization;

namespace QBank.Server.Contracts;

/// <summary>G7 synthetic geometry only. Output is a bounded candidate, never a published annotation or answer.</summary>
public static class VisualModelCandidateContract
{
    public const int MaxInputBytes=2048;
    public const int MaxOutputBytes=128*1024;
    public sealed record Parameters(int QuestionRev,string SolidKind,int Scale);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Mesh([property:JsonRequired] double[][] Vertices,[property:JsonRequired] int[][] Triangles);
    private static readonly HashSet<string> Kinds=new(StringComparer.Ordinal){"tetrahedron","triangular-prism","square-pyramid","octahedron"};
    public static Parameters? ParseParameters(JsonElement root,bool dispatch,out string token)
    {
        token="";
        if(root.ValueKind!=JsonValueKind.Object)return null;
        var keys=new HashSet<string>(StringComparer.Ordinal){"schemaVersion","questionRev","solidKind","scale"};
        if(dispatch){keys.Add("authorizationToken");keys.Add("authorized");}
        foreach(var prop in root.EnumerateObject())if(!keys.Remove(prop.Name))return null;
        if(keys.Count!=0||!Integer(root,"schemaVersion",out var schema)||schema!=1||!Integer(root,"questionRev",out var rev)||rev<1||
            !Integer(root,"scale",out var scale)||scale is <1 or >3||!root.TryGetProperty("solidKind",out var k)||k.ValueKind!=JsonValueKind.String||!Kinds.Contains(k.GetString()!))return null;
        if(dispatch)
        {
            if(!root.TryGetProperty("authorized",out var a)||a.ValueKind!=JsonValueKind.True||
                !root.TryGetProperty("authorizationToken",out var t)||t.ValueKind!=JsonValueKind.String)return null;
            token=t.GetString()??"";
        }
        return new(rev,k.GetString()!,scale);
    }
    private static bool Integer(JsonElement o,string key,out int value)
    {
        value=0;return o.TryGetProperty(key,out var p)&&p.ValueKind==JsonValueKind.Number&&p.TryGetInt32(out value);
    }
    public static Mesh? ParseMesh(string output)
    {
        if(output.Length==0||System.Text.Encoding.UTF8.GetByteCount(output)>MaxOutputBytes)return null;
        try
        {
            using var doc=JsonDocument.Parse(output,new JsonDocumentOptions{MaxDepth=8});
            var root=doc.RootElement;if(root.ValueKind!=JsonValueKind.Object)return null;
            var keys=new HashSet<string>(StringComparer.Ordinal){"vertices","triangles"};
            foreach(var p in root.EnumerateObject())if(!keys.Remove(p.Name))return null;
            if(keys.Count!=0)return null;
            var mesh=root.Deserialize<Mesh>(new JsonSerializerOptions(JsonSerializerDefaults.Web){PropertyNameCaseInsensitive=false,UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow});
            if(mesh?.Vertices is not {Length:>=3 and <=256} vertices||mesh.Triangles is not {Length:>=1 and <=512} triangles)return null;
            if(vertices.Any(v=>v is not {Length:3}||v.Any(n=>!double.IsFinite(n)||Math.Abs(n)>100)))return null;
            var seen=new HashSet<string>();
            foreach(var t in triangles)
            {
                if(t is not {Length:3}||t.Any(i=>i<0||i>=vertices.Length)||t.Distinct().Count()!=3||!seen.Add(string.Join(',',t.Order())))return null;
                var a=vertices[t[0]];var b=vertices[t[1]];var c=vertices[t[2]];
                var x=b[0]-a[0];var y=b[1]-a[1];var z=b[2]-a[2];
                var u=c[0]-a[0];var v=c[1]-a[1];var w=c[2]-a[2];
                if(Math.Abs(y*w-z*v)<1e-12&&Math.Abs(z*u-x*w)<1e-12&&Math.Abs(x*v-y*u)<1e-12)return null;
            }
            return mesh;
        }
        catch(JsonException){return null;}
    }
}