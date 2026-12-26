using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QBank.Server.Contracts;

namespace QBank.Server.Domain;

/// <summary>M7 explicit personal migration only. The caller validates account auth and holds a
/// single owner-locked transaction for legacy parent records and these portable dependent facts.</summary>
public static class StudyTransfer
{
    public const string DependencyMarker="_transferDependencyOnly";
    public const string ImportProvenance="_studyTransferProvenance";
    public sealed record Entry(string Entity,string Gid,int SourceRev,JsonElement Payload);
    public sealed record Segment(int SchemaVersion,IReadOnlyList<Entry> Items);
    public sealed record Issue(string Entity,string Gid,int SourceRev,string Reason);
    public sealed class Report
    {
        public int Added,Skipped,UnverifiedHistorical;
        public List<Issue> Pending {get;}=[];
        public List<Issue> Conflicts {get;}=[];
        public void Wait(Entry item,string reason)=>Pending.Add(new(item.Entity,item.Gid,item.SourceRev,reason));
        public void Conflict(Entry item,string reason)=>Conflicts.Add(new(item.Entity,item.Gid,item.SourceRev,reason));
    }
    public sealed record Parsed(IReadOnlyList<Entry> Entries,int ProjectionDuplicates,int SourceDuplicates);
    public const int MaxEntries=10000;
    public sealed class EntryLimitException():Exception("学习包 study 条目超出单次导出上限") {}
    static readonly HashSet<string> Nonportable=new(StringComparer.Ordinal){
        "token","accesstoken","refreshtoken","bearertoken","authtoken","sessiontoken","authorization","password","passwordhash",
        "credential","credentials","lease","devicelease","pagelease","synclease","outbox","syncoutbox","pendingpush",
        "pendingqueue","inflightbatch","cursor","synccursor","studycursor","pullcursor","seq","serverseq","accountseq","changeseq","latestseq",
        "idempotencykey","idempotencyreceipt","idempotencyreceipts","receipt","receipts","pdf","pdfdata","pdfbytes","pdfpath","pdfurl","artifactpath",
        "downloadtoken","accesskey","apikey","secretkey","sessioncookie","cookie","tokenhash","devicetoken","lastcursor","syncreceipt",
        "pdfbase64","pdfblob","pdffile","pdfbuffer","queue","pendingitems",
        "restoregeneration","entityheads","headcursor","resetrequired","cursorahead","recoverygeneration","recoveryhead","controlledrecovery"
    };
    public static bool Enabled(HttpContext context)=>bool.TryParse(context.RequestServices.GetRequiredService<IConfiguration>()
        ["Study:EnableStudyTransfer"],out var enabled)&&enabled;
    static JsonElement Parse(string json)=>JsonSerializer.Deserialize<JsonElement>(json);
    static string Name(string key)=>new(key.ToLowerInvariant().Where(c=>c is >= 'a' and <= 'z' or >= '0' and <= '9').ToArray());
    static bool History(string entity)=>entity is DailyPlan.Entity or StudyPaceContract.ProfileEntity;
    static bool ExactFields(JsonElement element,params string[] fields)=>element.ValueKind==JsonValueKind.Object&&
        element.EnumerateObject().Count()==fields.Length&&element.EnumerateObject().All(p=>fields.Contains(p.Name,StringComparer.Ordinal));
    static int? Revision(JsonElement element,string key)
    {
        if(element.TryGetProperty(key,out var raw)&&raw.ValueKind==JsonValueKind.Number&&raw.TryGetDecimal(out var d)&&
           d==decimal.Truncate(d)&&d>=1&&d<=int.MaxValue)return (int)d;
        return null;
    }
    public static bool UniqueFields(JsonElement value,int depth=0)
    {
        if(depth>64)return false;
        if(value.ValueKind==JsonValueKind.Array)return value.EnumerateArray().All(v=>UniqueFields(v,depth+1));
        if(value.ValueKind!=JsonValueKind.Object)return true;
        var names=new HashSet<string>(StringComparer.Ordinal);
        return value.EnumerateObject().All(p=>names.Add(p.Name)&&UniqueFields(p.Value,depth+1));
    }
    static readonly HashSet<string> EmbeddedJson=new(StringComparer.Ordinal){
        "settingsjson","selectionjson","markedjson","rubricscoresjson","aisuggestionjson","answerstatejson","answerjson",
        "questionjson","snapshotjson","bodyjson","configjson"
    };
    static bool PortableField(JsonProperty property,int depth)
    {
        var name=Name(property.Name);
        if(Nonportable.Contains(name))return false;
        if(EmbeddedJson.Contains(name)&&property.Value.ValueKind==JsonValueKind.String)
        {
            var text=property.Value.GetString();
            if(!string.IsNullOrWhiteSpace(text))
            {
                try{var parsed=Parse(text);return UniqueFields(parsed,depth)&&Portable(parsed,depth);}
                catch(JsonException){return false;}
            }
        }
        return Portable(property.Value,depth);
    }
    public static bool Portable(JsonElement value,int depth=0)
    {
        if(depth>64)return false;
        if(value.ValueKind==JsonValueKind.Object)
            return value.EnumerateObject().All(p=>PortableField(p,depth+1));
        if(value.ValueKind==JsonValueKind.Array)return value.EnumerateArray().All(v=>Portable(v,depth+1));
        if(value.ValueKind==JsonValueKind.String)
        {
            var s=value.GetString()!.TrimStart();
            return !s.StartsWith("data:application/pdf",StringComparison.OrdinalIgnoreCase)&&
                   !s.StartsWith("%PDF-",StringComparison.OrdinalIgnoreCase);
        }
        return true;
    }

