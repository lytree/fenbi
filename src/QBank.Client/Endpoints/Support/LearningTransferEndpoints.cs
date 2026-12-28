using Microsoft.EntityFrameworkCore;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Server.Endpoints.Support;

public static class LearningTransferEndpoints
{
    static string CopyId(string gid)=>new Guid(System.Security.Cryptography.SHA256.HashData(
        System.Text.Encoding.UTF8.GetBytes("qbank-restore:"+gid)).AsSpan(0,16)).ToString();
    const string Format="qbank-learning-v1";
    sealed class TransferSizeException:Exception {}
    sealed class TransferContentException:Exception {}
    static object WithSnapshot(object value,string? content)
    {
        if(content is null)return value;
        var payload=JsonSerializer.SerializeToNode(value)!.AsObject();
        payload["questionSnapshot"]=JsonNode.Parse(content);
        return payload;
    }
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
            var owner=account.Id;var ct=request.HttpContext.RequestAborted;
            IResult TooLarge(string limit)=>Api.Error(413,"TOO_LARGE",$"学习包超过单次{limit}限制；不会拆散记录与依赖。请保留完整原始数据，不能部分迁移。");
            await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable,ct);
            if(await PrivateAnswerPages.RequiresPrivatePackageAsync(db,owner,ct:ct))
                return PrivateAnswerPages.PrivatePackageRequired();
            var records=db.Records.AsNoTracking().Where(r=>r.AccountId==owner);
            var answers=db.RecordAnswers.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid));
            var recordItems=db.RecordItems.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid));
            var drafts=db.DraftAnswers.AsNoTracking().Where(a=>records.Any(r=>r.Gid==a.RecordGid));
            var notes=db.Notes.AsNoTracking().Where(x=>x.AccountId==owner);
            var favorites=db.Favorites.AsNoTracking().Where(x=>x.AccountId==owner);
            // Deleted parents are not portable; retain exactly the existing legacy behavior.
            var review=db.ReviewEvents.AsNoTracking().Where(x=>x.AccountId==owner&&
                (!enhanced||x.RecordGid==SessionContract.ManualRecordGid||records.Any(r=>r.Gid==x.RecordGid)));
            var plans=db.Revisions.AsNoTracking().Where(x=>x.AccountId==owner&&x.Entity==DailyPlan.Entity);
            var calc=db.CalcSessions.AsNoTracking().Where(x=>x.AccountId==owner&&x.DeletedAt==0);
            var web=db.WebStates.AsNoTracking().Where(x=>x.AccountId==owner&&x.Value!=null&&x.Key.StartsWith("learn:"));
            StudyTransfer.Segment? study=null;
            if(enhanced)
            {
                // Compute the cheap, exact compatible-projection count before materializing DTOs or snapshots.
                // The independent authoritative study+parent limit is kept unchanged.
                var parentCount=await records.LongCountAsync(ct);
                long count=parentCount;
                foreach(var n in new Func<Task<long>>[]{
                    ()=>answers.LongCountAsync(ct),()=>recordItems.LongCountAsync(ct),()=>drafts.LongCountAsync(ct),
                    ()=>notes.LongCountAsync(ct),()=>favorites.LongCountAsync(ct),()=>review.LongCountAsync(ct),
                    async()=>await plans.AnyAsync(ct)?1L:0L,()=>calc.LongCountAsync(ct)})
                {
                    if(count>StudyTransfer.MaxEntries)return TooLarge("10,000 条");
                    count+=await n();
                }
                if(count>StudyTransfer.MaxEntries)return TooLarge("10,000 条");
                await foreach(var row in web.Select(x=>new{x.Key,x.Value}).AsAsyncEnumerable().WithCancellation(ct))
                    if(StudyTransfer.SafeWebState(row.Key,row.Value)&&++count>StudyTransfer.MaxEntries)return TooLarge("10,000 条");
                // Lower bound before StudyTransfer builds the authoritative segment (profile histories can add more).
                var studyLowerBound=parentCount+await plans.LongCountAsync(ct)+await calc.LongCountAsync(ct)+
                    await db.PaceResults.LongCountAsync(x=>x.AccountId==owner&&x.DeletedAt==0,ct)+
                    await db.ContrastSessions.LongCountAsync(x=>x.AccountId==owner&&x.DeletedAt==0,ct);
                if(studyLowerBound>StudyTransfer.MaxEntries)return TooLarge("10,000 条");
                try{study=await StudyTransfer.Export(db,owner);}
                catch(StudyTransfer.EntryLimitException){return TooLarge("10,000 条");}
                catch(InvalidDataException){return Api.Error(400,"NONPORTABLE_CONTENT","学习数据包含不支持迁移的结构；完整数据保留，不能部分迁移");}
                if(study.Items.Count+parentCount>StudyTransfer.MaxEntries)return TooLarge("10,000 条");
            }
            // Accumulate only a bounded serialized package, not a second list of every projected payload.
            // Nothing is written to the HTTP response until the entire package is complete and validated.
            using var output=new MemoryStream();
            using var writer=new Utf8JsonWriter(output);
            void Budget()
            {
                if(writer.BytesCommitted+writer.BytesPending>=Api.MaxJsonBytes)throw new TransferSizeException();
                writer.Flush();
            }
            void Add(string entity,string gid,object payload)
            {
                var p=Projection(entity,payload,enhanced);
                if(enhanced&&(!StudyTransfer.Portable(p)||!StudyTransfer.UniqueFields(p)))throw new TransferContentException();
                JsonSerializer.Serialize(writer,new{entity,gid,payload=p},JsonSerializerOptions.Web);
                Budget();
            }
            try
            {
                writer.WriteStartObject();writer.WriteString("format",Format);writer.WriteStartArray("items");
                await foreach(var row in records.AsAsyncEnumerable().WithCancellation(ct))Add("record",row.Gid,RecordStore.ToDto(row));
                // One LEFT JOIN per child entity; preserve an absent snapshot and the exact record/question pair.
                var answerSnapshots=from row in answers
                    join snapshot in db.RecordQuestionSnapshots.AsNoTracking()
                    on new{row.RecordGid,row.QuestionGid} equals new{snapshot.RecordGid,snapshot.QuestionGid} into snapshots
                    from snapshot in snapshots.DefaultIfEmpty()
                    select new{Row=row,Content=snapshot==null?null:snapshot.ContentJson};
                await foreach(var entry in answerSnapshots.AsAsyncEnumerable().WithCancellation(ct))
                    Add("record_answer",entry.Row.QuestionGid,WithSnapshot(RecordStore.ToDto(entry.Row),entry.Content));
                var itemSnapshots=from row in recordItems
                    join snapshot in db.RecordQuestionSnapshots.AsNoTracking()
                    on new{row.RecordGid,row.QuestionGid} equals new{snapshot.RecordGid,snapshot.QuestionGid} into snapshots
                    from snapshot in snapshots.DefaultIfEmpty()
                    select new{Row=row,Content=snapshot==null?null:snapshot.ContentJson};
                await foreach(var entry in itemSnapshots.AsAsyncEnumerable().WithCancellation(ct))
                    Add("record_item",$"{entry.Row.RecordGid}:{entry.Row.QuestionGid}",WithSnapshot(RecordStore.ToDto(entry.Row),entry.Content));
                await foreach(var row in drafts.AsAsyncEnumerable().WithCancellation(ct))
                    Add("draft_answer",$"{row.RecordGid}:{row.QuestionGid}",RecordStore.ToDto(row));
                await foreach(var row in notes.AsAsyncEnumerable().WithCancellation(ct))
                    Add("note",row.QuestionGid,new{row.Text});
                await foreach(var row in favorites.AsAsyncEnumerable().WithCancellation(ct))
                    Add("favorite",row.QuestionGid,new{value=row.Value!=0});
                // Parent filter already evaluated in SQL in the same serializable snapshot.
                await foreach(var row in review.OrderBy(x=>x.AccountSeq).AsAsyncEnumerable().WithCancellation(ct))
                    Add("review_event",row.EventId,RecordStore.ToDto(row));
                var plan=await plans.OrderByDescending(x=>x.Rev).FirstOrDefaultAsync(ct);
                if(plan!=null)Add(DailyPlan.Entity,plan.Gid,JsonSerializer.Deserialize<JsonElement>(plan.PayloadJson));
                await foreach(var row in calc.OrderBy(x=>x.Seq).AsAsyncEnumerable().WithCancellation(ct))
                    Add("calc_session",row.Gid,JsonSerializer.Deserialize<JsonElement>(row.PayloadJson));
                await foreach(var row in web.AsAsyncEnumerable().WithCancellation(ct))
                    if(StudyTransfer.SafeWebState(row.Key,row.Value))Add("web_state",row.Key,new{row.Value});
                writer.WriteEndArray();
                if(study is not null)
                {
                    writer.WriteStartObject("study");writer.WriteNumber("schemaVersion",study.SchemaVersion);writer.WriteStartArray("items");
                    foreach(var entry in study.Items){JsonSerializer.Serialize(writer,entry,JsonSerializerOptions.Web);Budget();}
                    writer.WriteEndArray();writer.WriteEndObject();
                }
                writer.WriteEndObject();Budget();
            }
            catch(TransferSizeException){return TooLarge("25 MiB");}
            catch(TransferContentException){return Api.Error(400,"NONPORTABLE_CONTENT","学习数据包含不支持迁移的结构或同步内部字段");}
            await tx.CommitAsync(ct);
            return Results.File(output.ToArray(),"application/json","qbank-learning.json");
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
            if(PrivateAnswerPages.ContainsPrivateMetadata(root))return PrivateAnswerPages.PrivatePackageRequired();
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
            // Archived plans may migrate by default after the active UI retires.
            // Explicit rollback gates still reject an entire affected package.
            // Reject the complete package before transaction; the user's file remains intact.
            var legacyPlan=items.EnumerateArray().Any(i=>Api.Text(i,"entity").Trim().ToLowerInvariant()==DailyPlan.Entity);
            var legacyReplay=items.EnumerateArray().Any(StudyFeatureGates.IsReplay);
            var segmentPlan=parsed?.Entries.Any(e=>e.Entity==DailyPlan.Entity)==true;
            var segmentReplay=parsed?.Entries.Any(e=>e.Entity==StudySessionContract.Entity&&Api.Text(e.Payload,"mode")=="replay"&&!e.Payload.TryGetProperty("deletedAt",out _))==true;
            if(StudyFeatureGates.RejectTransfer(request.HttpContext,legacyPlan||segmentPlan,legacyReplay||segmentReplay) is {} featureError)return featureError;
            var accepted=new HashSet<string>(StringComparer.Ordinal);
            var blockedRecords=new HashSet<string>(StringComparer.Ordinal);
            var pending=new List<StudyTransfer.Issue>();var conflicts=new List<StudyTransfer.Issue>();
            int added=0,skipped=0;
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,account.Id);
            // Protect target-side originals even when the old source omitted the new metadata.
            var incomingRecords=items.EnumerateArray().Select(i=>Api.Text(i,"entity")=="record"
                ?Api.Text(i,"gid"):Api.Text(i.GetProperty("payload"),"recordGid"));
            if(await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,incomingRecords,includeDeleted:true))
                return PrivateAnswerPages.PrivatePackageRequired();
            // Parent records must precede children even if the source reordered JSON items.
            var ordered=enhanced?items.EnumerateArray().OrderBy(i=>Api.Text(i,"entity")=="record"?0:1).ToArray():items.EnumerateArray().ToArray();
            // Existing parent/tombstone facts are read in bounded batches, not one lookup per imported record.
            // Only identifiers present in this package are read; legacy behavior remains unchanged.
            var sourceParents=ordered.Where(i=>Api.Text(i,"entity")=="record").Select(i=>Api.Text(i,"gid")).ToHashSet(StringComparer.Ordinal);
            var targetParents=new Dictionary<string,RecordRow>(StringComparer.Ordinal);
            var targetTombs=new HashSet<string>(StringComparer.Ordinal);
            if(enhanced)
                foreach(var chunk in sourceParents.Chunk(500))
                {
                    foreach(var row in await db.Records.IgnoreQueryFilters().AsNoTracking().Where(r=>chunk.Contains(r.Gid)).ToListAsync())
                        targetParents[row.Gid]=row;
                    foreach(var gid in await db.RecordTombstones.AsNoTracking().Where(t=>chunk.Contains(t.RecordGid)).Select(t=>t.RecordGid).ToListAsync())
                        targetTombs.Add(gid);
                }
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
                    // Re-read only a repeated identifier inserted earlier in this same transaction.
                    var target=accepted.Contains(gid)?await db.Records.IgnoreQueryFilters().AsNoTracking().SingleOrDefaultAsync(r=>r.Gid==gid):
                        targetParents.GetValueOrDefault(gid);
                    var tomb=targetTombs.Contains(gid);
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
                if(enhanced&&entity is "record_answer" or "record_item" or "draft_answer" or "review_event")
                {
                    var parent=Api.Text(p,"recordGid");
                    if(!(entity=="review_event"&&parent==SessionContract.ManualRecordGid)&&!sourceParents.Contains(parent))
                    {pending.Add(new(entity,gid,1,"PARENT_RECORD_MISSING"));continue;}
                }
                var exists=entity switch
                {
                    "record"=>enhanced?false:await db.Records.AnyAsync(r=>r.Gid==gid)||await db.RecordTombstones.AnyAsync(r=>r.RecordGid==gid),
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
            if(await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,new[]{gid},includeDeleted:true))
                return PrivateAnswerPages.PrivatePackageRequired();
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
