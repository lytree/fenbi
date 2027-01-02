using System.Data;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Endpoints.Content;

/// <summary>Dedicated S2 answer text receipts and idempotent submission. QA/editor-only until client acceptance.</summary>
public static class EssayAttemptSubmissionEndpoints
{
    private const string Root="/v1/editor/essay-attempts/{recordGid}";
    public static IEndpointRouteBuilder MapEssayAttemptSubmissionEndpoints(this IEndpointRouteBuilder app,string routePattern=Root)
    {
        app.MapGet(routePattern+"/drafts",async(HttpContext context,QBankDbContext db,string recordGid,IConfiguration configuration)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!EssayAttemptSubmission.Enabled(configuration))return Disabled();
            context.Response.Headers.CacheControl="no-store";
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var row=await Attempt(db,owner.Id,recordGid);if(row is null)return Missing();
                var now=EssayAttemptClockEndpoints.Now(context);
                if(EssayAttemptSubmission.IsDue(row,now))await EssayAttemptSubmission.FinalizeAsync(db,row,now,false);
                var drafts=await db.EssayAnswerDrafts.AsNoTracking().Where(a=>a.AccountId==owner.Id&&a.RecordGid==recordGid)
                    .OrderBy(a=>a.QuestionGid).ToListAsync();
                var summary=await EssayAttemptSubmission.SummaryAsync(db,row);
                var questions=await QuestionViews(db,row);
                await tx.CommitAsync();
                return Results.Json(new{attempt=EssayAttemptClockEndpoints.Describe(row,now,true,summary,EssayLearningEndpoints.IsClient(context)),drafts=drafts.Select(a=>new{a.QuestionGid,a.Text,a.Revision,a.ReceivedAt,sections=EssayNoticeSections.ParseStored(a.SectionsJson,a.Text)}),questions},JsonSerializerOptions.Web);
            }
            catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
            catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Conflict();}
        });
        app.MapPut(routePattern+"/drafts/{questionGid}",async(HttpContext context,QBankDbContext db,string recordGid,string questionGid,IConfiguration configuration)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!EssayAttemptSubmission.Enabled(configuration))return Disabled();
            context.Response.Headers.CacheControl="no-store";
            var body=await Api.ReadJson(context.Request,2*1024*1024);
            if(body is not {ValueKind:JsonValueKind.Object} root || !Number(root,"baseAttemptRev",out var attemptRev)
                || !Number(root,"baseRev",out var baseRev)||baseRev>=int.MaxValue
                || !root.TryGetProperty("text",out var content)||content.ValueKind!=JsonValueKind.String)
                return Api.Error(400,"BAD_ESSAY_DRAFT","答卷版本或文字格式无效");
            var text=content.GetString()!;
            if(text.Length>120000 || Encoding.UTF8.GetByteCount(text)>256*1024)
                return Api.Error(413,"ESSAY_DRAFT_LIMIT","文字超过答卷收件上限");
            EssayNoticeSections? sections=null;
            if(root.TryGetProperty("sections",out var structured)&&(sections=EssayNoticeSections.Parse(structured,text)) is null)return Api.Error(400,"BAD_ESSAY_NOTICE","Notice fields must exactly compose the answer");
            var sectionsJson=sections is null?null:JsonSerializer.Serialize(sections,JsonSerializerOptions.Web);
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var row=await Attempt(db,owner.Id,recordGid);if(row is null)return Missing();
                if(!await db.RecordItems.AnyAsync(i=>i.RecordGid==recordGid&&i.QuestionGid==questionGid))return Missing();
                if(sections is not null&&(await QuestionViews(db,row)).SingleOrDefault(q=>q.QuestionGid==questionGid)?.AnswerFormat!=EssayNoticeSections.Format)return Api.Error(400,"BAD_ESSAY_NOTICE","Notice format is not enabled for this question");
                var draft=await db.EssayAnswerDrafts.SingleOrDefaultAsync(a=>a.AccountId==owner.Id&&a.RecordGid==recordGid&&a.QuestionGid==questionGid);
                var now=EssayAttemptClockEndpoints.Now(context);
                if(EssayAttemptSubmission.IsDue(row,now))await EssayAttemptSubmission.FinalizeAsync(db,row,now,false);
                // Exact lost-receipt retry remains a read even if deadline submitted since the original receipt.
                if(draft is not null&&draft.Revision==baseRev+1&&draft.Text==text&&(sections is null||EssayNoticeSections.ParseStored(draft.SectionsJson,text)==sections))
                {await tx.CommitAsync();return Receipt(draft);}
                if(row.State!=EssayAttemptClock.Active||now<row.StartedAt||!C.CanReceive(row.Mode,false,now,row.DeadlineAt))
                {await tx.CommitAsync();return Api.Error(409,"ESSAY_ATTEMPT_LOCKED","交卷或截止后禁止提交新文字");}
                if(row.Revision!=attemptRev || (draft?.Revision??0)!=baseRev)
                    return Api.Error(409,"ESSAY_DRAFT_CONFLICT","答卷已更新，请保留本地草稿并重新查询",new{attemptRev=row.Revision,draftRev=draft?.Revision??0});
                if(draft is null){draft=new(){AccountId=owner.Id,RecordGid=recordGid,QuestionGid=questionGid};db.EssayAnswerDrafts.Add(draft);}
                if(sections is not null||draft.Text!=text)draft.SectionsJson=sectionsJson;
                draft.Text=text;draft.Revision=checked(baseRev+1);draft.ReceivedAt=now;
                await db.SaveChangesAsync();await tx.CommitAsync();return Receipt(draft);
            }
            catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
            catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Conflict();}
        });
        app.MapPost(routePattern+"/submit",async(HttpContext context,QBankDbContext db,string recordGid,IConfiguration configuration)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(!EssayAttemptSubmission.Enabled(configuration))return Disabled();
            context.Response.Headers.CacheControl="no-store";
            var body=await Api.ReadJson(context.Request,4096);
            if(body is not {ValueKind:JsonValueKind.Object} root||!Number(root,"baseAttemptRev",out var baseRev))
                return Api.Error(400,"BAD_ESSAY_SUBMIT","缺少答卷修订号");
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var row=await Attempt(db,owner.Id,recordGid);if(row is null)return Missing();
                var now=EssayAttemptClockEndpoints.Now(context);
                if(row.State!=EssayAttemptSubmission.Submitted)
                {
                    if(!EssayAttemptSubmission.IsDue(row,now)&&row.Revision!=baseRev)return Conflict();
                    await EssayAttemptSubmission.FinalizeAsync(db,row,now,true);
                }
                var summary=await EssayAttemptSubmission.SummaryAsync(db,row);
                await tx.CommitAsync();
                return Results.Json(EssayAttemptClockEndpoints.Describe(row,now,true,summary,EssayLearningEndpoints.IsClient(context)),JsonSerializerOptions.Web);
            }
            catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
            catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Conflict();}
        });
        return app;
    }
    private sealed record PublicParagraph(string Id,string Text);
    private sealed record PublicMaterial(string Gid,int Revision,string Title,PublicParagraph[] Paragraphs);
    private sealed record QuestionView(string QuestionGid,int Position,string Stem,string Material,string Kind,int MinWords,int MaxWords,int FullCentipoints,string? FormatHint,PublicMaterial[]? Materials,string? AnswerFormat);

    // Projection only: source is the immutable config version, never the current editor draft/paper.
    // Old or inconsistent snapshots keep their exact original flat material; no inferred segmentation.
    private static PublicMaterial[]? PublicMaterials(C.Paper spec,C.Question question,string frozenMaterial)
    {
        if(question.MaterialGids is not {Length:>0 and <=100}||question.MaterialGids.Distinct(StringComparer.Ordinal).Count()!=question.MaterialGids.Length||spec.Materials is null)return null;
        var selected=new List<PublicMaterial>();
        foreach(var id in question.MaterialGids)
        {
            var matches=spec.Materials.Where(m=>m is not null&&m.Gid==id).Take(2).ToArray();
            if(matches.Length!=1)return null;var m=matches[0];
            if(m.Revision<=0||string.IsNullOrWhiteSpace(m.Title)||m.Paragraphs is not {Length:>0}||m.ParagraphIds is null||m.Paragraphs.Any(p=>p is null||string.IsNullOrWhiteSpace(p.Id)||p.Text is null)||
                !m.ParagraphIds.SequenceEqual(m.Paragraphs.Select(p=>p.Id),StringComparer.Ordinal)||m.ParagraphIds.Distinct(StringComparer.Ordinal).Count()!=m.ParagraphIds.Length)return null;
            selected.Add(new(m.Gid,m.Revision,m.Title,m.Paragraphs.Select(p=>new PublicParagraph(p.Id,p.Text)).ToArray()));
        }
        var exact=string.Join("\n\n",selected.Select(m=>m.Title+"\n"+string.Join("\n",m.Paragraphs.Select(p=>p.Text))));
        return string.Equals(exact,frozenMaterial,StringComparison.Ordinal)&&Encoding.UTF8.GetBytes(exact).AsSpan().SequenceEqual(Encoding.UTF8.GetBytes(frozenMaterial))?selected.ToArray():null;
    }
    private static async Task<List<QuestionView>> QuestionViews(QBankDbContext db,EssayAttemptRow row)
    {
        var version=await db.EssayConfigurationVersions.AsNoTracking().SingleOrDefaultAsync(v=>
            v.AccountId==row.AccountId&&v.PaperGid==row.PaperGid&&v.Revision==row.ConfigRevision);
        if(version is null||version.SnapshotHash!=row.ConfigHash||ContentVersioning.Sha256(version.SnapshotJson)!=row.ConfigHash)
            throw new PrivatePageException(409,"ESSAY_SNAPSHOT_INVALID","未找到匹配的申论配置快照");
        using var doc=JsonDocument.Parse(version.SnapshotJson);
        var spec=doc.RootElement.GetProperty("configuration").Deserialize<C.Paper>(JsonSerializerOptions.Web)
            ??throw new PrivatePageException(409,"ESSAY_SNAPSHOT_INVALID","冻结申论配置无效");
        var configured=spec.Questions.ToDictionary(q=>q.Gid,StringComparer.Ordinal);
        var snapshots=await db.RecordQuestionSnapshots.AsNoTracking().Where(q=>q.RecordGid==row.RecordGid).OrderBy(q=>q.Position).ToListAsync();
        var result=new List<QuestionView>();
        foreach(var q in snapshots)
        {
            if(!configured.TryGetValue(q.QuestionGid,out var c))throw new PrivatePageException(409,"ESSAY_SNAPSHOT_INVALID","冻结题目配置不存在");
            using var content=JsonDocument.Parse(q.ContentJson);
            // Explicit public fields only; private rubric/reference answers are never returned by study draft APIs.
            var frozenMaterial=Api.Text(content.RootElement,"material");
            result.Add(new(q.QuestionGid,q.Position,Api.Text(content.RootElement,"stem"),frozenMaterial,
                c.Kind,c.MinWords,c.MaxWords,c.FullCentipoints,c.FormatHint,PublicMaterials(spec,c,frozenMaterial),c.Kind=="application"&&c.AnswerFormat==EssayNoticeSections.Format?c.AnswerFormat:null));
        }
        return result;
    }
    private static Task<EssayAttemptRow?> Attempt(QBankDbContext db,string owner,string record)=>
        db.EssayAttempts.SingleOrDefaultAsync(a=>a.AccountId==owner&&a.RecordGid==record);
    private static bool Number(JsonElement node,string name,out int number)
    {
        number=0;return node.TryGetProperty(name,out var v)&&v.ValueKind==JsonValueKind.Number&&v.TryGetInt32(out number)&&number>=0;
    }
    private static IResult Receipt(EssayAnswerDraftRow d)=>Results.Json(new{draftRev=d.Revision,d.ReceivedAt},JsonSerializerOptions.Web);
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","找不到申论尝试或题目");
    private static IResult Disabled()=>Api.Error(503,"ESSAY_SUBMISSION_DISABLED","专用申论交卷尚未开放");
    private static IResult Conflict()=>Api.Error(409,"ESSAY_ATTEMPT_CONFLICT","答卷已变化，请重新查询");
}