using System.Data;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Content;

/// <summary>Independent, explicit math answer receipt route. No client-provided clock, score, or original-page bytes in JSON.</summary>
public static class MathTimedReceiptEndpoints
{
    private const string Root="/v1/client/math-attempts";
    public static IEndpointRouteBuilder MapMathTimedReceiptEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/client/math-receipt-capabilities",async(HttpContext ctx,QBankDbContext db,IConfiguration conf)=>
        {
            ctx.Response.Headers.CacheControl="no-store";
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            var enabled=MathTimedReceipt.Enabled(conf);
            var resumeExisting=await db.MathTimedAttempts.AsNoTracking().AnyAsync(a=>a.AccountId==owner.Id);
            return Results.Json(new{schemaVersion=1,scope=MathTimedReceipt.Scope,enabled,resumeExisting,serverAuthority=enabled||resumeExisting,privatePages=enabled||resumeExisting});
        });
        var g=app.MapGroup(Root);
        g.AddEndpointFilter(async(inv,next)=>
        {
            inv.HttpContext.Response.Headers.CacheControl="no-store";
            return await next(inv);
        });
        g.MapGet("/catalog",async(HttpContext ctx,QBankDbContext db)=>
        {
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            var enabled=MathTimedReceipt.Enabled(ctx.RequestServices.GetRequiredService<IConfiguration>());
            var papers=await (from p in db.Papers.AsNoTracking() join s in db.PaperSets.AsNoTracking() on p.SetGid equals s.Gid join l in db.Libraries.AsNoTracking() on s.LibraryGid equals l.Gid
                where enabled&&l.AccountId==owner.Id&&p.Profile=="MATH"&&p.Published&&p.Disabled==0&&p.DeletedAt==0&&p.DurationMin>0&&p.DurationMin<=480
                orderby p.Name select new{p.Gid,p.Name,p.ContentRev,p.DurationMin}).Take(100).ToListAsync();
            var attempts=await (from a in db.MathTimedAttempts.AsNoTracking() join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
                where a.AccountId==owner.Id&&r.AccountId==owner.Id orderby a.SubmittedAt!=0,a.StartedAt descending select new{a.RecordGid,a.PaperGid,r.Name,a.StartedAt,a.DeadlineAt,a.SubmittedAt}).Take(100).ToListAsync();
            return Results.Json(new{papers,attempts,newStartsEnabled=enabled});
        });
        g.MapPost("/",async(HttpContext ctx,QBankDbContext db)=>
        {
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            var body=await Api.ReadJson(ctx.Request,4096);if(body is not{ValueKind:JsonValueKind.Object} n||!Guid.TryParseExact(Api.Text(n,"clientStartId"),"D",out var start)||start==Guid.Empty)return Invalid();
            var id=start.ToString("D");var pg=Api.Text(n,"paperGid");var revision=Api.Int(n,"contentRev",-1);
            if(pg.Length==0||revision<0)return Invalid();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var a=await db.MathTimedAttempts.SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.ClientStartId==id);
                var now=EssayAttemptClockEndpoints.Now(ctx);
                if(a!=null)
                {
                    if(a.PaperGid!=pg||a.PaperRevision!=revision)return Api.Error(409,"MATH_START_CONFLICT","启动标识已用于其他题面");
                    await MathTimedReceipt.FinalizeAsync(db,a,now,false);var retry=await View(db,a,now);await tx.CommitAsync();return Results.Json(retry);
                }
                // This gate stops NEW attempts only. An exact existing start ticket above is replayable.
                if(!MathTimedReceipt.Enabled(ctx.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"MATH_RECEIPT_DISABLED","中心已暂停新的数学限时作答；已开考答卷仍可继续");
                var paper=await ContentStore.LoadPaperAsync(db,owner.Id,pg);
                if(paper is null||paper.Profile!="MATH"||!paper.Published||paper.Disabled!=0||paper.DeletedAt!=0||paper.ContentRev!=revision||paper.DurationMin is <=0 or >480)return Api.Error(409,"MATH_PAPER_STALE","需要当前已发布的数学限时试卷");
                var questions=await db.Questions.AsNoTracking().Where(q=>q.PaperGid==pg&&q.Disabled==0&&q.DeletedAt==0).OrderBy(q=>q.Position).ThenBy(q=>q.Gid).Take(101).ToListAsync();
                if(questions.Count is <1 or >100||questions.Any(q=>!MathTimedReceipt.Supported(q)))return Api.Error(422,"MATH_UNSUPPORTED_QUESTION","本入口只接收支持的主观步骤题及填空题");
                // Recheck exact owner-published revision before freezing selected content; no standard answer returned until submitted.
                var hash=ContentVersioning.PaperHash(paper,questions);var recordGid=Guid.NewGuid().ToString("D");
                a=new(){AccountId=owner.Id,RecordGid=recordGid,ClientStartId=id,PaperGid=pg,PaperRevision=revision,PaperHash=hash,SelectionJson=JsonSerializer.Serialize(questions.Select(q=>q.Gid)),StartedAt=now,DeadlineAt=checked(now+paper.DurationMin*60_000L)};
                db.MathTimedAttempts.Add(a);
                db.Records.Add(new(){Gid=recordGid,AccountId=owner.Id,PaperGid=pg,PaperName=paper.Name,Name=paper.Name,Mode="exam",SessionMode="exam",Scope=MathTimedReceipt.Scope,SourceType="paper",SourceKey=MathTimedReceipt.Scope,ClientSessionId=recordGid,Status="ongoing",StartedAt=now,LastSavedAt=now,UpdatedAt=now,FullScore=questions.Sum(q=>q.Score),ProfileSnapshot="MATH",PaperKindSnapshot=paper.SourceKind,SettingsJson="{\"timingEnabled\":true}",ContentFingerprint=hash,GradingStatus="pending_review"});
                for(var i=0;i<questions.Count;i++)
                {
                    var q=questions[i];var item=new RecordItemRow{RecordGid=recordGid,QuestionGid=q.Gid,Position=i,SourcePaperGid=pg,SourcePaperNameSnapshot=paper.Name,SourceProfileSnapshot="MATH",SourceSubjectSnapshot=q.Subject,SourcePaperKindSnapshot=paper.SourceKind,ContentFingerprint=LessonScripts.QuestionFingerprint(q),UpdatedAt=now};
                    db.RecordItems.Add(item);await RecordEvidence.FreezeQuestionAsync(db,recordGid,q,i,now);
                }
                await db.SaveChangesAsync();var result=await View(db,a,now);await tx.CommitAsync();return Results.Json(result);
            }
            catch(PrivatePageException e){return Failure(e);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Busy();}
        });
        g.MapGet("/{recordGid}",async(HttpContext ctx,QBankDbContext db,string recordGid)=>
        {
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            try{await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var a=await Find(db,owner.Id,recordGid);if(a is null)return Missing();var now=EssayAttemptClockEndpoints.Now(ctx);await MathTimedReceipt.FinalizeAsync(db,a,now,false);
                var r=await View(db,a,now);await tx.CommitAsync();return Results.Json(r);}
            catch(PrivatePageException e){return Failure(e);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Busy();}
        });
        g.MapPut("/{recordGid}/answers/{questionGid}",async(HttpContext ctx,QBankDbContext db,string recordGid,string questionGid)=>
        {
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            var body=await Api.ReadJson(ctx.Request,512*1024);if(body is not{ValueKind:JsonValueKind.Object} n||!n.TryGetProperty("text",out var t)||t.ValueKind!=JsonValueKind.String)return Invalid();
            var text=t.GetString()!;var rev=Api.Int(n,"baseRev",-1);if(rev is <0 or int.MaxValue||text.Length>120000||Encoding.UTF8.GetByteCount(text)>256*1024)return Invalid();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var a=await Find(db,owner.Id,recordGid);if(a is null||!await db.RecordItems.AnyAsync(i=>i.RecordGid==recordGid&&i.QuestionGid==questionGid))return Missing();
                var d=await db.EssayAnswerDrafts.SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.RecordGid==recordGid&&x.QuestionGid==questionGid);
                var now=EssayAttemptClockEndpoints.Now(ctx);
                await MathTimedReceipt.FinalizeAsync(db,a,now,false);
                // Exact retransmission returns an existing receipt after T; never mutates final answer.
                if(d!=null&&d.Revision==rev+1&&d.Text==text){await tx.CommitAsync();return Receipt(d);}
                if(!MathTimedReceipt.CanReceive(a,now)){await tx.CommitAsync();return Api.Error(409,"MATH_DEADLINE","中心截止，无法接收新增或修改的答案");}
                if((d?.Revision??0)!=rev)return Busy();
                if(d==null){d=new(){AccountId=owner.Id,RecordGid=recordGid,QuestionGid=questionGid};db.EssayAnswerDrafts.Add(d);}
                d.Text=text;d.Revision=checked(rev+1);d.ReceivedAt=now;await db.SaveChangesAsync();await tx.CommitAsync();return Receipt(d);
            }
            catch(PrivatePageException e){return Failure(e);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Busy();}
        });
        g.MapPost("/{recordGid}/submit",async(HttpContext ctx,QBankDbContext db,string recordGid)=>
        {
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            try{await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);await StudySync.LockOwnerAsync(db,owner.Id);
                var a=await Find(db,owner.Id,recordGid);if(a is null)return Missing();var now=EssayAttemptClockEndpoints.Now(ctx);await MathTimedReceipt.FinalizeAsync(db,a,now,true);var view=await View(db,a,now);await tx.CommitAsync();return Results.Json(view);}
            catch(PrivatePageException e){return Failure(e);}catch(Exception e)when(EssayAttemptClockEndpoints.Concurrent(e)){return Busy();}
        });
        return app;
    }
    private static Task<MathTimedAttemptRow?> Find(QBankDbContext db,string owner,string record)=>db.MathTimedAttempts.SingleOrDefaultAsync(a=>a.AccountId==owner&&a.RecordGid==record);
    private static IResult Receipt(EssayAnswerDraftRow d)=>Results.Json(new{revision=d.Revision,d.ReceivedAt});
    private static async Task<object> View(QBankDbContext db,MathTimedAttemptRow a,long now)
    {
        var snapshots=await db.RecordQuestionSnapshots.AsNoTracking().Where(q=>q.RecordGid==a.RecordGid).OrderBy(q=>q.Position).ToListAsync();
        var drafts=await db.EssayAnswerDrafts.AsNoTracking().Where(d=>d.AccountId==a.AccountId&&d.RecordGid==a.RecordGid).ToDictionaryAsync(d=>d.QuestionGid);
        var results=await db.RecordAnswers.AsNoTracking().Where(d=>d.RecordGid==a.RecordGid).ToDictionaryAsync(d=>d.QuestionGid);
        var questions=new List<object>();
        foreach(var q in snapshots)
        {
            using var doc=JsonDocument.Parse(q.ContentJson);var c=doc.RootElement;var type=ServerGradingEngine.NormalizeQuestionType(Api.Text(c,"type"));
            var d=drafts.GetValueOrDefault(q.QuestionGid);var result=results.GetValueOrDefault(q.QuestionGid);
            var pages=type=="subjective"?await PrivateAnswerPages.GetManifestAsync(db,a.AccountId,a.RecordGid,q.QuestionGid):null;
            questions.Add(new{q.QuestionGid,q.Position,stem=Api.Text(c,"stem"),material=Api.Text(c,"material"),type,full=Api.Number(c,"score"),text=d?.Text??"",revision=d?.Revision??0,receivedAt=d?.ReceivedAt??0,pages,
                result=a.SubmittedAt>0&&result!=null?new{result.Earned,result.PendingReview,result.Correct,result.Pending,answer=Api.Text(c,"answer"),analysis=Api.Text(c,"analysis")}:null});
        }
        return new{a.RecordGid,a.PaperGid,a.StartedAt,a.DeadlineAt,a.SubmittedAt,a.Revision,serverNow=now,canReceive=MathTimedReceipt.CanReceive(a,now),questions};
    }
    private static IResult Invalid()=>Api.Error(400,"MATH_INVALID","数学尝试或答案参数无效");
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","找不到本人的数学尝试或题目");
    private static IResult Busy()=>Api.Error(409,"MATH_RECEIPT_CONFLICT","答案版本已变动，请核对收件");
    private static IResult Failure(PrivatePageException e)=>Api.Error(e.Status,e.Code,e.Message);
}
