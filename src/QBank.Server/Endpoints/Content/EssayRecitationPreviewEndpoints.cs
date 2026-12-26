using System.Data;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Endpoints.Content;

/// <summary>Private post-submission excerpts and explicit practice queue. No auto extraction or shared recitation mutation.</summary>
public static class EssayRecitationPreviewEndpoints
{
    private const string Root="/v1/editor/essay-attempts/{recordGid}/recitation/{questionGid}";
    private const int DayMs=86400000;
    private static bool Enabled(IConfiguration c)=>EssayAttemptSubmission.Enabled(c)&&c.GetValue<bool>("Training:EnableEssayRecitationPreview");
    private static IResult Disabled()=>Api.Error(503,"ESSAY_RECITATION_DISABLED","申论摘录复习尚未开放");
    private static IResult Invalid()=>Api.Error(400,"ESSAY_RECITATION_INVALID","摘录或来源无效");
    private static IResult Conflict()=>Api.Error(409,"ESSAY_RECITATION_CONFLICT","来源或摘录版本已变化，请重新核对");
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","找不到申论摘录");
    private sealed record Scope(EssayAttemptRow Attempt,C.Paper Paper);
    private sealed record Source(string Ref,int Revision,string Hash,string Text);
    private static async Task<Scope> Resolve(QBankDbContext db,string owner,string record,string question)
    {
        var a=await db.EssayAttempts.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner&&x.RecordGid==record)
            ??throw new PrivatePageException(404,"NOT_FOUND","找不到申论尝试");
        if(a.State!=EssayAttemptSubmission.Submitted)throw new PrivatePageException(409,"ESSAY_RECITATION_LOCKED","交卷前禁止摘录复习");
        if(!await db.Records.AnyAsync(r=>r.AccountId==owner&&r.Gid==record&&r.Status==SessionContract.RecordStatusDone)
            ||!await db.RecordItems.AnyAsync(r=>r.RecordGid==record&&r.QuestionGid==question))
            throw new PrivatePageException(404,"NOT_FOUND","找不到已交卷题目");
        var v=await db.EssayConfigurationVersions.AsNoTracking().SingleOrDefaultAsync(v=>v.AccountId==owner&&v.PaperGid==a.PaperGid&&v.Revision==a.ConfigRevision);
        if(v is null||v.SnapshotHash!=a.ConfigHash||ContentVersioning.Sha256(v.SnapshotJson)!=a.ConfigHash)
            throw new PrivatePageException(409,"ESSAY_SNAPSHOT_INVALID","冻结版本校验失败");
        using var json=JsonDocument.Parse(v.SnapshotJson);
        var paper=json.RootElement.GetProperty("configuration").Deserialize<C.Paper>(JsonSerializerOptions.Web);
        if(paper is null||C.Validate(paper).Count>0||!paper.Questions.Any(q=>q.Gid==question))
            throw new PrivatePageException(409,"ESSAY_SNAPSHOT_INVALID","冻结配置无效");
        return new(a,paper);
    }
    private static async Task<Source?> ResolveSource(QBankDbContext db,Scope scope,string record,string question,JsonElement body)
    {
        var kind=Api.Text(body,"sourceKind");var rev=Api.Int(body,"sourceRevision");
        if(kind=="material")
        {
            var m=scope.Paper.Materials.SingleOrDefault(x=>x.Gid==Api.Text(body,"materialGid"));
            var p=m?.Paragraphs?.SingleOrDefault(x=>x.Id==Api.Text(body,"paragraphId"));
            return m is null||p is null||rev!=m.Revision?null:new(JsonSerializer.Serialize(new{materialGid=m.Gid,paragraphId=p.Id},JsonSerializerOptions.Web),rev,
                ContentVersioning.Sha256(p.Text),p.Text);
        }
        if(kind is not ("confirmed_comment" or "grading_report"))return null;
        var a=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==record&&x.QuestionGid==question);
        if(a is null||a.Rev!=rev||a.ReviewStatus!="confirmed"||a.GradingSource!="human"||a.SelfEarned is null)return null;
        if(kind=="confirmed_comment")return new("comment",rev,ContentVersioning.Sha256(a.Comment),a.Comment);
        if(!AiHolisticReport.IsCurrentSuggestion(a.AiSuggestionJson,a.UserAnswer,a.Full))return null;
        var field=Api.Text(body,"field");
        if(field is not ("reason" or "overallEvaluation" or "sampleAnswer" or "scoringBasis" or "deductionReasons" or "improvementSuggestions"))return null;
        using var report=JsonDocument.Parse(a.AiSuggestionJson!);
        if(!report.RootElement.TryGetProperty(field,out var v))return null;
        string? text=null;var index=-1;
        if(v.ValueKind==JsonValueKind.String)text=v.GetString();
        else if(v.ValueKind==JsonValueKind.Array&&body.TryGetProperty("index",out var i)&&i.ValueKind==JsonValueKind.Number&&i.TryGetInt32(out index)
                &&index>=0&&index<v.GetArrayLength()&&v[index].ValueKind==JsonValueKind.String)text=v[index].GetString();
        if(string.IsNullOrWhiteSpace(text))return null;
        return new(JsonSerializer.Serialize(new{field,index},JsonSerializerOptions.Web),rev,ContentVersioning.Sha256(text),text);
    }
    private static object Dto(EssayRecitationCardRow c)=>new{c.Gid,c.RecordGid,c.QuestionGid,c.ConfigRevision,c.SourceKind,
        c.SourceRef,c.SourceRevision,c.SourceHash,c.Kind,c.Excerpt,c.Note,c.Queued,c.NextReviewAt,c.ReviewCount,c.Revision,c.CreatedAt,c.UpdatedAt};
    public static IEndpointRouteBuilder MapEssayRecitationPreviewEndpoints(this IEndpointRouteBuilder app,string routePattern=Root)
    {
        app.MapGet(routePattern,async(HttpContext context,QBankDbContext db,string recordGid,string questionGid,IConfiguration config)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!Enabled(config))return Disabled();context.Response.Headers.CacheControl="no-store";
            try{var scope=await Resolve(db,owner.Id,recordGid,questionGid);
                var cards=await db.EssayRecitationCards.AsNoTracking().Where(x=>x.AccountId==owner.Id&&x.RecordGid==recordGid&&x.QuestionGid==questionGid)
                    .OrderBy(x=>x.NextReviewAt).ThenBy(x=>x.Gid).Take(200).ToListAsync();
                if(cards.Any(c=>c.ConfigRevision!=scope.Attempt.ConfigRevision||c.ConfigHash!=scope.Attempt.ConfigHash))return Conflict();
                var sources=new List<object>();
                foreach(var m in scope.Paper.Materials)
                    foreach(var p in m.Paragraphs??[])
                        sources.Add(new{sourceKind="material",sourceRevision=m.Revision,materialGid=m.Gid,paragraphId=p.Id,title=m.Title,text=p.Text});
                var answer=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==questionGid);
                if(answer is {ReviewStatus:"confirmed",GradingSource:"human",SelfEarned:not null})
                {
                    if(!string.IsNullOrWhiteSpace(answer.Comment))sources.Add(new{sourceKind="confirmed_comment",sourceRevision=answer.Rev,title="人工确认评语",text=answer.Comment});
                    if(AiHolisticReport.IsCurrentSuggestion(answer.AiSuggestionJson,answer.UserAnswer,answer.Full))
                    {
                        using var report=JsonDocument.Parse(answer.AiSuggestionJson!);
                        foreach(var field in new[]{"reason","overallEvaluation","sampleAnswer","scoringBasis","deductionReasons","improvementSuggestions"})
                            if(report.RootElement.TryGetProperty(field,out var value))
                            {
                                if(value.ValueKind==JsonValueKind.String&&!string.IsNullOrWhiteSpace(value.GetString()))
                                    sources.Add(new{sourceKind="grading_report",sourceRevision=answer.Rev,field,index=-1,title="AI建议（成绩经人工确认）",text=value.GetString()});
                                if(value.ValueKind==JsonValueKind.Array)
                                    for(var index=0;index<value.GetArrayLength();index++)
                                        if(value[index].ValueKind==JsonValueKind.String&&!string.IsNullOrWhiteSpace(value[index].GetString()))
                                            sources.Add(new{sourceKind="grading_report",sourceRevision=answer.Rev,field,index,title="AI建议（成绩经人工确认）",text=value[index].GetString()});
                            }
                    }
                }
                return Results.Json(new{cards=cards.Select(Dto),sources,configRevision=scope.Attempt.ConfigRevision,serverNow=EssayAttemptClockEndpoints.Now(context),learningEnabled=EssayLearningEndpoints.IsClient(context)},JsonSerializerOptions.Web);
            }catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
        });
        app.MapPost(routePattern,async(HttpContext context,QBankDbContext db,string recordGid,string questionGid,IConfiguration config)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!Enabled(config))return Disabled();context.Response.Headers.CacheControl="no-store";
            var body=await Api.ReadJson(context.Request,64*1024);
            if(body is not {ValueKind:JsonValueKind.Object} input||Api.Int(input,"schemaVersion")!=1)return Invalid();
            var kind=Api.Text(input,"kind");var excerpt=Api.Text(input,"excerpt");var note=Api.Text(input,"note");
            var sourceKind=Api.Text(input,"sourceKind");
            if(kind is not ("argument" or "phrase")||string.IsNullOrWhiteSpace(excerpt)||excerpt.Length>2000||note.Length>4000)return Invalid();
            try{
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var scope=await Resolve(db,owner.Id,recordGid,questionGid);
                if(Api.Int(input,"configRevision")!=scope.Attempt.ConfigRevision)return Conflict();
                var source=await ResolveSource(db,scope,recordGid,questionGid,input);
                if(source is null)return Conflict();
                if(!source.Text.Contains(excerpt,StringComparison.Ordinal))return Invalid();
                var gid=ContentVersioning.Sha256(JsonSerializer.Serialize(new{recordGid,questionGid,scope.Attempt.ConfigHash,sourceKind,source.Ref,source.Revision,source.Hash,kind,excerpt}));
                var card=await db.EssayRecitationCards.SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.Gid==gid);
                if(card is not null){if(card.Note!=note)return Conflict();await tx.CommitAsync();return Results.Json(Dto(card),JsonSerializerOptions.Web);}
                if(await db.EssayRecitationCards.CountAsync(x=>x.AccountId==owner.Id&&x.RecordGid==recordGid&&x.QuestionGid==questionGid)>=200)
                    return Api.Error(409,"ESSAY_RECITATION_LIMIT","本题最多保存200张摘录");
                var now=EssayAttemptClockEndpoints.Now(context);
                card=new(){AccountId=owner.Id,Gid=gid,RecordGid=recordGid,QuestionGid=questionGid,ConfigRevision=scope.Attempt.ConfigRevision,ConfigHash=scope.Attempt.ConfigHash,
                    SourceKind=sourceKind,SourceRef=source.Ref,SourceRevision=source.Revision,SourceHash=source.Hash,Kind=kind,Excerpt=excerpt,Note=note,
                    Revision=1,CreatedAt=now,UpdatedAt=now};
                db.EssayRecitationCards.Add(card);await db.SaveChangesAsync();await tx.CommitAsync();return Results.Json(Dto(card),JsonSerializerOptions.Web);
            }catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Conflict();}
        });
        app.MapPost(routePattern+"/{gid}/action",async(HttpContext context,QBankDbContext db,string recordGid,string questionGid,string gid,IConfiguration config)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!Enabled(config))return Disabled();context.Response.Headers.CacheControl="no-store";
            var body=await Api.ReadJson(context.Request,16384);
            if(body is not {ValueKind:JsonValueKind.Object} input||Api.Int(input,"schemaVersion")!=1)return Invalid();
            var baseRev=Api.Int(input,"baseRev");var action=Api.Text(input,"action");var note=Api.Text(input,"note");
            if(baseRev<=0||baseRev>=int.MaxValue||action is not ("note" or "queue" or "known" or "again")||note.Length>4000)return Invalid();
            try{
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var scope=await Resolve(db,owner.Id,recordGid,questionGid);
                var c=await db.EssayRecitationCards.SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.Gid==gid&&x.RecordGid==recordGid&&x.QuestionGid==questionGid);
                if(c is null)return Missing();
                if(c.ConfigHash!=scope.Attempt.ConfigHash||c.ConfigRevision!=scope.Attempt.ConfigRevision)return Conflict();
                var fingerprint=ContentVersioning.Sha256(JsonSerializer.Serialize(new{baseRev,action,note}));
                if(c.Revision==baseRev+1&&c.LastAction==fingerprint){await tx.CommitAsync();return Results.Json(Dto(c),JsonSerializerOptions.Web);}
                if(c.Revision!=baseRev)return Conflict();
                var now=EssayAttemptClockEndpoints.Now(context);
                switch(action){
                    case "note": c.Note=note;break;
                    case "queue": if(c.Queued)return Conflict();c.Queued=true;c.NextReviewAt=now;break;
                    case "known":case "again":
                        if(!c.Queued||c.NextReviewAt>now||c.ReviewCount==int.MaxValue)return Conflict();
                        c.ReviewCount++;c.NextReviewAt=action=="known"?checked(now+DayMs):now;break;
                }
                c.LastAction=fingerprint;c.Revision++;c.UpdatedAt=now;await db.SaveChangesAsync();await tx.CommitAsync();return Results.Json(Dto(c),JsonSerializerOptions.Web);
            }catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Conflict();}
        });
        return app;
    }
}