using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace QBank.Server.Contracts;

/// <summary>G2 strict manual 2-D vector preview contract. No assets, executable data, persistence or learning delivery.</summary>
public static partial class VisualVectorContract
{
    public const int SchemaVersion = 1;
    public const int MaxBytes = 256 * 1024;
    private static readonly HashSet<string> Operations = new(StringComparer.Ordinal) { "rotate", "mirrorX", "mirrorY", "translate" };
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Point([property: JsonRequired] double X, [property: JsonRequired] double Y);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Layer([property: JsonRequired] string Id, [property: JsonRequired] int Z);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Element(
        [property: JsonRequired] string Id,[property: JsonRequired] string Kind,[property: JsonRequired] string LayerId,
        [property: JsonRequired] Point Center,[property: JsonRequired] Point[] Points,[property: JsonRequired] string[] AllowedOperations);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Group(
        [property: JsonRequired] string Id,[property: JsonRequired] Point Center,
        [property: JsonRequired] string[] ElementIds,[property: JsonRequired] string[] AllowedOperations);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Step(
        [property: JsonRequired] string Id,[property: JsonRequired] string Label,
        [property: JsonRequired] string TargetType,[property: JsonRequired] string TargetId,
        [property: JsonRequired] string Operation,[property: JsonRequired] int QuarterTurns,
        [property: JsonRequired] double Dx,[property: JsonRequired] double Dy);
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Scene(
        [property: JsonRequired] int SchemaVersion,[property: JsonRequired] string Kind,
        [property: JsonRequired] string SceneId,[property: JsonRequired] string QuestionGid,
        [property: JsonRequired] int QuestionRev,[property: JsonRequired] int SceneRev,
        [property: JsonRequired] string[] AssetHashes,[property: JsonRequired] Layer[] Layers,
        [property: JsonRequired] Element[] Elements,[property: JsonRequired] Group[] Groups,
        [property: JsonRequired] Step[] Steps);
    public sealed record Issue(string Field,string Code);
    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}\\z",RegexOptions.CultureInvariant)]
    private static partial Regex SafeId();
    private static bool Id(string? id)=>id is not null&&SafeId().IsMatch(id);
    private static bool Coord(double x)=>double.IsFinite(x)&&x>=-1e-9&&x<=1+1e-9;
    private static bool P(Point? p)=>p is not null&&Coord(p.X)&&Coord(p.Y);
    private static bool InputPoint(Point? p)=>p is not null&&p.X>=0&&p.X<=1&&p.Y>=0&&p.Y<=1;
    private static bool Unique(IEnumerable<string> ids)=>ids.All(Id)&&ids.Distinct(StringComparer.Ordinal).Count()==ids.Count();
    private static bool Ops(string[]? ops)=>ops is not null&&ops.Length<=4&&Unique(ops)&&ops.All(Operations.Contains);

    public static Scene? Parse(JsonElement value)
    {
        try
        {
            if(value.ValueKind!=JsonValueKind.Object||HasDuplicateKeys(value))return null;
            return value.Deserialize<Scene>(new JsonSerializerOptions(JsonSerializerDefaults.Web){PropertyNameCaseInsensitive=false,UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow});
        }
        catch(JsonException){return null;}
    }

    private static bool HasDuplicateKeys(JsonElement value)
    {
        if(value.ValueKind==JsonValueKind.Object)
        {
            var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var p in value.EnumerateObject())if(!names.Add(p.Name)||HasDuplicateKeys(p.Value))return true;
        }
        else if(value.ValueKind==JsonValueKind.Array)
            foreach(var item in value.EnumerateArray())if(HasDuplicateKeys(item))return true;
        return false;
    }

    public static IReadOnlyList<Issue> Validate(Scene s)
    {
        var errors=new List<Issue>();
        void Error(string field,string code)=>errors.Add(new(field,code));
        if(s.SchemaVersion!=SchemaVersion||s.Kind!="vector2d"||!Id(s.SceneId)||!Id(s.QuestionGid)||
           s.QuestionRev<1||s.SceneRev<1)Error("version","INVALID_SCENE_VERSION");
        if(s.AssetHashes is not { Length:0 })Error("assetHashes","ASSETS_UNSUPPORTED");
        if(s.Layers is not {Length:>0 and <=32}||s.Layers.Any(l=>l is null)||!Unique(s.Layers.Select(l=>l.Id))||
           s.Layers.Any(l=>l.Z<0||l.Z>31)||s.Layers.Select(l=>l.Z).Distinct().Count()!=s.Layers.Length)
            Error("layers","INVALID_LAYERS");
        if(s.Elements is not {Length:>0 and <=128}||s.Elements.Any(e=>e is null)||!Unique(s.Elements.Select(e=>e.Id)))
            Error("elements","INVALID_ELEMENTS");
        if(s.Groups is not {Length:<=32}||s.Groups.Any(g=>g is null)||!Unique(s.Groups.Select(g=>g.Id)))
            Error("groups","INVALID_GROUPS");
        if(s.Steps is not {Length:<=64}||s.Steps.Any(t=>t is null)||!Unique(s.Steps.Select(t=>t.Id)))
            Error("steps","INVALID_STEPS");
        if(errors.Count>0)return errors;
        var layers=s.Layers.Select(l=>l.Id).ToHashSet(StringComparer.Ordinal);
        var elements=s.Elements.ToDictionary(e=>e.Id,StringComparer.Ordinal);
        foreach(var e in s.Elements)
        {
            var count=e.Points?.Length??0;
            var size=e.Kind switch{"point"=>count==1,"line"=>count==2,"path"=>count is >=2 and <=64,"polygon"=>count is >=3 and <=64,_=>false};
            if(!layers.Contains(e.LayerId)||!size||!InputPoint(e.Center)||!e.Points!.All(InputPoint)||!Ops(e.AllowedOperations))
                Error("element:"+e.Id,"INVALID_ELEMENT");
        }
        if(s.Elements.Sum(e=>e.Points?.Length??0)>4096)Error("elements","POINT_LIMIT");
        var grouped=new HashSet<string>(StringComparer.Ordinal);
        foreach(var g in s.Groups)
        {
            if(!InputPoint(g.Center)||!Ops(g.AllowedOperations)||g.ElementIds is not {Length:>0 and <=128}||
                !Unique(g.ElementIds)||g.ElementIds.Any(e=>!elements.ContainsKey(e)||!grouped.Add(e)))
                Error("group:"+g.Id,"INVALID_GROUP");
        }
        if(errors.Count>0)return errors;
        var groups=s.Groups.ToDictionary(g=>g.Id,StringComparer.Ordinal);
        foreach(var t in s.Steps)
        {
            bool shape=Id(t.TargetId)&&!string.IsNullOrWhiteSpace(t.Label)&&t.Label.Length<=200&&Operations.Contains(t.Operation)&&
                double.IsFinite(t.Dx)&&double.IsFinite(t.Dy)&& Math.Abs(t.Dx)<=1&&Math.Abs(t.Dy)<=1&&
                (t.Operation=="rotate"?t.QuarterTurns is >=1 and <=3:t.QuarterTurns==0)&&
                (t.Operation=="translate"?(t.Dx!=0||t.Dy!=0):(t.Dx==0&&t.Dy==0));
            if(!shape){Error("step:"+t.Id,"INVALID_OPERATION");continue;}
            if(t.TargetType=="element"&&elements.TryGetValue(t.TargetId,out var element))
            {
                if(!element.AllowedOperations.Contains(t.Operation,StringComparer.Ordinal))
                    Error("step:"+t.Id,"OPERATION_FORBIDDEN");
            }
            else if(t.TargetType=="group"&&groups.TryGetValue(t.TargetId,out var group))
            {
                if(!group.AllowedOperations.Contains(t.Operation,StringComparer.Ordinal)||
                   group.ElementIds.Any(id=>!elements[id].AllowedOperations.Contains(t.Operation,StringComparer.Ordinal)))
                    Error("step:"+t.Id,"OPERATION_FORBIDDEN");
            }
            else Error("step:"+t.Id,"TARGET_NOT_FOUND");
        }
        if(errors.Count>0)return errors;

        // Validate all cumulative deterministic frames before allowing even editor preview.
        var points=elements.ToDictionary(kv=>kv.Key,kv=>kv.Value.Points.ToArray(),StringComparer.Ordinal);
        var centers=elements.ToDictionary(kv=>kv.Key,kv=>kv.Value.Center,StringComparer.Ordinal);
        var groupCenters=groups.ToDictionary(kv=>kv.Key,kv=>kv.Value.Center,StringComparer.Ordinal);
        foreach(var t in s.Steps)
        {
            var isGroup=t.TargetType=="group";
            var center=isGroup?groupCenters[t.TargetId]:centers[t.TargetId];
            var targetIds=isGroup?groups[t.TargetId].ElementIds:[t.TargetId];
            foreach(var id in targetIds)
            {
                points[id]=points[id].Select(p=>Transform(p,center,t)).ToArray();
                centers[id]=Transform(centers[id],center,t);
                if(!points[id].All(P)||!P(centers[id])){Error("step:"+t.Id,"OUTSIDE_VIEWPORT");return errors;}
            }
            if(isGroup){groupCenters[t.TargetId]=Transform(center,center,t);if(!P(groupCenters[t.TargetId])){Error("step:"+t.Id,"OUTSIDE_VIEWPORT");return errors;}}
        }
        return errors;
    }

    public static Point Transform(Point p,Point center,Step t)
    {
        var x=p.X-center.X;var y=p.Y-center.Y;
        if(t.Operation=="translate")return new(p.X+t.Dx,p.Y+t.Dy);
        if(t.Operation=="mirrorX")x=-x;
        else if(t.Operation=="mirrorY")y=-y;
        else if(t.Operation=="rotate")
            (x,y)=t.QuarterTurns switch{1=>(-y,x),2=>(-x,-y),3=>(y,-x),_=>(x,y)};
        return new(center.X+x,center.Y+y);
    }
}
