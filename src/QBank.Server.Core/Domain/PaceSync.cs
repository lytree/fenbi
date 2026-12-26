using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

/// <summary>Account-scoped M4 persistence. No scoring writes. All callers write under the owner lock.</summary>
public static class PaceSync
{
    public static bool IsEntity(string entity) => entity is StudyPaceContract.ProfileEntity or StudyPaceContract.ResultEntity;
    static JsonElement Parse(string json) => JsonSerializer.Deserialize<JsonElement>(json);
    static JsonElement Tombstone(long now) => JsonSerializer.SerializeToElement(new {schemaVersion=1,deletedAt=now});
    static PushResult Invalid(int index,string field) =>
        SyncPush.PushRejected(index,"VALIDATION_FAILED","控时参数无效",new{field});
    public static Task<bool> Owns(QBankDbContext db,string owner,string entity,string gid) =>
        entity==StudyPaceContract.ProfileEntity
            ? db.PaceProfiles.AnyAsync(r=>r.AccountId==owner&&r.Gid==gid)
            : db.PaceResults.AnyAsync(r=>r.AccountId==owner&&r.Gid==gid);

    public static async Task<object?> Load(QBankDbContext db,string owner,string entity,string gid,int? rev)
    {
        string? json;
        if(rev.HasValue)
            json=await db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==entity&&r.Gid==gid&&r.Rev==rev)
                .Select(r=>r.PayloadJson).FirstOrDefaultAsync();
        else if(entity==StudyPaceContract.ProfileEntity)
            json=await db.PaceProfiles.AsNoTracking().Where(r=>r.AccountId==owner&&r.Gid==gid).Select(r=>r.PayloadJson).FirstOrDefaultAsync();
        else
            json=await db.PaceResults.AsNoTracking().Where(r=>r.AccountId==owner&&r.Gid==gid).Select(r=>r.PayloadJson).FirstOrDefaultAsync();
        return json is null?null:Parse(json);
    }

    public static async Task<IResult> Profiles(QBankDbContext db,string owner)
    {
        var rows=await db.PaceProfiles.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0)
            .OrderByDescending(r=>r.UpdatedAt).ThenBy(r=>r.Gid).ToListAsync();
        return Results.Json(rows.Select(r=>new{r.Gid,r.Rev,r.UpdatedAt,payload=Parse(r.PayloadJson)}),Api.PushJson);
    }
    public static async Task<IResult> ResultsForRecord(QBankDbContext db,string owner,string? recordGid)
    {
        if(string.IsNullOrWhiteSpace(recordGid)||recordGid.Length>StudyPaceContract.MaxIdentifierLength)
            return Api.Error(400,"VALIDATION_FAILED","缺少作答记录标识");
        var rows=await db.PaceResults.AsNoTracking().Where(r=>r.AccountId==owner&&r.RecordGid==recordGid&&r.DeletedAt==0&&
             db.Records.Any(p=>p.AccountId==owner&&p.Gid==r.RecordGid)).ToListAsync();
        return Results.Json(rows.Select(r=>new{r.Gid,r.Rev,r.UpdatedAt,payload=Parse(r.PayloadJson)}),Api.PushJson);
    }

    public static async Task<PushResult> Apply(QBankDbContext db,Account account,int index,string entity,string gid,
        string op,int basis,JsonElement payload,string device,long now)
    {
        if(op!="upsert"||basis<0)return Invalid(index,"op");
        if(payload.ValueKind==JsonValueKind.Object&&payload.TryGetProperty(StudyTransfer.DependencyMarker,out _))return Invalid(index,StudyTransfer.DependencyMarker);
        if(StudyPaceContract.Validate(entity,gid,payload) is {} invalid)return Invalid(index,invalid);
        gid=gid.ToLowerInvariant();
        return entity==StudyPaceContract.ProfileEntity
            ? await SaveProfile(db,account.Id,index,gid,basis,payload,device,now)
            : await SaveResult(db,account.Id,index,gid,basis,payload,device,now);
    }

    static JsonElement MergeProfile(JsonElement previous,JsonElement next)
    {
        var merged=JsonNode.Parse(previous.GetRawText())!.AsObject();
        var changes=JsonNode.Parse(next.GetRawText())!.AsObject();
        foreach(var pair in changes)
        {
            if(pair.Key=="sections" && pair.Value is JsonArray sections && merged["sections"] is JsonArray old)
            {
                var lookup=old.OfType<JsonObject>().ToDictionary(s=>s["key"]!.GetValue<string>(),StringComparer.Ordinal);
                var array=new JsonArray();
                foreach(var section in sections.OfType<JsonObject>())
                {
                    var key=section["key"]!.GetValue<string>();
                    var item=lookup.TryGetValue(key,out var saved)?saved.DeepClone().AsObject():new JsonObject();
                    foreach(var field in section)item[field.Key]=field.Value?.DeepClone();
                    array.Add(item);
                }
                merged["sections"]=array;
            }
            else merged[pair.Key]=pair.Value?.DeepClone();
        }
        return JsonSerializer.SerializeToElement(merged);
    }

    static async Task<PushResult> SaveProfile(QBankDbContext db,string owner,int index,string gid,int basis,JsonElement p,string device,long now)
    {
        var row=await db.PaceProfiles.SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==gid);
        var deleting=p.TryGetProperty("deletedAt",out var deleted);
        if(row!=null)
        {
            var previous=Parse(row.PayloadJson);
            if(JsonElement.DeepEquals(previous,p))return SyncPush.PushApplied(index,row.Rev,row.Seq);
            if(row.DeletedAt>0)return SyncPush.PushRejected(index,"STUDY_SESSION_DELETED","配时模板已删除");
            if(row.Rev!=basis)return SyncPush.PushConflict(index,row.Rev,new{row.Gid,payload=previous});
            if(!deleting)p=MergeProfile(previous,p);
            if(JsonElement.DeepEquals(previous,p))return SyncPush.PushApplied(index,row.Rev,row.Seq);
            row.Rev++;
            if(deleting)row.DeletedAt=(long)deleted.GetDecimal();
        }
        else
        {
            if(deleting)return SyncPush.PushRejected(index,"NOT_FOUND","找不到配时模板");
            if(await db.PaceProfileDependencies.AnyAsync(r=>r.AccountId==owner&&r.Gid==gid)||
               await db.Revisions.AnyAsync(r=>r.AccountId==owner&&r.Entity==StudyPaceContract.ProfileEntity&&r.Gid==gid))
                return SyncPush.PushRejected(index,"STUDY_SESSION_DELETED","历史模板依赖不可作为活动模板恢复");
            if(basis!=0)return SyncPush.PushConflict(index,0);
            row=new PaceProfileRow{AccountId=owner,Gid=gid,Rev=1};
            db.PaceProfiles.Add(row);
        }
        row.PayloadJson=p.GetRawText();row.UpdatedAt=now;
        SyncPush.RecordRevision(db,owner,StudyPaceContract.ProfileEntity,gid,row.Rev,p,device,now);
        var change=Accounts.RecordChange(db,owner,StudyPaceContract.ProfileEntity,gid,"upsert",row.Rev,now);
        await db.SaveChangesAsync();
        row.Seq=change.Seq;
        await db.SaveChangesAsync();
        return SyncPush.PushApplied(index,row.Rev,row.Seq);
    }

    sealed record ParentOrder(IReadOnlyList<StudyPaceContract.ParentItem> Items,bool Ready);
    static async Task<ParentOrder> ParentItems(QBankDbContext db,RecordRow record)
    {
        int? expectedCount=null;
        try
        {
            var selection=Parse(record.SelectionJson);
            if(selection.ValueKind==JsonValueKind.Object)
            {
                if(selection.TryGetProperty("questionGids",out var qids))
                {
                    // Explicit but invalid selection is a true mismatch, not a retryable dependency.
                    if(qids.ValueKind!=JsonValueKind.Array)return new([],true);
                    var result=new List<StudyPaceContract.ParentItem>();
                    foreach(var q in qids.EnumerateArray())
                    {
                        if(q.ValueKind!=JsonValueKind.String||string.IsNullOrWhiteSpace(q.GetString()))return new([],true);
                        result.Add(new(result.Count,q.GetString()!));
                    }
                    return new(result,true);
                }
                if(selection.TryGetProperty("count",out var count)&&count.ValueKind==JsonValueKind.Number&&
                    count.TryGetInt32(out var n)&&n>0)expectedCount=n;
            }
        }
        catch(JsonException){return new([],true);}
        var items=await db.RecordItems.AsNoTracking().Where(r=>r.RecordGid==record.Gid)
            .Select(r=>new StudyPaceContract.ParentItem(r.Position,r.QuestionGid)).ToListAsync();
        if(items.Count==0)items=await db.RecordAnswers.AsNoTracking().Where(r=>r.RecordGid==record.Gid)
            .Select(r=>new StudyPaceContract.ParentItem(r.Position,r.QuestionGid)).ToListAsync();
        // Older Android sync stores count only in the record header. If the parent batch was
        // split, do not classify its still-incomplete question list as a permanent mismatch.
        return new(items,items.Count>0&&(!expectedCount.HasValue||items.Count>=expectedCount.Value));
    }

    static int? ExamBudget(RecordRow record)
    {
        try
        {
            var settings=Parse(record.SettingsJson);
            if(settings.ValueKind==JsonValueKind.Object&&settings.TryGetProperty("timingEnabled",out var enabled)&&enabled.ValueKind==JsonValueKind.True&&
               settings.TryGetProperty("durationMin",out var minutes)&&minutes.ValueKind==JsonValueKind.Number&&minutes.TryGetDecimal(out var min)&&
               min>0&&min<=int.MaxValue/60m)return (int)decimal.Floor(min*60);
        }
        catch(JsonException){}
        return null;
    }

    static async Task<PushResult> SaveResult(QBankDbContext db,string owner,int index,string gid,int basis,JsonElement p,string device,long now)
    {
        // Results are immutable and removed only with the parent record. Client-authored tombstones cannot override this.
        if(p.TryGetProperty("deletedAt",out _))return Invalid(index,"deletedAt");
        var existing=await db.PaceResults.SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==gid);
        if(existing!=null)
        {
            if(existing.DeletedAt>0)return SyncPush.PushRejected(index,"STUDY_SESSION_DELETED","控时记录已删除");
            if(JsonElement.DeepEquals(Parse(existing.PayloadJson),p))return SyncPush.PushApplied(index,existing.Rev,existing.Seq);
            return SyncPush.PushRejected(index,"IMMUTABLE_SESSION","已确认的控时记录不能更改");
        }
        if(basis!=0)return SyncPush.PushConflict(index,0);
        var recordGid=p.GetProperty("recordGid").GetString()!;
        if(await db.RecordTombstones.AnyAsync(r=>r.AccountId==owner&&r.RecordGid==recordGid))
            return SyncPush.PushRejected(index,"PARENT_DELETED","作答记录已删除");
        var parent=await db.Records.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==recordGid);
        if(parent==null||parent.Status!=SessionContract.RecordStatusDone||parent.SubmittedAt<=0)
            return SyncPush.PushRejected(index,"PARENT_NOT_READY","等待已确认的作答记录");
        var duplicate=await db.PaceResults.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.RecordGid==recordGid);
        if(duplicate!=null)return SyncPush.PushConflict(index,duplicate.Rev,new{duplicate.Gid,payload=Parse(duplicate.PayloadJson)});
        var order=await ParentItems(db,parent);
        if(!order.Ready)return SyncPush.PushRejected(index,"PARENT_NOT_READY","等待完整的作答题序");
        var parentSnapshot=new StudyPaceContract.ParentRecord(owner,parent.Gid,parent.Status,parent.SubmittedAt,false,
            order.Items,ExamBudget(parent));
        if(StudyPaceContract.ValidateResultAgainstParent(gid,p,owner,parentSnapshot) is {} error)return Invalid(index,error);
        var snapshot=p.GetProperty("profileSnapshot");
        if(snapshot.TryGetProperty("profileGid",out var profileGid))
        {
            var rev=(int)snapshot.GetProperty("profileRev").GetDecimal();
            var frozen=await db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==StudyPaceContract.ProfileEntity&&
                r.Gid==profileGid.GetString()!.ToLowerInvariant()&&r.Rev==rev).Select(r=>r.PayloadJson).FirstOrDefaultAsync();
            if(frozen==null)return SyncPush.PushRejected(index,"NOT_FOUND","找不到冻结配时模板版本");
            var profile=Parse(frozen);
            foreach(var field in new[]{"name","warningSec","sections"})
                if(!profile.TryGetProperty(field,out var original)||!JsonElement.DeepEquals(original,snapshot.GetProperty(field)))
                    return Invalid(index,"profileSnapshot."+field);
        }
        var row=new PaceResultRow{AccountId=owner,Gid=gid,RecordGid=recordGid,Rev=1,UpdatedAt=now,PayloadJson=p.GetRawText()};
        db.PaceResults.Add(row);
        SyncPush.RecordRevision(db,owner,StudyPaceContract.ResultEntity,gid,row.Rev,p,device,now);
        var change=Accounts.RecordChange(db,owner,StudyPaceContract.ResultEntity,gid,"upsert",row.Rev,now);
        await db.SaveChangesAsync();
        row.Seq=change.Seq;
        await db.SaveChangesAsync();
        return SyncPush.PushApplied(index,row.Rev,row.Seq);
    }

    /// <summary>Latest at most 20 genuine answered position timings; missing or repeated-but-unanswered positions are excluded.</summary>
    public static async Task<long[]> RecentAnsweredDurations(QBankDbContext db,string owner,bool redo)
    {
        var query=from pace in db.PaceResults.AsNoTracking()
                  join record in db.Records.AsNoTracking()
                    on new{pace.AccountId,Gid=pace.RecordGid} equals new{record.AccountId,record.Gid}
                  where pace.AccountId==owner&&pace.DeletedAt==0&&record.Status==SessionContract.RecordStatusDone&&
                    (record.Preset=="wrong_redo"||(record.Preset==""&&record.SourceType=="record_wrong"))==redo
                  orderby record.SubmittedAt descending,pace.Gid descending
                  select new{pace.RecordGid,pace.PayloadJson};
        var values=new List<long>(20);
        const int pageSize=32;
        for(var offset=0;values.Count<20;offset+=pageSize)
        {
            var page=await query.Skip(offset).Take(pageSize).ToListAsync();
            if(page.Count==0)break;
            var ids=page.Select(r=>r.RecordGid).ToArray();
            var answers=(await db.RecordAnswers.AsNoTracking().Where(a=>ids.Contains(a.RecordGid)&&a.UserAnswer.Trim()!="")
                .Select(a=>new{a.RecordGid,a.Position,a.QuestionGid}).ToListAsync())
                .Select(a=>(a.RecordGid,a.Position,a.QuestionGid)).ToHashSet();
            foreach(var row in page)
            {
                foreach(var item in Parse(row.PayloadJson).GetProperty("itemTimes").EnumerateArray()
                    .OrderByDescending(t=>(int)t.GetProperty("position").GetDecimal()))
                {
                    var position=(int)item.GetProperty("position").GetDecimal();
                    if(!answers.Contains((row.RecordGid,position,item.GetProperty("questionGid").GetString()!)))continue;
                    var duration=item.GetProperty("durationMs");
                    if(duration.ValueKind!=JsonValueKind.Number)continue;
                    values.Add((long)duration.GetDecimal());
                    if(values.Count==20)break;
                }
                if(values.Count==20)break;
            }
            if(page.Count<pageSize)break;
        }
        return values.Order().ToArray();
    }
    public static async Task DeleteForRecord(QBankDbContext db,string owner,string recordGid,string device,long now)
    {
        var row=await db.PaceResults.SingleOrDefaultAsync(r=>r.AccountId==owner&&r.RecordGid==recordGid&&r.DeletedAt==0);
        if(row==null)return;
        var payload=Tombstone(now);
        row.Rev++;row.DeletedAt=now;row.UpdatedAt=now;row.PayloadJson=payload.GetRawText();
        SyncPush.RecordRevision(db,owner,StudyPaceContract.ResultEntity,row.Gid,row.Rev,payload,device,now);
        var change=Accounts.RecordChange(db,owner,StudyPaceContract.ResultEntity,row.Gid,"upsert",row.Rev,now);
        await db.SaveChangesAsync();
        row.Seq=change.Seq;
        // Outer parent delete SaveChanges commits both the record and pace tombstones.
    }
}