    // Current Web exam checkpoints/journals include explicitly nonportable writer/lease/outbox state.
    // A user-provided arbitrary JSON setting must also be checked; free text is not guessed/redacted.
    public static bool SafeWebState(string key,string? text)
    {
        if(!key.StartsWith("learn:",StringComparison.Ordinal)||text is null)return false;
        var suffix=key[6..];
        var normalized=Name(suffix);
        if(normalized.StartsWith("pace",StringComparison.Ordinal)||normalized.StartsWith("contrastsubmit",StringComparison.Ordinal)||
           normalized.Contains("outbox",StringComparison.Ordinal)||normalized.Contains("lease",StringComparison.Ordinal)||
           normalized.Contains("pendingpush",StringComparison.Ordinal)||normalized.Contains("idempotency",StringComparison.Ordinal)||
           normalized.Contains("token",StringComparison.Ordinal)||normalized.Contains("secret",StringComparison.Ordinal)||
           normalized.Contains("apikey",StringComparison.Ordinal)||normalized.Contains("credential",StringComparison.Ordinal)||
           normalized.Contains("cursor",StringComparison.Ordinal)||normalized.Contains("restoregeneration",StringComparison.Ordinal)||
           normalized.Contains("entityheads",StringComparison.Ordinal)||normalized.Contains("resetrequired",StringComparison.Ordinal)||
           normalized.Contains("controlledrecovery",StringComparison.Ordinal)||normalized.Contains("studyrecovery",StringComparison.Ordinal)||
           normalized.Contains("recoverygeneration",StringComparison.Ordinal)||normalized.Contains("recoveryhead",StringComparison.Ordinal)||
           normalized=="qbankaisettings")return false;
        var trimmed=text.TrimStart();
        if(trimmed.StartsWith('{')||trimmed.StartsWith('['))
        {
            try
            {
                var data=Parse(text);
                return UniqueFields(data)&&Portable(data)&&!data.TryGetPropertySafeDeleted();
            }
            catch(JsonException){return false;}
        }
        return Portable(JsonSerializer.SerializeToElement(text));
    }
    private static bool TryGetPropertySafeDeleted(this JsonElement v)=>v.ValueKind==JsonValueKind.Object&&
        v.TryGetProperty("deletedAt",out var deleted)&&deleted.ValueKind==JsonValueKind.Number&&deleted.TryGetDecimal(out var at)&&at>0;

