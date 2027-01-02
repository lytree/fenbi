using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;
using System.Text.Json;
namespace QBank.Server.Endpoints.Support;

/// <summary>持久队列：请求仅入队；服务关闭时执行中的任务不会静默重发。重试需用户触发。</summary>
public sealed class AiGradingWorker(IServiceScopeFactory scopes, IHttpClientFactory clients, IConfiguration config) : BackgroundService
{
    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        // The hosts initialize the schema first and start services in registration order.
        // Finish recovery before the queue poller and later expiry workers can start. Failure
        // remains a startup failure; interrupted requests are never silently replayed.
        using (var initial = scopes.CreateScope())
        {
            var db = initial.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.AiGradingJobItems.Where(x => x.State == "running" || x.State == "queued").ExecuteUpdateAsync(x =>
                x.SetProperty(y => y.State, "interrupted").SetProperty(y => y.ErrorCode,"SERVER_RESTART")
                    .SetProperty(y => y.UpdatedAt,Api.Now()), cancellationToken);
        }
        await base.StartAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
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
                    var gateway=AiGatewaySettings.LoadGrading(config);
                    if(gateway is null || next.AuthorizedFingerprint.Length==0 ||
                        next.GatewayFingerprint!=AiGradingAuthorization.GatewayFingerprint(gateway) || (next.SpecializedEssay!=0 && (!EssayAttemptSubmission.Enabled(config)||!config.GetValue<bool>("Training:EnableEssayGradingPreview"))))
                        error="AI_AUTHORIZATION_CHANGED";
                    else
                    {
                        var grader=new OpenAiCompatibleGrader(clients.CreateClient("grading-ai"),gateway.BaseUrl,gateway.Model,gateway.ApiKey,gateway.SupportsImages);
                        var (_,fail)=await GradingService.SuggestAiAsync(db,next.AccountId,next.RecordGid,next.QuestionGid,
                            next.BaseRev,grader,next.AccountId,Api.Now(),stoppingToken,next.IncludeMaterial!=0,
                            next.ReportMode,next.AuthorizedFingerprint,next.SpecializedEssay!=0,next.SpecializedEssay!=0?JsonSerializer.Deserialize<string[]>(next.EssayMaterialGidsJson):null);
                        error=fail;
                    }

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
        MapScope(app,"/v2/grading/jobs",false);
        MapScope(app,"/v1/editor/essay-attempts/grading/jobs",true);
        return app;
    }
    public static IEndpointRouteBuilder MapEssayLearningGradingJobs(this IEndpointRouteBuilder app,string path)
    { MapScope(app,path,true); return app; }
    private static bool ScopeEnabled(HttpRequest request,bool essay)
    {
        if(!essay)return true;
        var cfg=request.HttpContext.RequestServices.GetRequiredService<IConfiguration>();
        return EssayAttemptSubmission.Enabled(cfg)&&cfg.GetValue<bool>("Training:EnableEssayGradingPreview");
    }
    private static void MapScope(IEndpointRouteBuilder app,string path,bool essay)
    {
        int specialized=essay?1:0;
        app.MapPost(path+"/preview",(HttpRequest r,QBankDbContext db)=>BatchAsync(r,db,true,essay));
        app.MapPost(path,(HttpRequest r,QBankDbContext db)=>BatchAsync(r,db,false,essay));
        app.MapGet(path,async(HttpRequest r,QBankDbContext db)=>
        {
            var account=await Api.Auth(r,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!ScopeEnabled(r,essay))return Api.Error(503,"ESSAY_GRADING_DISABLED","申论专用复核预览尚未开放");
            r.HttpContext.Response.Headers.CacheControl="no-store";
            var ids=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.SpecializedEssay==specialized).GroupBy(x=>x.JobId)
                .Select(g=>new{jobId=g.Key,created=g.Max(x=>x.CreatedAt),active=g.Any(x=>x.State=="queued"||x.State=="running")})
                .OrderByDescending(x=>x.active).ThenByDescending(x=>x.created).Take(30).ToListAsync();
            var keys=ids.Select(x=>x.jobId).ToList();
            var rows=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.SpecializedEssay==specialized&&keys.Contains(x.JobId)).ToListAsync();
            return Results.Json(ids.Select(x=>new{x.jobId,x.created,items=rows.Where(r=>r.JobId==x.jobId).Select(Dto)}));
        });
        app.MapGet(path+"/{jobId}",async(HttpRequest r,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(r,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!ScopeEnabled(r,essay))return Api.Error(503,"ESSAY_GRADING_DISABLED","申论专用复核预览尚未开放");
            r.HttpContext.Response.Headers.CacheControl="no-store";
            var rows=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.SpecializedEssay==specialized&&x.JobId==jobId).ToListAsync();
            return rows.Count==0?Api.Error(404,"NOT_FOUND","找不到任务"):Results.Json(new{jobId,items=rows.Select(Dto)});
        });
        app.MapPost(path+"/{jobId}/cancel",async(HttpRequest r,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(r,db,Api.Now());if(account is null)return Api.Unauthorized();
            var rows=db.AiGradingJobItems.Where(x=>x.AccountId==account.Id&&x.SpecializedEssay==specialized&&x.JobId==jobId);
            if(!await rows.AnyAsync())return Api.Error(404,"NOT_FOUND","找不到任务");
            var cancelled=await rows.Where(x=>x.State=="queued").ExecuteUpdateAsync(x=>x.SetProperty(y=>y.State,"cancelled").SetProperty(y=>y.UpdatedAt,Api.Now()));
            return Results.Json(new{cancelled});
        });
        app.MapPost(path+"/{jobId}/retry",async(HttpRequest r,QBankDbContext db,string jobId)=>
        {
            var account=await Api.Auth(r,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!await db.AiGradingJobItems.AnyAsync(x=>x.AccountId==account.Id&&x.SpecializedEssay==specialized&&x.JobId==jobId))
                return Api.Error(404,"NOT_FOUND","找不到任务");
            return AiGradingActions.Error("AI_AUTHORIZATION_REQUIRED");
        });
    }

    private static async Task<IResult> BatchAsync(HttpRequest request,QBankDbContext db,bool preview,bool specializedEssay)
    {
        var ct=request.HttpContext.RequestAborted;var now=Api.Now();
        var account=await Api.Auth(request,db,now);if(account is null)return Api.Unauthorized();
        request.HttpContext.Response.Headers.CacheControl="no-store"; if(!ScopeEnabled(request,specializedEssay))return Api.Error(503,"ESSAY_GRADING_DISABLED","申论专用复核预览尚未开放");
        var gateway=AiGatewaySettings.LoadGrading(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>());
        if(gateway is null||AiGradingAuthorization.Target(gateway) is not { } target)return AiGradingActions.Error("AI_NOT_CONFIGURED");
        var body=await Api.ReadJson(request,128*1024);
        if(body is null || !body.Value.TryGetProperty("items",out var rows) || rows.ValueKind!=JsonValueKind.Array
            || rows.GetArrayLength() is <1 or >200)return Api.Error(400,"BAD_REQUEST","批量任务支持 1–200 道题");
        var tokenText=Api.Text(body.Value,"previewToken");
        // A repeated POST with the same token can query the already-created job, not send another request.
        var scope=specializedEssay?"essay-batch":"record-batch";
        var job=preview?"":AiGradingAuthorization.Fingerprint(new{account=account.Id,scope,tokenText});
        if(!preview&&tokenText.Length==64)
        {
            var existing=await db.AiGradingJobItems.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.JobId==job).ToListAsync(ct);
            if(existing.Count>0)
            {
                if(existing.Count!=rows.GetArrayLength())return AiGradingActions.Error("AI_AUTHORIZATION_CHANGED");
                var replayKeys=new HashSet<(string,string)>();
                var defaultInclude=body.Value.TryGetProperty("includeMaterial",out var di)?di.ValueKind==JsonValueKind.True:true;
                var defaultMode=Api.Text(body.Value,"reportMode");
                foreach(var r in rows.EnumerateArray())
                {
                    if(r.ValueKind!=JsonValueKind.Object)return AiGradingActions.Error("AI_AUTHORIZATION_CHANGED");
                    var key=(Api.Text(r,"recordGid"),Api.Text(r,"questionGid"));
                    if(!replayKeys.Add(key))return AiGradingActions.Error("AI_AUTHORIZATION_CHANGED");
                    var match=existing.SingleOrDefault(x=>x.RecordGid==key.Item1&&x.QuestionGid==key.Item2);
                    var includeReplay=specializedEssay|| (r.TryGetProperty("includeMaterial",out var ir)?ir.ValueKind==JsonValueKind.True:defaultInclude);
                    var modeReplay=Api.Text(r,"reportMode",defaultMode);
                    if(specializedEssay&&match is not null&&r.TryGetProperty("materialGids",out var materialList)&&
                        (materialList.ValueKind!=JsonValueKind.Array||materialList.EnumerateArray().Any(x=>x.ValueKind!=JsonValueKind.String)||
                         !materialList.EnumerateArray().Select(x=>x.GetString()).SequenceEqual(JsonSerializer.Deserialize<string[]>(match.EssayMaterialGidsJson)??[])))
                        return AiGradingActions.Error("AI_AUTHORIZATION_CHANGED");
                    if(match is null||match.BaseRev!=Api.Int(r,"baseRev")||match.IncludeMaterial!=(includeReplay?1:0)||
                        (modeReplay.Length>0&&modeReplay!=match.ReportMode))
                        return AiGradingActions.Error("AI_AUTHORIZATION_CHANGED");
                }
                return Results.Json(new{jobId=job,total=existing.Count,skipped=0,replayed=true},statusCode:202);
            }
        }
        var include=body.Value.TryGetProperty("includeMaterial",out var inc)?inc.ValueKind==JsonValueKind.True:true;
        var mode=Api.Text(body.Value,"reportMode");
        if(mode.Length>0&&!AiHolisticReport.IsMode(mode))return AiGradingActions.Error("AI_INVALID_REQUEST");
        var requested=new HashSet<(string,string)>();
        var items=new List<AiGradingActions.Prepared>();
        foreach(var row in rows.EnumerateArray())
        {
            if(row.ValueKind!=JsonValueKind.Object)return Api.Error(400,"BAD_REQUEST","题目格式错误");
            var record=Api.Text(row,"recordGid");var question=Api.Text(row,"questionGid");
            if(!requested.Add((record,question)))return Api.Error(400,"BAD_REQUEST","批改题目重复");
            var (item,error)=await AiGradingActions.PrepareAsync(db,account.Id,record,question,row,include,mode,ct,specializedEssay);
            if(item is null)return AiGradingActions.Error(error);
            if(item.ImageCount>0&&!gateway.SupportsImages)return AiGradingActions.Error("AI_IMAGES_UNSUPPORTED");
            if(await db.AiGradingJobItems.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==record&&x.QuestionGid==question&&
                (x.State=="queued"||x.State=="running"),ct))return Api.Error(409,"AI_JOB_CONFLICT","该题已有进行中的批改，请刷新任务");
            items.Add(item);
        }
        var fingerprint=AiGradingActions.BatchFingerprint(gateway,items);
        if(preview)
        {
            var token=await AiGradingAuthorization.IssueAsync(db,account.Id,scope,fingerprint,now,ct);
            if(token is null)return Api.Error(429,"AI_PREVIEW_LIMIT","请稍后重新预览");
            return Results.Json(new{previewToken=token,targetService=target,model=gateway.Model,
                reportMode=items.Select(x=>x.ReportMode).Distinct().Count()==1?items[0].ReportMode:"mixed",
                items=items.Select(AiGradingActions.ItemDto),expiresAt=now+AiGradingAuthorization.LifetimeMs},JsonSerializerOptions.Web);
        }
        await using var tx=await db.Database.BeginTransactionAsync(ct);
        if(!await AiGradingAuthorization.ConsumeAsync(db,account.Id,scope,fingerprint,tokenText,now,ct))
            return AiGradingActions.Error("AI_AUTHORIZATION_REQUIRED");
        db.AiGradingJobItems.AddRange(items.Select(x=>new AiGradingJobItem
        {
            Id=Guid.NewGuid().ToString("N"),JobId=job,AccountId=account.Id,RecordGid=x.RecordGid,QuestionGid=x.QuestionGid,
            BaseRev=x.BaseRev,IncludeMaterial=x.IncludeMaterial?1:0,ReportMode=x.ReportMode,AuthorizedFingerprint=x.Fingerprint,
            GatewayFingerprint=AiGradingAuthorization.GatewayFingerprint(gateway),SpecializedEssay=specializedEssay?1:0,
            EssayMaterialGidsJson=JsonSerializer.Serialize(x.EssayMaterialGids??[]),State="queued",CreatedAt=now,UpdatedAt=now
        }));
        try{await db.SaveChangesAsync(ct);await tx.CommitAsync(ct);}
        catch(DbUpdateException){return Api.Error(409,"AI_JOB_CONFLICT","题目已被其他批改任务领取，请刷新后重试");}
        return Results.Json(new{jobId=job,total=items.Count,skipped=0},statusCode:202);
    }

    private static object Dto(AiGradingJobItem x)=>new{x.Id,x.RecordGid,x.QuestionGid,x.BaseRev,x.IncludeMaterial,x.ReportMode,materialGids=JsonSerializer.Deserialize<string[]>(x.EssayMaterialGidsJson),x.State,x.Attempts,x.ErrorCode,x.CreatedAt,x.UpdatedAt};
}
