using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;
using System.Text.Json;
namespace QBank.Server.Endpoints.Support;

/// <summary>持久队列：请求仅入队；服务关闭时执行中的任务不会静默重发。重试需用户触发。</summary>
public sealed class AiGradingWorker(IServiceScopeFactory scopes, IHttpClientFactory clients, IConfiguration config) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using (var initial = scopes.CreateScope())
        {
            var db = initial.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.AiGradingJobItems.Where(x => x.State == "running").ExecuteUpdateAsync(x =>
                x.SetProperty(y => y.State, "interrupted").SetProperty(y => y.ErrorCode,"SERVER_RESTART")
                    .SetProperty(y => y.UpdatedAt,Api.Now()), stoppingToken);
        }
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var next = await db.AiGradingJobItems.AsNoTracking().Where(x=>x.State=="queued")
                    .OrderBy(x=>x.CreatedAt).ThenBy(x=>x.Id).FirstOrDefaultAsync(stoppingToken);
                if (next is null) { await Task.Delay(1500,stoppingToken); continue; }
                var claimed = await db.AiGradingJobItems.Where(x=>x.Id==next.Id && x.State=="queued")
                    .ExecuteUpdateAsync(x=>x.SetProperty(y=>y.State,"running").SetProperty(y=>y.Attempts,y=>y.Attempts+1)
                    .SetProperty(y=>y.UpdatedAt,Api.Now()),stoppingToken);
                if (claimed!=1) continue;
                string? error;
                try
                {
                    var grader = AiGatewaySettings.CreateGrader(clients.CreateClient("grading-ai"), config);
                    var (_, fail) = await GradingService.SuggestAiAsync(db,next.AccountId,next.RecordGid,next.QuestionGid,
                        next.BaseRev,grader,next.AccountId,Api.Now(),stoppingToken,next.IncludeMaterial!=0);
                    error=fail;
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
                catch { error="AI_JOB_FAILED"; }
                db.ChangeTracker.Clear();
                await db.AiGradingJobItems.Where(x=>x.Id==next.Id && x.State=="running").ExecuteUpdateAsync(x=>
                    x.SetProperty(y=>y.State,error==null?"success":"failed").SetProperty(y=>y.ErrorCode,error==null?"":SafeError(error))
                    .SetProperty(y=>y.UpdatedAt,Api.Now()),stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch { await Task.Delay(3000,stoppingToken); }
        }
    }
    private static string SafeError(string error) => error.All(c=>char.IsAsciiLetterOrDigit(c)||c=='_') ? error : "AI_JOB_FAILED";
}