    public static JsonElement StripMarker(JsonElement payload)
    {
        var node=JsonNode.Parse(payload.GetRawText())!.AsObject();
        node.Remove(DependencyMarker);
        return JsonSerializer.SerializeToElement(node);
    }
    static bool DependencyOnly(Entry e)=>e.Payload.TryGetProperty(DependencyMarker,out var marker)&&marker.ValueKind==JsonValueKind.True;
    static JsonElement MarkDependency(JsonElement payload)
    {
        var node=JsonNode.Parse(payload.GetRawText())!.AsObject();
        node[DependencyMarker]=true;
        return JsonSerializer.SerializeToElement(node);
    }
    static bool Valid(Entry e)
    {
        if(!StudySync.IsEntity(e.Entity)||!StudySessionContract.IsGid(e.Gid)||e.SourceRev<1||
            !History(e.Entity)&&e.SourceRev!=1||e.Payload.ValueKind!=JsonValueKind.Object||
            e.Payload.TryGetProperty("deletedAt",out _)||!UniqueFields(e.Payload)||!Portable(e.Payload))return false;
        if(e.Payload.TryGetProperty(DependencyMarker,out var marker)&&
           (e.Entity!=StudyPaceContract.ProfileEntity||marker.ValueKind!=JsonValueKind.True))return false;
        return e.Entity switch{
            DailyPlan.Entity=>DailyPlan.ValidTransferRevision(e.Payload),
            StudyPaceContract.ProfileEntity or StudyPaceContract.ResultEntity=>
                StudyPaceContract.Validate(e.Entity,e.Gid,StripMarker(e.Payload))==null,
            StudySessionContract.Entity=>StudySessionContract.Validate(e.Payload)==null,
            StudyContrastSessionContract.Entity=>StudyContrastSessionContract.Validate(e.Payload)==null,
            _=>false,
        };
    }

    public static Parsed Read(JsonElement root,JsonElement legacy)
    {
        if(!UniqueFields(root)||!ExactFields(root,"format","items","study")||
            !root.TryGetProperty("study",out var study)||!ExactFields(study,"schemaVersion","items")||
            Revision(study,"schemaVersion")!=1||!study.TryGetProperty("items",out var array)||array.ValueKind!=JsonValueKind.Array||
            array.GetArrayLength()+legacy.EnumerateArray().Count(i=>Api.Text(i,"entity")=="record")>MaxEntries)
            throw new InvalidDataException("学习包 study 段版本、结构或条数无效");
        var indexed=new Dictionary<(string,string,int),Entry>();int dups=0,projected=0;
        void Add(Entry entry)
        {
            if(!Valid(entry))throw new InvalidDataException("学习包 study 条目不符合便携契约");
            entry=entry with{Gid=entry.Gid.ToLowerInvariant()};
            var key=(entry.Entity,entry.Gid,entry.SourceRev);
            if(indexed.TryGetValue(key,out var old))
            {
                if(!JsonElement.DeepEquals(old.Payload,entry.Payload))throw new InvalidDataException("学习包同源修订内容冲突");
                dups++;
            }
            else indexed.Add(key,entry);
        }
        foreach(var item in array.EnumerateArray())
        {
            if(!ExactFields(item,"entity","gid","sourceRev","payload")||Revision(item,"sourceRev") is not {} rev)
                throw new InvalidDataException("学习包 study 条目无效");
            Add(new(Api.Text(item,"entity"),Api.Text(item,"gid"),rev,item.GetProperty("payload")));
        }
        var latest=indexed.Values.GroupBy(e=>(e.Entity,e.Gid)).ToDictionary(g=>g.Key,g=>g.MaxBy(e=>e.SourceRev)!);
        foreach(var old in legacy.EnumerateArray())
        {
            var entity=Api.Text(old,"entity");
            if(entity is not (DailyPlan.Entity or StudySessionContract.Entity))continue;
            var gid=Api.Text(old,"gid").ToLowerInvariant();
            if(!old.TryGetProperty("payload",out var payload))throw new InvalidDataException("学习包兼容投影缺少内容");
            if(latest.TryGetValue((entity,gid),out var match))
            {
                if(!JsonElement.DeepEquals(match.Payload,payload))throw new InvalidDataException("旧投影与 study 最新修订不一致");
                projected++;
            }
            else Add(new(entity,gid,1,payload));
        }
        if(indexed.Count+legacy.EnumerateArray().Count(i=>Api.Text(i,"entity")=="record")>MaxEntries)
            throw new InvalidDataException("学习包 study 条目超限");
        return new(indexed.Values.ToArray(),projected,dups);
    }

