using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace QBank.Server.Contracts;

/// <summary>G3 six-square cube-net preflight using exact integer half-unit geometry.
/// Not a publishing/learning eligibility contract; procedural arrows only, no external assets.</summary>
public static class VisualCubeNetContract
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Face([property:JsonRequired] string Id,[property:JsonRequired] int X,[property:JsonRequired] int Y,
        [property:JsonRequired] string? Parent,[property:JsonRequired] int ArrowQuarterTurn);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Scene([property:JsonRequired] int SchemaVersion,[property:JsonRequired] string SceneId,
        [property:JsonRequired] string QuestionGid,[property:JsonRequired] int QuestionRev,[property:JsonRequired] int SceneRev,
        [property:JsonRequired] string Kind,[property:JsonRequired] string[] AssetHashes,[property:JsonRequired] Face[] Faces);
    public sealed record Validation(bool Ok,string Code);
    public readonly record struct I3(int X,int Y,int Z)
    {
        public static I3 operator +(I3 a,I3 b)=>new(a.X+b.X,a.Y+b.Y,a.Z+b.Z);
        public static I3 operator *(I3 a,int n)=>new(a.X*n,a.Y*n,a.Z*n);
    }
    private readonly record struct Pose(I3 Center,I3 U,I3 V,I3 N);
    public sealed record FoldedFace(string Id,I3 Center,I3 Normal,I3[] Vertices,I3 Arrow);
    private static readonly Pose Unit=new(new(0,0,0),new(1,0,0),new(0,1,0),new(0,0,1));
    private static readonly I3[] Corners=[new(-1,-1,0),new(1,-1,0),new(1,1,0),new(-1,1,0)];
    private static readonly Regex SafeId=new("^[A-Za-z0-9_-]{1,64}\\z",RegexOptions.CultureInvariant|RegexOptions.NonBacktracking);
    private static bool Id(string? s)=>s is not null&&SafeId.IsMatch(s);
    public static Scene? Parse(JsonElement json)
    {
        try
        {
            if(json.ValueKind!=JsonValueKind.Object||Duplicates(json))return null;
            return json.Deserialize<Scene>(new JsonSerializerOptions(JsonSerializerDefaults.Web){PropertyNameCaseInsensitive=false,UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow});
        }
        catch(JsonException){return null;}
    }
    private static bool Duplicates(JsonElement json)
    {
        if(json.ValueKind==JsonValueKind.Object)
        {
            var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var p in json.EnumerateObject())if(!names.Add(p.Name)||Duplicates(p.Value))return true;
        }
        else if(json.ValueKind==JsonValueKind.Array)
            foreach(var value in json.EnumerateArray())if(Duplicates(value))return true;
        return false;
    }
    public static Validation Validate(Scene scene)
    {
        Validation Fail(string code)=>new(false,code);
        if(scene.SchemaVersion!=1||scene.Kind!="cube-net")return Fail("VERSION_OR_KIND");
        if(!Id(scene.SceneId)||!Id(scene.QuestionGid)||scene.QuestionRev<1||scene.SceneRev<1)return Fail("IDENTITY");
        if(scene.AssetHashes is not {Length:0})return Fail("RESOURCE_UNSUPPORTED");
        if(scene.Faces is not {Length:6})return Fail("FACE_COUNT");
        var faces=new Dictionary<string,Face>(StringComparer.Ordinal);
        var grid=new HashSet<(int,int)>();
        foreach(var f in scene.Faces)
        {
            if(f is null||!Id(f.Id)||f.X is <-5 or >5||f.Y is <-5 or >5||
               (f.Parent is not null&&!Id(f.Parent))||f.ArrowQuarterTurn is <0 or >3)
                return Fail("FACE_FIELDS");
            if(!faces.TryAdd(f.Id,f)||!grid.Add((f.X,f.Y)))return Fail("FACE_DUPLICATE");
        }
        var roots=scene.Faces.Where(f=>f.Parent is null).ToArray();
        if(roots.Length!=1||roots[0].X!=0||roots[0].Y!=0)return Fail("ROOT");
        foreach(var f in scene.Faces)
        {
            if(f.Parent is not null&&(!faces.TryGetValue(f.Parent,out var p)||Distance(f,p)!=1))return Fail("HINGE");
            var seen=new HashSet<string>();var cursor=f;
            while(cursor.Parent is not null)
            {
                if(!seen.Add(cursor.Id))return Fail("CYCLE");
                if(!faces.TryGetValue(cursor.Parent,out var parent))return Fail("HINGE");
                cursor=parent;
            }
        }
        for(int i=0;i<scene.Faces.Length;i++)for(int j=i+1;j<scene.Faces.Length;j++)
        {
            var a=scene.Faces[i];var b=scene.Faces[j];
            if(Distance(a,b)==1&&a.Parent!=b.Id&&b.Parent!=a.Id)return Fail("EXTRA_HINGE");
        }
        var folded=FoldUnchecked(scene);
        var vertices=new HashSet<I3>();var edges=new Dictionary<(I3,I3),int>();
        foreach(var f in folded)
        {
            for(int i=0;i<4;i++)
            {
                var a=f.Vertices[i];var b=f.Vertices[(i+1)%4];vertices.Add(a);
                var key=Compare(a,b)<=0?(a,b):(b,a);edges[key]=edges.GetValueOrDefault(key)+1;
            }
        }
        return folded.Select(f=>f.Center).Distinct().Count()==6&&folded.Select(f=>f.Normal).Distinct().Count()==6&&
               vertices.Count==8&&edges.Count==12&&edges.Values.All(n=>n==2)
            ?new(true,"OK"):Fail("NOT_CLOSED_CUBE");
    }
    private static int Compare(I3 a,I3 b)=>a.X!=b.X?a.X.CompareTo(b.X):a.Y!=b.Y?a.Y.CompareTo(b.Y):a.Z.CompareTo(b.Z);
    private static int Distance(Face a,Face b)=>Math.Abs(a.X-b.X)+Math.Abs(a.Y-b.Y);
    private static I3 Rotate(int dx,int dy,I3 p)=>dx!=0?new(-dx*p.Z,p.Y,dx*p.X):new(p.X,-dy*p.Z,dy*p.Y);
    private static I3 Map(Pose p,I3 n)=>p.U*n.X+p.V*n.Y+p.N*n.Z;
    private static I3 World(Pose p,I3 n)=>p.Center+Map(p,n);
    public static FoldedFace[] FoldClosed(Scene scene)
    {
        if(!Validate(scene).Ok)throw new ArgumentException("Invalid cube-net");
        return FoldUnchecked(scene);
    }
    private static FoldedFace[] FoldUnchecked(Scene scene)
    {
        var faces=scene.Faces.ToDictionary(f=>f.Id,StringComparer.Ordinal);
        var poses=new Dictionary<string,Pose>(StringComparer.Ordinal);
        Pose Get(Face face)
        {
            if(poses.TryGetValue(face.Id,out var cached))return cached;
            if(face.Parent is null)return poses[face.Id]=Unit;
            var parent=faces[face.Parent];var p=Get(parent);
            var dx=face.X-parent.X;var dy=face.Y-parent.Y;
            var d=new I3(dx,dy,0); // half-unit grid; d is exactly half a unit.
            I3 R(I3 v)=>Rotate(dx,dy,v);
            return poses[face.Id]=new(World(p,d+R(d)),Map(p,R(Unit.U)),Map(p,R(Unit.V)),Map(p,R(Unit.N)));
        }
        return scene.Faces.Select(f=>{
            var p=Get(f);
            var local=f.ArrowQuarterTurn switch{0=>new I3(0,1,0),1=>new(-1,0,0),2=>new(0,-1,0),_=>new(1,0,0)};
            return new FoldedFace(f.Id,p.Center,p.N,Corners.Select(c=>World(p,c)).ToArray(),Map(p,local));
        }).ToArray();
    }
}
