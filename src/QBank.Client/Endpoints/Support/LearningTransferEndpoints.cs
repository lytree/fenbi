using Microsoft.EntityFrameworkCore;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Server.Endpoints.Support;

public static class LearningTransferEndpoints
{
    static string CopyId(string gid)=>new Guid(System.Security.Cryptography.SHA256.HashData(
        System.Text.Encoding.UTF8.GetBytes("qbank-restore:"+gid)).AsSpan(0,16)).ToString();
    const string Format="qbank-learning-v1";
    static JsonElement Projection(string entity,object value,bool enhanced)
    {
        var node=JsonSerializer.SerializeToNode(value,JsonSerializerOptions.Web)!.AsObject();
        // Review events are exported in source order; the target assigns its own sequence.
        if(entity=="review_event"){node.Remove("accountSeq");node.Remove("deviceId");}
        if(enhanced&&entity=="draft_answer"){node.Remove("deviceId");node.Remove("dirty");node.Remove("baseRev");}
        if(enhanced&&entity=="record")node.Remove("sourceDeviceId");
        return JsonSerializer.SerializeToElement(node,JsonSerializerOptions.Web);
    }
    static JsonElement NormalizeRecord(JsonElement payload)
    {
        // Legacy record DTO serializes selection/settings as objects, while SyncPush consumes
        // the saved JSON strings or nested session fields. Preserve the actual frozen order.
        var node=JsonNode.Parse(payload.GetRawText())!.AsObject();
        foreach(var key in new[]{"selectionJson","settingsJson"})
            if(node[key] is JsonObject or JsonArray)node[key]=node[key]!.ToJsonString();
        return JsonSerializer.SerializeToElement(node);
    }
    static bool ParentMatches(RecordRow row,JsonElement p)
    {
        // Never overwrite a target record or attach a new dependent result to an unrelated
        // record with the same identifier. Allow a subsequent target score revision.
        foreach(var (field,value) in new[]{("clientSessionId",row.ClientSessionId),("submissionId",row.SubmissionId),
            ("paperGid",row.PaperGid),("status",row.Status)})
            if(p.TryGetProperty(field,out var incoming)&&incoming.ValueKind==JsonValueKind.String&&
                incoming.GetString()!.Length>0&&value.Length>0&&incoming.GetString()!=value)return false;
        foreach(var (field,value) in new[]{("startedAt",row.StartedAt),("submittedAt",row.SubmittedAt)})
            if(p.TryGetProperty(field,out var incoming)&&incoming.ValueKind==JsonValueKind.Number&&incoming.TryGetInt64(out var time)&&
                time>0&&value>0&&time!=value)return false;
        if(p.TryGetProperty("selectionJson",out var selection)&&selection.ValueKind is JsonValueKind.Object or JsonValueKind.String)
        {
            try
            {
                var original=selection.ValueKind==JsonValueKind.String?JsonSerializer.Deserialize<JsonElement>(selection.GetString()!):selection;
                var destination=JsonSerializer.Deserialize<JsonElement>(row.SelectionJson);
                if(original.ValueKind==JsonValueKind.Object&&destination.ValueKind==JsonValueKind.Object&&
                    original.TryGetProperty("questionGids",out var originalOrder)&&destination.TryGetProperty("questionGids",out var targetOrder)&&
                    !JsonElement.DeepEquals(originalOrder,targetOrder))return false;
            }
            catch(JsonException){return false;}
        }
        return true;
    }
    public static IEndpointRouteBuilder MapLearningTransfer(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/learning-package",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            request.HttpContext.Response.Headers.CacheControl="private, no-store";
            var enhanced=StudyTransfer.Enabled(request.HttpContext);
            var owner=account.Id;var items=new List<object>();var unsafeContent=false;
            void Add(string entity,string gid,object payload)
            {
                var p=Projection(entity,payload,enhanced);
                if(enhanced&&(!StudyTransfer.Portable(p)||!StudyTransfer.UniqueFields(p))){unsafeContent=true;return;}
                items.Add(new{entity,gid,payload=p});
            }
            await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
            var records=db.Records.AsNoTracking().Where(r=>r.AccountId==owner);
            foreach(var row in await records.ToListAsync())Add("record",row.Gid,RecordStore.ToDto(row));
            foreach(var row in await db.RecordAnswers.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid)).ToListAsync())
                Add("record_answer",row.QuestionGid,await SyncPush.WithSnapshotAsync(db,RecordStore.ToDto(row),row.RecordGid,row.QuestionGid));
            foreach(var row in await db.RecordItems.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid)).ToListAsync())
                Add("record_item",$"{row.RecordGid}:{row.QuestionGid}",await SyncPush.WithSnapshotAsync(db,RecordStore.ToDto(row),row.RecordGid,row.QuestionGid));
            foreach(var row in await db.DraftAnswers.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid)).ToListAsync())
                Add("draft_answer",$"{row.RecordGid}:{row.QuestionGid}",RecordStore.ToDto(row));
            foreach(var row in await db.Notes.AsNoTracking().Where(x=>x.AccountId==owner).ToListAsync())
                Add("note",row.QuestionGid,new{row.Text});
            foreach(var row in await db.Favorites.AsNoTracking().Where(x=>x.AccountId==owner).ToListAsync())
                Add("favorite",row.QuestionGid,new{value=row.Value!=0});
            // Deleted parents are not portable; their result/withdraw events aren't exported as live facts.
            var review=await db.ReviewEvents.AsNoTracking().Where(x=>x.AccountId==owner &&
                (!enhanced||x.RecordGid==SessionContract.ManualRecordGid||records.Any(r=>r.Gid==x.RecordGid)))
                .OrderBy(x=>x.AccountSeq).ToListAsync();
            foreach(var row in review)
                if(!enhanced||row.RecordGid==SessionContract.ManualRecordGid||await records.AnyAsync(r=>r.Gid==row.RecordGid))
                    Add("review_event",row.EventId,RecordStore.ToDto(row));
            var plan=await db.Revisions.AsNoTracking().Where(x=>x.AccountId==owner&&x.Entity==DailyPlan.Entity)
                .OrderByDescending(x=>x.Rev).FirstOrDefaultAsync();
            if(plan!=null)Add(DailyPlan.Entity,plan.Gid,JsonSerializer.Deserialize<JsonElement>(plan.PayloadJson));
            foreach(var row in await db.CalcSessions.AsNoTracking().Where(x=>x.AccountId==owner&&x.DeletedAt==0).OrderBy(x=>x.Seq).ToListAsync())
                Add("calc_session",row.Gid,JsonSerializer.Deserialize<JsonElement>(row.PayloadJson));
            foreach(var row in await db.WebStates.AsNoTracking().Where(x=>x.AccountId==owner&&x.Value!=null&&x.Key.StartsWith("learn:")).ToListAsync())
                if(StudyTransfer.SafeWebState(row.Key,row.Value))Add("web_state",row.Key,new{row.Value});
            StudyTransfer.Segment? study=null;
            if(enhanced)
            {
                if(unsafeContent)return Api.Error(400,"NONPORTABLE_CONTENT","学习数据包含不支持迁移的结构或同步内部字段");
                try{study=await StudyTransfer.Export(db,owner);}
                catch(InvalidDataException){return Api.Error(400,"NONPORTABLE_CONTENT","学习数据包含不支持迁移的结构或超出条数上限");}
                if(items.Count>StudyTransfer.MaxEntries||study.Items.Count+await records.CountAsync()>StudyTransfer.MaxEntries)return Api.Error(413,"TOO_LARGE","学习包条数超过单次限制");
            }
            await tx.CommitAsync();
            var bytes=enhanced?JsonSerializer.SerializeToUtf8Bytes(new{format=Format,items,study},JsonSerializerOptions.Web):
                JsonSerializer.SerializeToUtf8Bytes(new{format=Format,items},JsonSerializerOptions.Web);
            if(bytes.Length>=Api.MaxJsonBytes)return Api.Error(413,"TOO_LARGE","学习包超过单次导入限制");
            return Results.File(bytes,"application/json","qbank-learning.json");
        });
        app.MapPost("/v1/learning-package",async (HttpRequest request,QBankDbContext db,bool? apply)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            request.HttpContext.Response.Headers.CacheControl="private, no-store";
            var data=await Api.ReadJson(request,Api.MaxJsonBytes);
            if(data is not {ValueKind:JsonValueKind.Object} root||Api.Text(root,"format")!=Format||
                !root.TryGetProperty("items",out var items)||items.ValueKind!=JsonValueKind.Array||
                !StudyTransfer.UniqueFields(root))
                return Api.Error(400,"INVALID","学习包版本或结构不正确");
            var enhanced=root.TryGetProperty("study",out _);
            if(enhanced&&!StudyTransfer.Enabled(request.HttpContext))return Api.Error(503,"FEATURE_DISABLED","扩展学习包迁移尚未开放");
            if(items.EnumerateArray().Any(i=>i.ValueKind!=JsonValueKind.Object||!i.TryGetProperty("payload",out var p)||
                p.ValueKind!=JsonValueKind.Object||Api.Text(i,"gid").Length is 0 or >1024))
                return Api.Error(400,"INVALID","学习包条目无效");
            StudyTransfer.Parsed? parsed=null;
            if(enhanced)
            {
                if(items.GetArrayLength()>StudyTransfer.MaxEntries||
                    items.EnumerateArray().Any(i=>Api.Text(i,"entity")!="web_state"&&!StudyTransfer.Portable(i.GetProperty("payload"))))
                    return Api.Error(400,"NONPORTABLE_CONTENT","学习包含同步内部字段或超过条数限制");
                try{parsed=StudyTransfer.Read(root,items);}
                catch(InvalidDataException ex){return Api.Error(400,"INVALID_STUDY_SEGMENT",ex.Message);}
            }
            var accepted=new HashSet<string>(StringComparer.Ordinal);
            var blockedRecords=new HashSet<string>(StringComparer.Ordinal);
            var pending=new List<StudyTransfer.Issue>();var conflicts=new List<StudyTransfer.Issue>();
            int added=0,skipped=0;
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,account.Id);
            // Parent records must precede children even if the source reordered JSON items.
            var ordered=enhanced?items.EnumerateArray().OrderBy(i=>Api.Text(i,"entity")=="record"?0:1).ToArray():items.EnumerateArray().ToArray();
            foreach(var item in ordered)
            {
                var entity=Api.Text(item,"entity");
                var gid=Api.Text(item,"gid");
                var p=item.GetProperty("payload");
                if(enhanced&&entity is DailyPlan.Entity or StudySessionContract.Entity)continue; // reconciled by new segment reader
                if(entity=="web_state"&&!StudyTransfer.SafeWebState(gid,Api.Text(p,"value")))
                {skipped++;continue;}
                if(enhanced&&entity=="record")
                {
                    var target=await db.Records.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(r=>r.Gid==gid);
                    var tomb=await db.RecordTombstones.AsNoTracking().AnyAsync(t=>t.RecordGid==gid);
                    if(target!=null||tomb)
                    {
                        if(tomb||target==null||target.AccountId!=account.Id||!ParentMatches(target,p))
                        {blockedRecords.Add(gid);conflicts.Add(new("record",gid,1,tomb?"TARGET_RECORD_DELETED":"TARGET_RECORD_CONFLICT"));}
                        else skipped++;
                        continue;
                    }
                    if(p.TryGetProperty("gid",out var sourceGid)&&sourceGid.ValueKind==JsonValueKind.String&&sourceGid.GetString()!=gid)
                    {blockedRecords.Add(gid);conflicts.Add(new("record",gid,1,"RECORD_ID_MISMATCH"));continue;}
                }
                if(enhanced&&entity is "record_answer" or "record_item" or "draft_answer" or "review_event"&&
                    blockedRecords.Contains(Api.Text(p,"recordGid")))
                {pending.Add(new(entity,gid,1,"PARENT_RECORD_CONFLICT"));continue;}
                var exists=entity switch
                {
                    "record"=>await db.Records.AnyAsync(r=>r.Gid==gid)||await db.RecordTombstones.AnyAsync(r=>r.RecordGid==gid),
                    "record_answer" or "record_item" or "draft_answer"=>!accepted.Contains(Api.Text(p,"recordGid")),
                    "note"=>await db.Notes.AnyAsync(n=>n.AccountId==account.Id&&n.QuestionGid==gid),
                    "favorite"=>await db.Favorites.AnyAsync(n=>n.AccountId==account.Id&&n.QuestionGid==gid),
                    "review_event"=>await db.ReviewEvents.AnyAsync(n=>n.EventId==gid),
                    "calc_session"=>await db.CalcSessions.AnyAsync(n=>n.AccountId==account.Id&&n.Gid==gid),
                    DailyPlan.Entity=>await db.Revisions.AnyAsync(n=>n.AccountId==account.Id&&n.Entity==DailyPlan.Entity),
                    "web_state"=>await db.WebStates.AnyAsync(n=>n.AccountId==account.Id&&n.Key==gid),
                    _=>true
                };
                if(exists){skipped++;continue;}
                if(entity=="web_state")
                {
                    db.WebStates.Add(new WebState{AccountId=account.Id,Key=gid,Rev=1,Value=Api.Text(p,"value")});
                    await db.SaveChangesAsync();
                }
                else
                {
                    if(entity=="calc_session"&&p.TryGetProperty("deletedAt",out _)){skipped++;continue;}
                    if(entity=="record")p=NormalizeRecord(p);
                    var normalized=JsonSerializer.SerializeToElement(new{entity,gid,payload=p,op="upsert",baseRev=0});
                    var outcome=await SyncPush.ApplyPushItemAsync(db,account,added,normalized,"",Api.Now());
                    if(outcome.Status!="applied")
                    {
                        if(enhanced&&entity=="record")
                        {blockedRecords.Add(gid);conflicts.Add(new("record",gid,1,"RECORD_IMPORT_CONFLICT_OR_MAPPING_REQUIRED"));}
                        else if(enhanced)pending.Add(new(entity,gid,1,"LEGACY_ITEM_NOT_APPLIED"));
                        else skipped++;
                        continue;
                    }
                    if(entity=="record")accepted.Add(gid);
                }
                added++;
            }
            StudyTransfer.Report? report=null;
            if(parsed!=null)
            {
                report=await StudyTransfer.Import(db,account,parsed,blockedRecords,Api.Now());
                added+=report.Added;skipped+=report.Skipped;pending.AddRange(report.Pending);conflicts.AddRange(report.Conflicts);
            }
            if(apply==true)await tx.CommitAsync();
            else await tx.RollbackAsync();
            return enhanced?Results.Json(new{added,addedRecords=accepted.Count,skipped,committed=apply==true,pending,conflicts,
                unverifiedHistorical=report?.UnverifiedHistorical??0,studyVersion=1}):
                Results.Json(new{added,addedRecords=accepted.Count,skipped,committed=apply==true});
        });
        app.MapGet("/v1/deleted-records",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var rows=await (from t in db.RecordTombstones
                join record in db.Records.IgnoreQueryFilters() on t.RecordGid equals record.Gid
                where t.AccountId==account.Id && record.AccountId==account.Id
                orderby t.DeletedAt descending
                select new {record.Gid,record.Name,record.PaperName,t.DeletedAt}).ToListAsync();
            var copies=(await db.Records.IgnoreQueryFilters().Where(r=>r.AccountId==account.Id)
                .Select(r=>r.Gid).ToListAsync()).ToHashSet();
            return Results.Json(rows.Where(r=>!copies.Contains(CopyId(r.Gid))));
        });
        app.MapPost("/v1/deleted-records/{gid}/restore",async (string gid,HttpRequest request,QBankDbContext db)=>{
            var now=Api.Now();
            var account=await Api.Auth(request,db,now);
            if(account is null)return Api.Unauthorized();
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,account.Id);
            var record=await db.Records.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(r=>r.Gid==gid&&r.AccountId==account.Id);
            if(record==null||!await db.RecordTombstones.AnyAsync(t=>t.AccountId==account.Id&&t.RecordGid==gid))
                return Api.Error(404,"NOT_FOUND","记录未删除或不存在");
            var id=CopyId(gid);
            if(await db.Records.IgnoreQueryFilters().AnyAsync(r=>r.Gid==id))
                return Results.Json(new {gid=id,restored=false});
            record.Gid=id;
            record.ClientSessionId=id;
            record.SubmissionId=id;
            record.Rev=1;
            db.Records.Add(record);
            void Change(string entity,string key,int rev)=>Accounts.RecordChange(db,account.Id,entity,key,"upsert",rev,now);
            Change("record",id,1);
            foreach(var row in await db.RecordItems.IgnoreQueryFilters().AsNoTracking().Where(r=>r.RecordGid==gid).ToListAsync()){
                row.RecordGid=id;db.RecordItems.Add(row);Change("record_item",id+":"+row.QuestionGid,row.Rev);
            }
            foreach(var row in await db.RecordAnswers.IgnoreQueryFilters().AsNoTracking().Where(r=>r.RecordGid==gid).ToListAsync()){
                row.RecordGid=id;db.RecordAnswers.Add(row);Change("record_answer",id+":"+row.QuestionGid,row.Rev);
            }
            foreach(var row in await db.DraftAnswers.IgnoreQueryFilters().AsNoTracking().Where(r=>r.RecordGid==gid&&r.DeletedAt==0).ToListAsync()){
                row.RecordGid=id;db.DraftAnswers.Add(row);Change("draft_answer",id+":"+row.QuestionGid,row.Rev);
            }
            foreach(var row in await db.RecordQuestionSnapshots.AsNoTracking().Where(r=>r.RecordGid==gid).ToListAsync()){
                row.RecordGid=id;db.RecordQuestionSnapshots.Add(row);
            }
            await db.SaveChangesAsync();
            await tx.CommitAsync();
            return Results.Json(new {gid=id,restored=true});
        });
        return app;
    }
}
