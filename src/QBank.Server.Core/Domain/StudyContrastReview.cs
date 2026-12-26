using System.Text.Json;
using QBank.Server.Contracts;

namespace QBank.Server.Domain;

/// <summary>Derived views over immutable M5 snapshots; never looks up today's dictionary to
/// regrade history. Removing a tombstoned session automatically recomputes all counts.</summary>
public static class StudyContrastReview
{
    public sealed record Session(string SpaceKey,string Gid,JsonElement Payload);
    public sealed record GroupKey(string SpaceKey,string Source,string GroupGid,long ContentRev,string ContentHash);
    public sealed record WrongExample(string SessionGid,string ItemId,long FinishedAt,int ItemIndex,
        JsonElement Snapshot);
    public sealed record Direction(string CorrectId,string SelectedId,int Count,WrongExample Latest);
    public sealed record Statistics(GroupKey Key,int Completed,int ObjectiveAnswered,int ObjectiveCorrect,
        int ChoicesSkipped,int Known,int Unsure,IReadOnlyList<Direction> Directions)
    {
        public double? ObjectiveAccuracy => ObjectiveAnswered==0?null:(double)ObjectiveCorrect/ObjectiveAnswered;
    }

    /// <summary>Daily plan increment from one authoritative nondeleted session (one selected
    /// objective item or active self-assessment = one; unanswered and mere reveal = none).</summary>
    public static int Completed(JsonElement payload)
    {
        if(StudyContrastSessionContract.Validate(payload)!=null)throw new ArgumentException("Invalid contrast payload");
        if(payload.TryGetProperty("deletedAt",out _))return 0;
        return payload.GetProperty("items").EnumerateArray().Count(CompletedItem);
    }

    public static bool CompletedItem(JsonElement item)=>item.GetProperty("mode").GetString()=="self-assessment"
        ? item.GetProperty("snapshot").GetProperty("value").GetString() is "known" or "unsure"
        : item.GetProperty("selectedId").ValueKind==JsonValueKind.String;

    /// <summary>Partition by space/source/group/content version+hash. A direction is ordered:
    /// A mistaken for B does not cancel or merge B mistaken for A.</summary>
    public static IReadOnlyList<Statistics> Summarize(IEnumerable<Session> source)
    {
        var unique=new Dictionary<(string SpaceKey,string Gid),Session>();
        foreach(var row in source)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(row.SpaceKey);
            if(!StudySessionContract.IsGid(row.Gid)||StudyContrastSessionContract.Validate(row.Payload)!=null)
                throw new ArgumentException("Invalid contrast row");
            var gid=row.Gid.ToLowerInvariant();
            var key=(row.SpaceKey,gid);
            var canonical=row with { Gid=gid };
            if(!unique.TryGetValue(key,out var previous))
            {
                unique[key]=canonical;
                continue;
            }
            if(JsonElement.DeepEquals(previous.Payload,row.Payload))continue; // retransmission
            var priorDeleted=previous.Payload.TryGetProperty("deletedAt",out _);
            var incomingDeleted=row.Payload.TryGetProperty("deletedAt",out _);
            if(priorDeleted&&!incomingDeleted)continue; // never resurrect an older active copy
            if(!priorDeleted&&incomingDeleted){unique[key]=canonical;continue;}
            // Two different immutable active versions (or tombstones) for one gid represent
            // corruption, not two attempts. Fail closed rather than silently inflating counts.
            throw new InvalidDataException("Conflicting immutable contrast rows");
        }

        var groups=unique.Values.Where(r=>!r.Payload.TryGetProperty("deletedAt",out _))
            .GroupBy(r=>new GroupKey(r.SpaceKey,r.Payload.GetProperty("source").GetString()!,
                r.Payload.GetProperty("groupGid").GetString()!.ToLowerInvariant(),
                (long)r.Payload.GetProperty("contentRev").GetDecimal(),
                r.Payload.GetProperty("contentHash").GetString()!))
            .OrderBy(g=>g.Key.SpaceKey,StringComparer.Ordinal).ThenBy(g=>g.Key.Source,StringComparer.Ordinal)
            .ThenBy(g=>g.Key.GroupGid,StringComparer.Ordinal).ThenBy(g=>g.Key.ContentRev)
            .ThenBy(g=>g.Key.ContentHash,StringComparer.Ordinal);
        var result=new List<Statistics>();
        foreach(var group in groups)
        {
            var completed=0;var objective=0;var correct=0;var skipped=0;var known=0;var unsure=0;
            var confusion=new Dictionary<(string Correct,string Selected),Direction>();
            foreach(var row in group.OrderBy(r=>r.Payload.GetProperty("finishedAt").GetDecimal())
                .ThenBy(r=>r.Gid,StringComparer.Ordinal))
            {
                var index=-1;
                foreach(var item in row.Payload.GetProperty("items").EnumerateArray())
                {
                    index++;
                    if(!CompletedItem(item)){skipped++;continue;}
                    completed++;
                    if(item.GetProperty("mode").GetString()=="self-assessment")
                    {
                        if(item.GetProperty("snapshot").GetProperty("value").GetString()=="known")known++;
                        else unsure++;
                        continue;
                    }
                    objective++;
                    var expected=item.GetProperty("correctId").GetString()!;
                    var selected=item.GetProperty("selectedId").GetString()!;
                    if(expected==selected){correct++;continue;}
                    var key=(expected,selected);
                    var example=new WrongExample(row.Gid,item.GetProperty("itemId").GetString()!.ToLowerInvariant(),
                        (long)row.Payload.GetProperty("finishedAt").GetDecimal(),index,item.GetProperty("snapshot").Clone());
                    var count=confusion.TryGetValue(key,out var prior)?prior.Count:0;
                    confusion[key]=new(expected,selected,checked(count+1),example);
                }
            }
            result.Add(new(group.Key,completed,objective,correct,skipped,known,unsure,
                confusion.Values.OrderBy(d=>d.CorrectId,StringComparer.Ordinal).ThenBy(d=>d.SelectedId,StringComparer.Ordinal).ToArray()));
        }
        return result.AsReadOnly();
    }
}