    public static async Task<Segment> Export(QBankDbContext db,string owner)
    {
        var entries=new List<Entry>();
        void AddEntry(Entry entry)
        {
            if(entries.Count>=MaxEntries)throw new EntryLimitException();
            entries.Add(entry);
        }
        await foreach(var r in db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==DailyPlan.Entity)
            .OrderBy(r=>r.Rev).AsAsyncEnumerable())
            AddEntry(new(r.Entity,r.Gid,r.Rev,Parse(r.PayloadJson)));
        var results=await db.PaceResults.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0).ToListAsync();
        // A deleted/missing current profile can still have an exact historical reference in a completed result.
        // Export only the dependency history, not a deletion signal or an active template.
        var activeProfiles=await db.PaceProfiles.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0).ToListAsync();
        var required=activeProfiles.ToDictionary(r=>r.Gid,r=>r.Rev,StringComparer.Ordinal);
        var active=required.Keys.ToHashSet(StringComparer.Ordinal);
        foreach(var row in results)
        {
            var snapshot=Parse(row.PayloadJson).GetProperty("profileSnapshot");
            if(snapshot.TryGetProperty("profileGid",out var gid)&&Revision(snapshot,"profileRev") is {} rev)
            {
                var key=gid.GetString()!.ToLowerInvariant();
                required[key]=Math.Max(required.GetValueOrDefault(key),rev);
            }
        }
        var gids=required.Keys.ToArray();
        if(gids.Length>0)
        {
            var histories=db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==StudyPaceContract.ProfileEntity&&gids.Contains(r.Gid))
                .OrderBy(r=>r.Gid).ThenBy(r=>r.Rev).AsAsyncEnumerable();
            await foreach(var row in histories)
            {
                if(row.Rev>required[row.Gid])continue;
                var p=Parse(row.PayloadJson);
                if(p.TryGetProperty("deletedAt",out _))continue;
                AddEntry(new(row.Entity,row.Gid,row.Rev,active.Contains(row.Gid)?p:MarkDependency(p)));
            }
        }
        await foreach(var row in db.CalcSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0)
                    .OrderBy(r=>r.Seq).AsAsyncEnumerable())AddEntry(new(StudySessionContract.Entity,row.Gid,row.Rev,Parse(row.PayloadJson)));
        foreach(var row in results.OrderBy(r=>r.Seq))AddEntry(new(StudyPaceContract.ResultEntity,row.Gid,row.Rev,Parse(row.PayloadJson)));
        await foreach(var row in db.ContrastSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0)
                    .OrderBy(r=>r.Seq).AsAsyncEnumerable())AddEntry(new(StudyContrastSessionContract.Entity,row.Gid,row.Rev,Parse(row.PayloadJson)));
        if(entries.Any(e=>!Valid(e)))throw new InvalidDataException("学习包含不可便携字段");
        return new(1,entries);
    }

    static bool Dense(Entry[] entries)=>entries.Length>0&&entries.Select((entry,index)=>entry.SourceRev==index+1).All(x=>x);
    static bool Same(Revision? row,Entry entry)=>row!=null&&JsonElement.DeepEquals(Parse(row.PayloadJson),StripMarker(entry.Payload));
    static async Task ImportPlan(QBankDbContext db,string owner,Entry[] entries,Report report,long now)
    {
        if(entries.Length==0)return;
        var gids=entries.Select(e=>e.Gid).Distinct().ToArray();
        var existing=await db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==DailyPlan.Entity).ToListAsync();
        if(gids.Length!=1)
        {
            foreach(var e in entries)report.Conflict(e,"MULTIPLE_SOURCE_PLANS");
            return;
        }
        if(existing.Count>0)
        {
            foreach(var e in entries)
                if(Same(existing.FirstOrDefault(r=>r.Gid==e.Gid&&r.Rev==e.SourceRev),e))report.Skipped++;
                else report.Conflict(e,"TARGET_PLAN_EXISTS");
            return;
        }
        entries=entries.OrderBy(e=>e.SourceRev).ToArray();
        if(!Dense(entries))
        {
            foreach(var e in entries)report.Wait(e,"MISSING_PLAN_REVISION");
            return;
        }
        foreach(var e in entries)
        {
            SyncPush.RecordRevision(db,owner,e.Entity,e.Gid,e.SourceRev,DailyPlan.NormalizeTransferRevision(e.Payload),"",now);
            Accounts.RecordChange(db,owner,e.Entity,e.Gid,"upsert",e.SourceRev,now);
            report.Added++;
        }
        await db.SaveChangesAsync();
    }

    static async Task<HashSet<string>> ImportProfiles(QBankDbContext db,string owner,Entry[] entries,IReadOnlySet<string> dependencies,Report report,long now)
    {
        var blocked=new HashSet<string>(StringComparer.Ordinal);
        foreach(var group in entries.GroupBy(e=>e.Gid,StringComparer.Ordinal))
        {
            var ordered=group.OrderBy(e=>e.SourceRev).ToArray();
            var dependency=ordered.All(DependencyOnly);
            if(dependency&&!dependencies.Contains(group.Key))
            {foreach(var e in ordered)report.Wait(e,"UNUSED_PROFILE_DEPENDENCY");blocked.Add(group.Key);continue;}
            // No profile may combine active and dependency-only transfer metadata.
            if(!dependency&&ordered.Any(DependencyOnly))
            {
                foreach(var e in ordered)report.Conflict(e,"MIXED_PROFILE_HISTORY");blocked.Add(group.Key);continue;
            }
            if(!Dense(ordered))
            {
                foreach(var e in ordered)report.Wait(e,"MISSING_PROFILE_REVISION");blocked.Add(group.Key);continue;
            }
            var current=await db.PaceProfiles.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==group.Key);
            var dependencyRow=await db.PaceProfileDependencies.AsNoTracking().AnyAsync(r=>r.AccountId==owner&&r.Gid==group.Key);
            var existing=await db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==StudyPaceContract.ProfileEntity&&r.Gid==group.Key).ToListAsync();
            if(current!=null||dependencyRow||existing.Count>0)
            {
                if(!dependency&&(dependencyRow||current?.DeletedAt>0))
                {
                    foreach(var e in ordered)report.Conflict(e,"PROFILE_HISTORICAL_ONLY_OR_DELETED");blocked.Add(group.Key);continue;
                }
                foreach(var e in ordered)
                    if(Same(existing.FirstOrDefault(r=>r.Rev==e.SourceRev),e))report.Skipped++;
                    else {report.Conflict(e,"TARGET_PROFILE_CONFLICT");blocked.Add(group.Key);}
                continue;
            }
            var changes=new List<Change>();
            foreach(var e in ordered)
            {
                var payload=StripMarker(e.Payload);
                SyncPush.RecordRevision(db,owner,e.Entity,e.Gid,e.SourceRev,payload,"",now);
                if(!dependency)changes.Add(Accounts.RecordChange(db,owner,e.Entity,e.Gid,"upsert",e.SourceRev,now));
                report.Added++;
            }
            if(dependency)
            {
                db.PaceProfileDependencies.Add(new PaceProfileDependency{AccountId=owner,Gid=group.Key});
                await db.SaveChangesAsync();
                continue;
            }
            var last=ordered[^1];
            var profile=new PaceProfileRow{AccountId=owner,Gid=last.Gid,Rev=last.SourceRev,UpdatedAt=now,
                PayloadJson=StripMarker(last.Payload).GetRawText()};
            db.PaceProfiles.Add(profile);
            await db.SaveChangesAsync();profile.Seq=changes[^1].Seq;await db.SaveChangesAsync();
        }
        return blocked;
    }

    static async Task ImportCalculations(QBankDbContext db,Account account,Entry[] entries,Report report,long now)
    {
        var owner=account.Id;
        var blocked=new HashSet<string>(StringComparer.Ordinal);
        // Existing active identical rows are duplicates even if their original parent has since been deleted.
        var pending=new List<Entry>();
        foreach(var e in entries)
        {
            var row=await db.CalcSessions.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==e.Gid);
            if(row==null){pending.Add(e);continue;}
            if(row.DeletedAt==0&&JsonElement.DeepEquals(Parse(row.PayloadJson),e.Payload))report.Skipped++;
            else{report.Conflict(e,row.DeletedAt>0?"TARGET_TOMBSTONED":"TARGET_CALC_CONFLICT");blocked.Add(e.Gid);}
        }
        while(pending.Count>0)
        {
            var progress=false;
            foreach(var e in pending.ToArray())
            {
                var parent=StudySessionContract.ReadOptionalGid(e.Payload,"sourceGid");
                if(parent!=null&&blocked.Contains(parent))
                {report.Wait(e,"ROOT_CONFLICT");blocked.Add(e.Gid);pending.Remove(e);progress=true;continue;}
                if(parent!=null&&!await db.CalcSessions.AnyAsync(r=>r.AccountId==owner&&r.Gid==parent&&r.DeletedAt==0))
                {
                    // Keep dependent entries for a later pass if their root is in this package.
                    if(pending.Any(p=>p.Gid==parent))continue;
                    report.Wait(e,"ROOT_MISSING_OR_DELETED");blocked.Add(e.Gid);pending.Remove(e);progress=true;continue;
                }
                var r=await StudySync.ApplyAsync(db,account,0,e.Gid,"upsert",0,e.Payload,"",now);
                if(r.Status=="applied")report.Added++;
                else{report.Conflict(e,"CALC_REPLAY_INVALID");blocked.Add(e.Gid);}
                pending.Remove(e);progress=true;
            }
            if(progress)continue;
            foreach(var e in pending)report.Wait(e,"ROOT_CYCLE_OR_MISSING");
            break;
        }
    }

    public static async Task<Report> Import(QBankDbContext db,Account account,Parsed parsed,IReadOnlySet<string> blockedRecords,long now)
    {
        var owner=account.Id;
        var report=new Report{Skipped=parsed.ProjectionDuplicates+parsed.SourceDuplicates};
        var entries=parsed.Entries;
        await ImportPlan(db,owner,entries.Where(e=>e.Entity==DailyPlan.Entity).ToArray(),report,now);
        var refs=entries.Where(e=>e.Entity==StudyPaceContract.ResultEntity).Select(e=>Api.Text(e.Payload.GetProperty("profileSnapshot"),"profileGid").ToLowerInvariant()).Where(x=>x.Length>0).ToHashSet(StringComparer.Ordinal);
        var blockedProfiles=await ImportProfiles(db,owner,entries.Where(e=>e.Entity==StudyPaceContract.ProfileEntity).ToArray(),refs,report,now);
        await ImportCalculations(db,account,entries.Where(e=>e.Entity==StudySessionContract.Entity).ToArray(),report,now);
        foreach(var e in entries.Where(e=>e.Entity==StudyPaceContract.ResultEntity))
        {
            var current=await db.PaceResults.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==e.Gid);
            if(current!=null)
            {
                if(current.DeletedAt==0&&JsonElement.DeepEquals(Parse(current.PayloadJson),e.Payload))report.Skipped++;
                else report.Conflict(e,current.DeletedAt>0?"TARGET_TOMBSTONED":"TARGET_PACE_CONFLICT");
                continue;
            }
            var parent=Api.Text(e.Payload,"recordGid");
            if(blockedRecords.Contains(parent))
            {report.Wait(e,"PARENT_RECORD_CONFLICT");continue;}
            var snapshot=e.Payload.GetProperty("profileSnapshot");
            if(snapshot.TryGetProperty("profileGid",out var profile)&&blockedProfiles.Contains(profile.GetString()!.ToLowerInvariant()))
            {report.Wait(e,"PROFILE_HISTORY_CONFLICT");continue;}
            var r=await PaceSync.Apply(db,account,0,e.Entity,e.Gid,"upsert",0,e.Payload,"",now);
            if(r.Status=="applied")report.Added++;
            else if(r.Status=="conflict")report.Conflict(e,"TARGET_PACE_PARENT_CONFLICT");
            else report.Wait(e,"MISSING_OR_INVALID_PACE_DEPENDENCY");
        }
        var contrasts=entries.Where(e=>e.Entity==StudyContrastSessionContract.Entity).ToArray();
        if(contrasts.Length==0)return report;
        var proofKey=await StudyContrastKeyStore.LoadAsync(db);
        foreach(var e in contrasts)
        {
            var raw=e.Payload;
            var verified=StudyContrastProof.VerifySession(proofKey,owner,raw)&&!raw.TryGetProperty(ImportProvenance,out _);
            if(!verified)
            {
                var node=JsonNode.Parse(raw.GetRawText())!.AsObject();
                node[ImportProvenance]="unverified-history";
                raw=JsonSerializer.SerializeToElement(node);
            }
            var row=await db.ContrastSessions.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==e.Gid);
            if(row!=null)
            {
                if(row.DeletedAt==0&&JsonElement.DeepEquals(Parse(row.PayloadJson),raw))report.Skipped++;
                else report.Conflict(e,row.DeletedAt>0?"TARGET_TOMBSTONED":"TARGET_CONTRAST_CONFLICT");
                continue;
            }
            // Explicit package import is a historical provenance route, not normal new exercise sync.
            // No source content is created, and no proof is signed or upgraded.
            row=new ContrastSessionRow{AccountId=owner,Gid=e.Gid,Rev=1,UpdatedAt=now,
                FinishedAt=(long)raw.GetProperty("finishedAt").GetDecimal(),PayloadJson=raw.GetRawText(),
                Source=Api.Text(raw,"source"),GroupGid=Api.Text(raw,"groupGid").ToLowerInvariant(),
                ContentRev=(long)raw.GetProperty("contentRev").GetDecimal(),ContentHash=Api.Text(raw,"contentHash")};
            db.ContrastSessions.Add(row);
            SyncPush.RecordRevision(db,owner,e.Entity,e.Gid,e.SourceRev,raw,"",now);
            var change=Accounts.RecordChange(db,owner,e.Entity,e.Gid,"upsert",1,now);
            await db.SaveChangesAsync();row.Seq=change.Seq;await db.SaveChangesAsync();
            report.Added++;if(!verified)report.UnverifiedHistorical++;
        }
        return report;
    }
}
