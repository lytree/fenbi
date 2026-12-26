using System.Text.Json;
using QBank.Server.Contracts;

namespace QBank.Server.Domain;

/// <summary>Frozen calculation outcomes shared with M3 replay vectors. No historical regrading.</summary>
public static class StudyCalculationReview
{
    public sealed record Statistics(int Answered,int Graded,int Correct,int Timed,int Over,int[] ReplayIndices);
    public sealed record Session(string Gid,JsonElement Payload);
    public sealed record Root(string RootGid,string RootItemId,JsonElement RootItem,
        string LatestGid,JsonElement Latest,long LatestAt,int LatestIndex,int Attempts,bool NeedsReplay)
    {
        public string State => ReviewState(Latest);
    }
    public static bool Answered(JsonElement item) =>
        item.TryGetProperty("input",out var input) && input.ValueKind==JsonValueKind.String &&
        !string.IsNullOrWhiteSpace(input.GetString());
    public static bool Graded(JsonElement item) => Answered(item) &&
        item.TryGetProperty("correct",out var correct) && correct.ValueKind is JsonValueKind.True or JsonValueKind.False;
    public static bool IsCorrect(JsonElement item) => Graded(item) && item.GetProperty("correct").GetBoolean();
    static long? Integer(JsonElement item,string key) =>
        item.TryGetProperty(key,out var v) && v.ValueKind==JsonValueKind.Number && v.TryGetDecimal(out var n) &&
        n==decimal.Truncate(n) && n>=0 && n<=9_007_199_254_740_991L ? (long)n : null;
    public static bool Timed(JsonElement item) => Answered(item) && Integer(item,"durationMs")>=0 && Integer(item,"targetMs")>0;
    public static bool OverTarget(JsonElement item) => Timed(item) && Integer(item,"durationMs")>Integer(item,"targetMs");
    public static bool NeedsReplay(JsonElement item) => Graded(item)&&!IsCorrect(item) || OverTarget(item);
    public static long? Duration(JsonElement item) => Answered(item)?Integer(item,"durationMs"):null;
    public static string ReviewState(JsonElement item)
    {
        if(!Answered(item))return "skipped";
        if(!Graded(item))return "unknown";
        if(!IsCorrect(item)||OverTarget(item))return "pending";
        if(Integer(item,"targetMs")>0 && !Timed(item))return "unknown";
        return "met";
    }
    public static Statistics Summarize(IEnumerable<JsonElement> source)
    {
        var items=source.ToArray();
        return new(items.Count(Answered),items.Count(Graded),items.Count(IsCorrect),items.Count(Timed),
            items.Count(OverTarget),items.Select((item,index)=>(item,index)).Where(x=>NeedsReplay(x.item)).Select(x=>x.index).ToArray());
    }

    // Derive latest outcome from active roots + attempts. Removing a latest child automatically
    // rolls back to its predecessor. A deleted root cannot reappear through a surviving child.
    public static Root[] Roots(IEnumerable<Session> rows)
    {
        static long Finished(Session row)=>(long)row.Payload.GetProperty("finishedAt").GetDecimal();
        var sorted=rows.Where(r=>!r.Payload.TryGetProperty("deletedAt",out _))
            .OrderBy(Finished).ThenBy(r=>r.Gid.ToLowerInvariant(),StringComparer.Ordinal).ToArray();
        var roots=new Dictionary<(string,string),Root>();
        foreach(var row in sorted.Where(r=>StudySessionContract.ReadOptionalGid(r.Payload,"sourceGid")==null))
        {
            var index=0;
            foreach(var item in row.Payload.GetProperty("items").EnumerateArray())
            {
                var rootId=StudySessionContract.ReadOptionalGid(item,"itemId")!;
                var rootGid=row.Gid.ToLowerInvariant();
                roots[(rootGid,rootId)]=new(rootGid,rootId,item,row.Gid,item,Finished(row),index++,1,NeedsReplay(item));
            }
        }
        foreach(var row in sorted)
        {
            var parent=StudySessionContract.ReadOptionalGid(row.Payload,"sourceGid");
            if(parent==null)continue;
            var index=-1;
            foreach(var item in row.Payload.GetProperty("items").EnumerateArray())
            {
                index++;
                var origin=StudySessionContract.ReadOptionalGid(item,"originItemId");
                if(origin==null || !Answered(item) || !roots.TryGetValue((parent,origin),out var root))continue;
                var latest=Finished(row)>root.LatestAt || Finished(row)==root.LatestAt &&
                    (string.CompareOrdinal(row.Gid.ToLowerInvariant(),root.LatestGid.ToLowerInvariant())>0 ||
                    row.Gid.Equals(root.LatestGid,StringComparison.OrdinalIgnoreCase) && index>root.LatestIndex);
                var next=root with { Attempts=root.Attempts+1,NeedsReplay=root.NeedsReplay||NeedsReplay(item) };
                roots[(parent,origin)]=latest?next with{LatestGid=row.Gid,Latest=item,LatestAt=Finished(row),LatestIndex=index}:next;
            }
        }
        return roots.Values.Where(r=>r.NeedsReplay).ToArray();
    }

    /// <summary>Validate only new M3 replay mode; legacy M1 custom modes retain their previous semantics.</summary>
    public static bool IsFrozenReplay(JsonElement source,JsonElement replay)
    {
        if(StudySessionContract.ReadOptionalGid(source,"sourceGid")!=null ||
           !JsonElement.DeepEquals(source.GetProperty("ruleVersion"),replay.GetProperty("ruleVersion")) ||
           !JsonElement.DeepEquals(source.GetProperty("kind"),replay.GetProperty("kind")))return false;
        var rootItems=source.GetProperty("items").EnumerateArray().ToDictionary(
            item=>StudySessionContract.ReadOptionalGid(item,"itemId")!,StringComparer.Ordinal);
        var origins=new HashSet<string>(StringComparer.Ordinal);
        foreach(var item in replay.GetProperty("items").EnumerateArray())
        {
            var origin=StudySessionContract.ReadOptionalGid(item,"originItemId");
            if(origin==null || !origins.Add(origin) || rootItems.ContainsKey(StudySessionContract.ReadOptionalGid(item,"itemId")!) ||
               !rootItems.TryGetValue(origin,out var frozen))return false;
            foreach(var field in new[]{"prompt","parameters","targetMs"})
                if(!JsonElement.DeepEquals(frozen.GetProperty(field),item.GetProperty(field)))return false;
        }
        return origins.Count>0;
    }
}
