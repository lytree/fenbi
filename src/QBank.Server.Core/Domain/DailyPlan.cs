using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

public static class DailyPlan
{
    public const string Entity = "study_plan";
    sealed record Contribution(string Entity,string Gid,int Rev,string Task,int Count);
    static IQueryable<Revision> History(QBankDbContext db,string owner) =>
        db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner && r.Entity==Entity).OrderByDescending(r=>r.Rev);
    static JsonElement Read(Revision row) => JsonSerializer.Deserialize<JsonElement>(row.PayloadJson);
    public static async Task<object?> Load(QBankDbContext db,string owner,string gid,int? rev)
    {
        var row=await History(db,owner).FirstOrDefaultAsync(r=>r.Gid==gid && (rev==null || r.Rev==rev));
        return row==null ? null : Read(row);
    }
    static string ZoneId(JsonElement plan) => Api.Text(plan, "zoneId");
    // The requested plan zone is not necessarily the actual clock. Older plans derive
    // their initial clock from the first transition (or their original zone).
    static string ClockZoneId(JsonElement plan)
    {
        if(plan.TryGetProperty("clockZoneId",out var clock)&&clock.ValueKind==JsonValueKind.String)
            return clock.GetString()!;
        if(plan.TryGetProperty("zoneChanges",out var changes)&&changes.ValueKind==JsonValueKind.Array&&changes.GetArrayLength()>0)
            return Api.Text(changes[0],"from",ZoneId(plan));
        return ZoneId(plan);
    }
    static string ZoneAtId(JsonElement plan, long instant)
    {
        var id=ClockZoneId(plan);
        if(plan.TryGetProperty("zoneChanges",out var array) && array.ValueKind==JsonValueKind.Array)
        {
            var changes=array.EnumerateArray().ToArray();
            for(int i=0;i<changes.Length;i++)
            {
                if(instant<changes[i].GetProperty("at").GetInt64())return Api.Text(changes[i],"from");
                // Legacy history omitted "to"; infer from the following transition or plan zone.
                id=Api.Text(changes[i],"to",i+1<changes.Length?Api.Text(changes[i+1],"from"):ZoneId(plan));
            }
        }
        return id;
    }
    public static TimeZoneInfo ZoneAt(JsonElement plan,long instant) =>
        TimeZoneInfo.FindSystemTimeZoneById(ZoneAtId(plan,instant));

    static long Midnight(DateOnly day,TimeZoneInfo zone)
    {
        var midnight=day.ToDateTime(TimeOnly.MinValue);
        while(zone.IsInvalidTime(midnight))midnight=midnight.AddMinutes(1);
        var offset=zone.IsAmbiguousTime(midnight)?zone.GetAmbiguousTimeOffsets(midnight).Max():zone.GetUtcOffset(midnight);
        return new DateTimeOffset(midnight,offset).ToUnixTimeMilliseconds();
    }
    static DateOnly LocalDay(long instant,TimeZoneInfo zone) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeMilliseconds(instant),zone).DateTime);
    static string DayText(DateOnly day) => day.ToString("yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture);

    // Every latest revision carries the complete frozen clock timeline; changing targets alone
    // must not reassign completed events to a different day.
    static JsonArray ZoneTimeline(JsonElement? previous,string initial,long now,
        IEnumerable<(DateOnly day,string zone)> scheduled)
    {
        var changes=new JsonArray();
        var current=initial;
        if(previous is {} old)
        {
            current=ZoneAtId(old,now);
            if(old.TryGetProperty("zoneChanges",out var prior))
            {
                var history=prior.EnumerateArray().ToArray();
                for(int i=0;i<history.Length;i++)
                {
                    var change=history[i];
                    if(change.GetProperty("at").GetInt64()>now)break;
                    changes.Add(new JsonObject{["at"]=change.GetProperty("at").GetInt64(),
                        ["from"]=Api.Text(change,"from"),
                        ["to"]=Api.Text(change,"to",i+1<history.Length?Api.Text(history[i+1],"from"):ZoneId(old))});
                }
            }
        }
        var today=LocalDay(now,TimeZoneInfo.FindSystemTimeZoneById(current));
        var tomorrow=today.AddDays(1);
        // Today and an explicit tomorrow revision take effect at the same old-clock midnight.
        // Resolve the plan for that boundary before generating any clock transition.
        var boundaries=scheduled.OrderBy(s=>s.day)
            .GroupBy(s=>s.day<=today?tomorrow:s.day)
            .OrderBy(g=>g.Key).Select(g=>(day:g.Key,zone:g.Last().zone));
        var historicalCount=changes.Count;
        foreach(var (day,zone) in boundaries)
        {
            if(zone==current)continue;
            var start=Midnight(day,TimeZoneInfo.FindSystemTimeZoneById(current));
            // Large timezone jumps may map a later local day onto the same instant.
            // Replace only unswitched reservations, never a completed clock transition.
            while(changes.Count>historicalCount&&changes[^1] is JsonObject last&&last["at"]!.GetValue<long>()>=start)
            {
                start=last["at"]!.GetValue<long>();
                current=last["from"]!.GetValue<string>();
                changes.RemoveAt(changes.Count-1);
            }
            if(start<=now)start=Midnight(LocalDay(now,TimeZoneInfo.FindSystemTimeZoneById(current)).AddDays(1),
                TimeZoneInfo.FindSystemTimeZoneById(current));
            if(zone!=current)changes.Add(new JsonObject{["at"]=start,["from"]=current,["to"]=zone});
            current=zone;
        }
        return changes;
    }
    // Preserve unknown extension members (including target members) when a v1 editor
    // edits a revision loaded from an upgraded service.
    static JsonElement MergeExtensions(JsonElement previous,JsonElement next)
    {
        var merged=JsonNode.Parse(previous.GetRawText())!.AsObject();
        var changes=JsonNode.Parse(next.GetRawText())!.AsObject();
        foreach(var pair in changes)
        {
            if(pair.Key is "weekdayTargets" or "weekendTargets" && merged[pair.Key] is JsonObject target && pair.Value is JsonObject supplied)
                foreach(var kv in supplied)target[kv.Key]=kv.Value?.DeepClone();
            else merged[pair.Key]=pair.Value?.DeepClone();
        }
        return JsonSerializer.SerializeToElement(merged);
    }
    static JsonElement WithTimeline(JsonElement plan,JsonArray timeline,string clockZone,long now)
    {
        var payload=JsonNode.Parse(plan.GetRawText())!.AsObject();
        payload.Remove("zoneChanges");
        payload.Remove("futurePolicy");
        payload["clockZoneId"]=clockZone;
        if(timeline.Count>0)payload["zoneChanges"]=timeline.DeepClone();
        else if(ZoneId(plan)!=clockZone)
            // Compatibility anchor: old v1 readers know only zoneChanges; from=to is not a switch.
            payload["zoneChanges"]=new JsonArray(new JsonObject{["at"]=Math.Max(1,now),["from"]=clockZone,["to"]=clockZone});
        return JsonSerializer.SerializeToElement(payload);
    }
    public static JsonElement WithZoneHistory(JsonElement next,JsonElement? previous,long now)
    {
        if(previous is null)return WithTimeline(next,new JsonArray(),ZoneId(next),now);
        var zone=ZoneAt(previous.Value,now);
        var today=LocalDay(now,zone);
        return WithTimeline(next,ZoneTimeline(previous,ZoneId(next),now,new[]{(today,ZoneId(next))}),ClockZoneId(previous.Value),now);
    }

    static bool Integer(JsonElement p,int min,int max) =>
        p.ValueKind==JsonValueKind.Number && p.TryGetDecimal(out var n)
        && n==decimal.Truncate(n) && n>=min && n<=max;
    static JsonElement NormalizeIntegers(JsonElement p)
    {
        var result=JsonNode.Parse(p.GetRawText())!.AsObject();
        result["schemaVersion"]=1;
        foreach(var row in new[]{"weekdayTargets","weekendTargets"})
            foreach(var field in new[]{"exam","redo","calc","contrast"})
                result[row]![field]=(int)p.GetProperty(row).GetProperty(field).GetDecimal();
        return JsonSerializer.SerializeToElement(result);
    }
    static bool Targets(JsonElement p,string key) =>
        p.TryGetProperty(key,out var t) && t.ValueKind==JsonValueKind.Object &&
        new[]{"exam","redo","calc","contrast"}.All(k=>t.TryGetProperty(k,out var n) &&
            Integer(n,0,9999));
    static bool Date(string s,out DateOnly d) =>
        DateOnly.TryParseExact(s,"yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture,System.Globalization.DateTimeStyles.None,out d)
        && d.Year>=1970 && d.Year<=9998;
    static DateOnly Effective(JsonElement p) => DateOnly.ParseExact(Api.Text(p,"effectiveDay"),"yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture);
    static bool ValidZone(string id) => (id=="UTC"||TimeZoneInfo.TryConvertIanaIdToWindowsId(id,out _))
        && TimeZoneInfo.TryFindSystemTimeZoneById(id,out _);
    static bool OptionalText(JsonElement p,string key,int max) => !p.TryGetProperty(key,out var v) ||
        v.ValueKind==JsonValueKind.Null || (v.ValueKind==JsonValueKind.String && v.GetString()!.Length<=max);
    static bool UniqueMembers(JsonElement p) => p.ValueKind switch
    {
        JsonValueKind.Object=>p.EnumerateObject().Select(x=>x.Name).Distinct(StringComparer.Ordinal).Count()==p.EnumerateObject().Count()
            && p.EnumerateObject().All(x=>UniqueMembers(x.Value)),
        JsonValueKind.Array=>p.EnumerateArray().All(UniqueMembers),
        _=>true,
    };

    /// <summary>Explicit M7 historical plan import only; ordinary sync remains unable to rewrite the past.
    /// Zone transitions must be ordered and internally continuous, including old from-only history.</summary>
    public static bool ValidTransferRevision(JsonElement p)
    {
        if(p.ValueKind!=JsonValueKind.Object||System.Text.Encoding.UTF8.GetByteCount(p.GetRawText())>256000||
            !UniqueMembers(p)||!p.TryGetProperty("schemaVersion",out var version)||!Integer(version,1,1)||
            !p.TryGetProperty("enabled",out var enabled)||enabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False)||
            !ValidZone(ZoneId(p))||!Date(Api.Text(p,"effectiveDay"),out _)||
            !OptionalText(p,"examName",200)||!OptionalText(p,"examDate",10)||
            (Api.Text(p,"examDate") is {Length:>0} date&&!Date(date,out _))||
            !Targets(p,"weekdayTargets")||!Targets(p,"weekendTargets")||p.TryGetProperty("futurePolicy",out _))return false;
        if(p.TryGetProperty("clockZoneId",out var clock)&&
           (clock.ValueKind!=JsonValueKind.String||!ValidZone(clock.GetString()!)))return false;
        if(!p.TryGetProperty("zoneChanges",out var changes))return true;
        if(changes.ValueKind!=JsonValueKind.Array)return false;
        var list=changes.EnumerateArray().ToArray();
        long last=0;string? priorTo=null;
        for(var i=0;i<list.Length;i++)
        {
            var change=list[i];
            if(change.ValueKind!=JsonValueKind.Object||!change.TryGetProperty("at",out var moment)||moment.ValueKind!=JsonValueKind.Number||!moment.TryGetDecimal(out var number)||
                number!=decimal.Truncate(number)||number>253402300799999L||number<=last||
                number<=0||
                number>long.MaxValue)return false;
            long at=(long)number;
            var from=Api.Text(change,"from");
            var to=Api.Text(change,"to",i+1<list.Length&&list[i+1].ValueKind==JsonValueKind.Object?Api.Text(list[i+1],"from"):ZoneId(p));
            if(!ValidZone(from)||!ValidZone(to)||priorTo!=null&&from!=priorTo||
               i==0&&p.TryGetProperty("clockZoneId",out var initialClock)&&from!=initialClock.GetString())return false;
            last=at;priorTo=to;
        }
        return true;
    }
    public static JsonElement NormalizeTransferRevision(JsonElement p)
    {
        var node=JsonNode.Parse(NormalizeIntegers(p).GetRawText())!.AsObject();
        if(node["zoneChanges"] is JsonArray history)
            for(var i=0;i<history.Count;i++)
                history[i]!["at"]=(long)p.GetProperty("zoneChanges")[i].GetProperty("at").GetDecimal();
        return JsonSerializer.SerializeToElement(node);
    }
    public static async Task<PushResult> Save(QBankDbContext db,string owner,int index,string gid,string op,int basis,JsonElement p,string device,long now)
    {
        if(op!="upsert" || basis<0 || !Guid.TryParseExact(gid,"D",out var id) || id==Guid.Empty ||
            p.ValueKind!=JsonValueKind.Object || System.Text.Encoding.UTF8.GetByteCount(p.GetRawText())>256000 || !UniqueMembers(p) ||
            (!p.TryGetProperty("schemaVersion",out var schema)||!Integer(schema,1,1)) || !p.TryGetProperty("enabled",out var enabled) ||
            enabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
            !ValidZone(ZoneId(p)) || !Date(Api.Text(p,"effectiveDay"),out var effective) ||
            !OptionalText(p,"examDate",10) || !OptionalText(p,"examName",200) ||
            (Api.Text(p,"examDate") is {Length:>0} date && !Date(date,out _)) ||
            !Targets(p,"weekdayTargets") || !Targets(p,"weekendTargets"))
            return SyncPush.PushRejected(index,"VALIDATION_FAILED","计划参数无效");
        p=NormalizeIntegers(p);
        gid=id.ToString("D");
        var history=(await History(db,owner).ToListAsync()).Select(r=>(r.Gid,r.Rev,p:Read(r))).ToList();
        var last=history.FirstOrDefault();
        if(last.Rev==0 ? basis!=0 : last.Gid!=gid || last.Rev!=basis)
            return SyncPush.PushConflict(index,last.Rev,last.Rev==0?null:new {last.Gid,payload=last.p});
        var zone=last.Rev==0?TimeZoneInfo.FindSystemTimeZoneById(ZoneId(p)):ZoneAt(last.p,now);
        var today=LocalDay(now,zone);
        // Initial historical plan creation also covers importing an old independent desktop package.
        if(last.Rev>0 && effective<today)
            return SyncPush.PushRejected(index,"PLAN_PAST_DAY","历史计划不能重写，请选择今日或未来日期");
        var policy=Api.Text(p,"futurePolicy");
        if(p.TryGetProperty("futurePolicy",out _) && policy is not ("preserve" or "replace"))
            return SyncPush.PushRejected(index,"VALIDATION_FAILED","未来计划处理方式无效");
        // Latest revision for each effective date. An edit of today must not silently override
        // a future version; replace appends new revisions for the existing future dates.
        var byDay=history.GroupBy(h=>Effective(h.p)).ToDictionary(g=>g.Key,g=>g.First().p);
        var future=byDay.Keys.Where(d=>d>today).Order().ToArray();
        if(effective==today && future.Length>0 && policy=="")
            return SyncPush.PushRejected(index,"PLAN_FUTURE_POLICY_REQUIRED","存在未来计划，请明确保留或同时修改");
        if(byDay.TryGetValue(effective,out var oldDay))p=MergeExtensions(oldDay,p);
        var writes=new List<JsonElement>{p};
        byDay[effective]=p;
        if(effective==today && policy=="replace")
        {
            foreach(var day in future)
            {
                var planned=JsonNode.Parse(p.GetRawText())!.AsObject();
                planned["effectiveDay"]=DayText(day);
                var replacement=MergeExtensions(byDay[day],JsonSerializer.SerializeToElement(planned));
                byDay[day]=replacement;
                writes.Add(replacement);
            }
        }
        var schedule=byDay.Where(kv=>kv.Key>today).Select(kv=>(kv.Key,ZoneId(kv.Value))).ToList();
        var current=byDay.Where(kv=>kv.Key<=today).OrderByDescending(kv=>kv.Key).FirstOrDefault();
        if(current.Value.ValueKind!=JsonValueKind.Undefined)schedule.Add((today,ZoneId(current.Value)));
        // For v1, trusted timezone history is server-generated; never accept an arbitrary client timeline.
        var timeline=last.Rev==0?new JsonArray():ZoneTimeline(last.p,ZoneId(p),now,schedule);
        var rev=basis;
        long seq=0;
        foreach(var write in writes)
        {
            var payload=WithTimeline(write,timeline,last.Rev==0?ZoneId(p):ClockZoneId(last.p),now);
            rev++;
            SyncPush.RecordRevision(db,owner,Entity,gid,rev,payload,device,now);
            var change=Accounts.RecordChange(db,owner,Entity,gid,"upsert",rev,now);
            await db.SaveChangesAsync();
            seq=change.Seq;
        }
        return SyncPush.PushApplied(index,rev,seq);
    }

    public static async Task<IResult> Days(QBankDbContext db,string owner,string? from,string? to,bool contrastEnabled=false)
    {
        var contrastGroup=contrastEnabled?await ContrastSync.RecommendedGroup(db,owner):null;
        await using var snapshot=await db.Database.BeginTransactionAsync(db.Database.IsNpgsql()?
            System.Data.IsolationLevel.RepeatableRead:System.Data.IsolationLevel.Serializable);
        var history=(await History(db,owner).ToListAsync()).Select(r=>(r.Gid,r.Rev,p:Read(r))).ToList();
        TimeZoneInfo At(long timestamp)=>history.Count==0?TimeZoneInfo.Utc:ZoneAt(history[0].p,timestamp);
        var zone=At(Api.Now());
        var today=DayText(LocalDay(Api.Now(),zone));
        var latest=history.FirstOrDefault();
        var versions=history.GroupBy(h=>Effective(h.p)).Select(g=>g.First()).OrderByDescending(h=>Effective(h.p)).ToArray();
        var future=versions.Where(h=>string.CompareOrdinal(Api.Text(h.p,"effectiveDay"),today)>0).LastOrDefault();
        object? Version((string Gid,int Rev,JsonElement p) h)=>h.Rev==0?null:new {h.Gid,h.Rev,payload=h.p};
        if(!Date(from??today,out var start)||!Date(to??from??today,out var end)|| end<start ||
           end.DayNumber-start.DayNumber>30 || start.Year<1970 || end.Year>9998)
            return Api.Error(400,"VALIDATION_FAILED","查询范围应为 1 至 31 天");
        var days=new List<object>();
        long Utc(DateOnly d) => new DateTimeOffset(d.ToDateTime(TimeOnly.MinValue),TimeSpan.Zero).ToUnixTimeMilliseconds();
        var lower=Math.Max(0,Utc(start)-172800000);
        var upper=Utc(end.AddDays(1))+172800000;
        var records=await db.Records.AsNoTracking().Where(r=>r.AccountId==owner && r.SubmittedAt>=lower &&
            r.SubmittedAt<upper && r.Status=="done").Select(r=>new {r.Gid,r.Rev,r.SubmittedAt,r.Preset,r.SourceType,
            count=db.RecordAnswers.Count(a=>a.RecordGid==r.Gid && a.UserAnswer.Trim()!="")}).ToListAsync();
        var calculations=await db.CalcSessions.AsNoTracking()
            .Where(r=>r.AccountId==owner && r.DeletedAt==0 && r.FinishedAt>=lower && r.FinishedAt<upper)
            .Select(r=>new{r.Gid,r.Rev,r.FinishedAt,r.PayloadJson}).ToListAsync();
        var calcContributions=calculations.Select(r=>new{
            Day=DayText(LocalDay(r.FinishedAt,At(r.FinishedAt))),
            Value=new Contribution("calc_session",r.Gid,r.Rev,"calc",
                StudyCalculationReview.Summarize(JsonSerializer.Deserialize<JsonElement>(r.PayloadJson).GetProperty("items").EnumerateArray()).Answered)
        }).ToLookup(row=>row.Day,row=>row.Value);
        var recentCalc=await db.CalcSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0)
            .OrderByDescending(r=>r.FinishedAt).ThenByDescending(r=>r.Gid).Take(20).Select(r=>r.PayloadJson).ToListAsync();
        var calcTimes=recentCalc.SelectMany(p=>JsonSerializer.Deserialize<JsonElement>(p).GetProperty("items").EnumerateArray().Reverse())
            .Select(StudyCalculationReview.Duration).Where(d=>d.HasValue).Select(d=>d!.Value).Take(20).Order().ToArray();
        var contrastRows=await db.ContrastSessions.AsNoTracking()
            .Where(r=>r.AccountId==owner&&r.DeletedAt==0&&r.FinishedAt>=lower&&r.FinishedAt<upper)
            .Select(r=>new{r.Gid,r.Rev,r.FinishedAt,r.PayloadJson}).ToListAsync();
        var contrastContributions=contrastRows.Select(r=>new{
            Day=DayText(LocalDay(r.FinishedAt,At(r.FinishedAt))),
            Value=new Contribution("contrast_session",r.Gid,r.Rev,"contrast",
                StudyContrastReview.Completed(JsonSerializer.Deserialize<JsonElement>(r.PayloadJson)))
        }).ToLookup(r=>r.Day,r=>r.Value);
        var contrastTimes=new long[0];
        if(contrastGroup!=null)
        {
            var recent=await db.ContrastSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0)
                .OrderByDescending(r=>r.FinishedAt).ThenByDescending(r=>r.Gid).Take(20).Select(r=>r.PayloadJson).ToListAsync();
            contrastTimes=recent.SelectMany(p=>JsonSerializer.Deserialize<JsonElement>(p).GetProperty("items").EnumerateArray().Reverse())
                .Where(i=>StudyContrastReview.CompletedItem(i)&&i.GetProperty("durationMs").ValueKind==JsonValueKind.Number)
                .Select(i=>(long)i.GetProperty("durationMs").GetDecimal()).Take(20).Order().ToArray();
        }
        var needRedo=history.Any(h=>h.p.GetProperty("weekdayTargets").GetProperty("redo").GetInt32()>0 ||
            h.p.GetProperty("weekendTargets").GetProperty("redo").GetInt32()>0);
        // Only actual per-position results; no legacy elapsed-time average, no fabricated unknowns.
        var needExam=history.Any(h=>h.p.GetProperty("weekdayTargets").GetProperty("exam").GetInt32()>0 ||
            h.p.GetProperty("weekendTargets").GetProperty("exam").GetInt32()>0);
        var examTimes=needExam?await PaceSync.RecentAnsweredDurations(db,owner,false):Array.Empty<long>();
        var redoTimes=needRedo?await PaceSync.RecentAnsweredDurations(db,owner,true):Array.Empty<long>();
        var eligible=db.Questions.AsNoTracking().Where(q=>q.Disabled==0 &&
            db.Papers.Any(p=>p.Gid==q.PaperGid && p.Published && p.AllowDownload && p.Disabled==0 &&
                db.PaperSets.Any(s=>s.Gid==p.SetGid && db.Libraries.Any(l=>l.Gid==s.LibraryGid && l.AccountId==owner))));
        var weak=new List<string>();
        if(needRedo)
        {
            var preference=await db.ReviewPreferences.AsNoTracking()
                .FirstOrDefaultAsync(p=>p.AccountId==owner && p.Key=="includePartialWrong");
            var events=await db.ReviewEvents.AsNoTracking().Where(e=>e.AccountId==owner).ToListAsync();
            var ids=ReviewProjection.QueueStates(ReviewProjection.Project(events),Array.Empty<string>(),"weak",Api.Now(),preference?.Value!="false")
                .Select(r=>r.QuestionGid).ToList();
            if(ids.Count>0)
            {
                var available=(await eligible.Where(q=>ids.Contains(q.Gid)).Select(q=>q.Gid).ToListAsync()).ToHashSet();
                weak=ids.Where(available.Contains).ToList();
            }
        }
        var paper=await db.Records.AsNoTracking().Where(r=>r.AccountId==owner && r.SubmittedAt>0 && r.Status=="done")
            .OrderByDescending(r=>r.SubmittedAt).ThenByDescending(r=>r.Gid).Select(r=>r.PaperGid).FirstOrDefaultAsync()??"";
        var candidates=await eligible.OrderByDescending(q=>q.PaperGid==paper).ThenBy(q=>q.PaperGid).ThenBy(q=>q.Position)
            .Take(1000).Select(q=>new {q.Gid,q.PaperGid}).ToListAsync();
        for(var d=start;d<=end;d=d.AddDays(1))
        {
            var day=DayText(d);
            var plan=versions.FirstOrDefault(h=>string.CompareOrdinal(Api.Text(h.p,"effectiveDay"),day)<=0);

            var contributions=records.Where(r=>DayText(LocalDay(r.SubmittedAt,At(r.SubmittedAt)))==day)
                .Select(r=>new Contribution("record",r.Gid,r.Rev,
                    r.Preset=="wrong_redo" || (r.Preset=="" && r.SourceType=="record_wrong")?"redo":"exam",r.count))
                .Concat(calcContributions[day]).Concat(contrastContributions[day]).ToArray();
            var target=plan.Rev==0?default:plan.p.GetProperty(d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday?"weekendTargets":"weekdayTargets");
            var exam=contributions.Where(c=>c.Task=="exam").Sum(c=>c.Count);
            var redo=contributions.Where(c=>c.Task=="redo").Sum(c=>c.Count);
            var calc=contributions.Where(c=>c.Task=="calc").Sum(c=>c.Count);
            var contrast=contributions.Where(c=>c.Task=="contrast").Sum(c=>c.Count);
            var enabled=plan.Rev>0 && plan.p.GetProperty("enabled").GetBoolean();
            var x=enabled?target.GetProperty("exam").GetInt32():0;
            var y=enabled?target.GetProperty("redo").GetInt32():0;
            var z=enabled?target.GetProperty("calc").GetInt32():0;
            var w=enabled&&contrastEnabled?target.GetProperty("contrast").GetInt32():0;
            // Executable wrong questions come first; otherwise compare unfinished fractions.
            // When the question bank is unavailable, calculation remains an executable alternative.
            var examLeft=Math.Max(0,x-exam);
            var redoLeft=Math.Max(0,y-redo);
            var calcLeft=Math.Max(0,z-calc);
            var contrastLeft=Math.Max(0,w-contrast);
            var retry=redoLeft>0 && weak.Count>0;
            var arithmetic=!retry && calcLeft>0 && (candidates.Count==0 || examLeft==0 ||
                (long)calcLeft*x>(long)examLeft*z);
            var vocabulary=!retry&&contrastLeft>0&&contrastGroup!=null&&(arithmetic?
                (long)contrastLeft*z>(long)calcLeft*w:
                candidates.Count==0||examLeft==0||(long)contrastLeft*x>(long)examLeft*w);
            if(vocabulary)arithmetic=false;
            var task=retry?"redo":arithmetic?"calc":vocabulary?"contrast":"exam";
            var remaining=retry?redoLeft:arithmetic?calcLeft:vocabulary?contrastLeft:examLeft;
            var gids=retry?weak.Take(Math.Min(1000,remaining)).ToArray():arithmetic||vocabulary?Array.Empty<string>():candidates
                .Where(q=>q.PaperGid==candidates[0].PaperGid).Take(remaining).Select(q=>q.Gid).ToArray();
            var quantity=arithmetic?Math.Min(100,remaining):vocabulary?Math.Min(remaining,contrastGroup!.Group.Members.Count):gids.Length;
            var samples=arithmetic?calcTimes:vocabulary?contrastTimes:retry?redoTimes:examTimes;
            var minutes=samples.Length>=5&&quantity>0?Math.Ceiling(
                (samples[samples.Length/2]+samples[(samples.Length-1)/2])/2d*quantity/60000):0;
            var recommendation=new {task,remaining,gids,quantity,minutes,
                paperGid=retry||arithmetic||vocabulary?null:candidates.FirstOrDefault()?.PaperGid,noWrong=redoLeft>0&&!retry,
                noContrast=contrastLeft>0&&contrastGroup==null,groupGid=vocabulary?contrastGroup!.Group.GroupGid:null,
                source=vocabulary?contrastGroup!.Group.Source:null,contentRev=vocabulary?(long?)contrastGroup!.Group.ContentRev:null,
                contentHash=vocabulary?contrastGroup!.Group.ContentHash:null,contrastMode=vocabulary?"self-assessment":null};
            days.Add(new {day,zoneId=history.Count==0?"UTC":ZoneAtId(history[0].p,day==today?Api.Now():Utc(d)+43200000),planRev=plan.Rev,complete=true,contributions,
                plan=Version(plan),latestPlan=Version(latest),futurePlan=Version(future),
                targets=plan.Rev==0?null:(JsonElement?)plan.p.GetProperty(d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday?"weekendTargets":"weekdayTargets"),
                counts=new {exam,redo,calc,contrast},recommendation,active=(x>0?1:0)+(y>0?1:0)+(z>0?1:0)+(w>0?1:0),done=(x>0&&exam>=x?1:0)+(y>0&&redo>=y?1:0)+(z>0&&calc>=z?1:0)+(w>0&&contrast>=w?1:0)});
        }
        await snapshot.CommitAsync();
        return Results.Json(new {days},Api.PushJson);
    }
}