public static class AiGradingJobs
{
    public static IEndpointRouteBuilder MapAiGradingJobs(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v2/grading/jobs", async (HttpRequest request,QBankDbContext db) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            if(!AiGradingSettings.IsConfigured(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"AI_NOT_CONFIGURED","尚未配置 AI");
            var body=await Api.ReadJson(request,128*1024);
            if(body is null || !body.Value.TryGetProperty("items",out var rows) || rows.ValueKind!=JsonValueKind.Array
                || rows.GetArrayLength() is <1 or >200)return Api.Error(400,"BAD_REQUEST","批量任务支持 1–200 道题");
            var include=body.Value.TryGetProperty("includeMaterial",out var i)&&i.ValueKind==JsonValueKind.True;
            var requested=new HashSet<(string,string)>();
            var job=Guid.NewGuid().ToString("N");
            var now=Api.Now();
            var created=new List<AiGradingJobItem>();
            foreach(var row in rows.EnumerateArray())
            {
                if(row.ValueKind!=JsonValueKind.Object)return Api.Error(400,"BAD_REQUEST","题目格式错误");
                var record=Api.Text(row,"recordGid");var question=Api.Text(row,"questionGid");var rev=Api.Int(row,"baseRev");
                if(!requested.Add((record,question)))continue;
                var answer=await (from a in db.RecordAnswers.AsNoTracking()
                    join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
                    where r.AccountId==account.Id && r.Status=="done" && a.RecordGid==record && a.QuestionGid==question
                        && a.PendingReview!=0 && a.Rev==rev select a).FirstOrDefaultAsync();
                if(answer is null || string.IsNullOrWhiteSpace(answer.UserAnswer) || AiRubricEvidence.IsCurrentSuggestion(answer.AiSuggestionJson, answer.UserAnswer, answer.Full))continue;
                if(await db.AiGradingJobItems.AnyAsync(x=>x.AccountId==account.Id && x.RecordGid==record && x.QuestionGid==question &&
                    (x.State=="queued"||x.State=="running")))continue;
                created.Add(new(){Id=Guid.NewGuid().ToString("N"),JobId=job,AccountId=account.Id,RecordGid=record,
                    QuestionGid=question,BaseRev=rev,IncludeMaterial=include?1:0,State="queued",CreatedAt=now,UpdatedAt=now});
            }
            if(created.Count==0)return Api.Error(409,"NO_ELIGIBLE_ITEMS","没有符合条件的待评题");
            db.AiGradingJobItems.AddRange(created);
            try { await db.SaveChangesAsync(); } catch(DbUpdateException) { return Api.Error(409,"AI_JOB_CONFLICT","题目已被其他批改任务领取，请刷新后重试"); }
            return Results.Json(new {jobId=job,total=created.Count,skipped=rows.GetArrayLength()-created.Count},statusCode:202);
        });
        app.MapGet("/v2/grading/jobs",async(HttpRequest request,QBankDbContext db)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            var ids=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id).GroupBy(x=>x.JobId)
                .Select(g=>new {jobId=g.Key,created=g.Max(x=>x.CreatedAt),active=g.Any(x=>x.State=="queued"||x.State=="running")}).OrderByDescending(x=>x.active).ThenByDescending(x=>x.created).Take(30).ToListAsync();
            var keys=ids.Select(x=>x.jobId).ToList();
            var rows=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&keys.Contains(x.JobId)).ToListAsync();
            return Results.Json(ids.Select(x=>new {x.jobId,x.created,items=rows.Where(r=>r.JobId==x.jobId).Select(Dto)}));
        });
        app.MapGet("/v2/grading/jobs/{jobId}",async(HttpRequest request,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            var rows=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.JobId==jobId).ToListAsync();
            return rows.Count==0?Api.Error(404,"NOT_FOUND","找不到任务"):Results.Json(new {jobId,items=rows.Select(Dto)});
        });
        app.MapPost("/v2/grading/jobs/{jobId}/cancel",async(HttpRequest request,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            var rows=db.AiGradingJobItems.Where(x=>x.AccountId==account.Id&&x.JobId==jobId);
            if(!await rows.AnyAsync())return Api.Error(404,"NOT_FOUND","找不到任务");
            var cancelled=await rows.Where(x=>x.State=="queued").ExecuteUpdateAsync(x=>x.SetProperty(y=>y.State,"cancelled").SetProperty(y=>y.UpdatedAt,Api.Now()));
            return Results.Json(new{cancelled});
        });
        app.MapPost("/v2/grading/jobs/{jobId}/retry",async(HttpRequest request,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!AiGradingSettings.IsConfigured(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"AI_NOT_CONFIGURED","尚未配置 AI");
            var rows=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.JobId==jobId &&
                (x.State=="failed"||x.State=="interrupted"||x.State=="cancelled")).ToListAsync();
            var retry=0;var skipped=0;
            foreach(var row in rows)
            {
                var a=await db.RecordAnswers.AsNoTracking().FirstOrDefaultAsync(x=>x.RecordGid==row.RecordGid&&x.QuestionGid==row.QuestionGid);
                var owned=await db.Records.AnyAsync(x=>x.Gid==row.RecordGid&&x.AccountId==account.Id&&x.Status=="done");
                if(!owned||a is null||a.PendingReview==0||a.Rev!=row.BaseRev||AiRubricEvidence.IsCurrentSuggestion(a.AiSuggestionJson, a.UserAnswer, a.Full))
                { skipped++;continue; }
                if (await db.AiGradingJobItems.AnyAsync(x=>x.AccountId==account.Id && x.RecordGid==row.RecordGid && x.QuestionGid==row.QuestionGid &&
                    (x.State=="queued"||x.State=="running"))) { skipped++; continue; }
                try
                {
                    var changed = await db.AiGradingJobItems.Where(x=>x.Id==row.Id&&x.State==row.State).ExecuteUpdateAsync(x=>
                        x.SetProperty(y=>y.State,"queued").SetProperty(y=>y.ErrorCode,"").SetProperty(y=>y.UpdatedAt,Api.Now()));
                    retry += changed;
                    if (changed == 0) skipped++;
                }
                catch (Exception ex) when (ex is DbUpdateException ||
                    ex is Microsoft.Data.Sqlite.SqliteException { SqliteErrorCode: 19 } ||
                    ex is Npgsql.PostgresException { SqlState: "23505" })
                { skipped++; }
            }
            return Results.Json(new {retry,skipped});
        });
        return app;
    }
    private static object Dto(AiGradingJobItem x)=>new{x.Id,x.RecordGid,x.QuestionGid,x.State,x.Attempts,x.ErrorCode,x.CreatedAt,x.UpdatedAt};
}
