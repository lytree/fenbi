using Microsoft.EntityFrameworkCore;
using QBank.Server.Endpoints.Support;

namespace QBank.Server.Endpoints.Content;

/// <summary>Explicit opt-in personal learning entry. It is not a general alias of editor-only endpoints.</summary>
public static class EssayLearningEndpoints
{
    public static bool Enabled(IConfiguration config)=>config.GetValue<bool>("Training:EnableEssayLearning")
        &&config.GetValue<bool>("Training:EnableEssayConfigurationStorage")&&config.GetValue<bool>("Training:EnablePrivateAnswerPages")&&EssayAttemptSubmission.Enabled(config)
        &&config.GetValue<bool>("Training:EnableEssayCatalogPreview")&&config.GetValue<bool>("Training:EnableEssayStudyPreview")
        &&config.GetValue<bool>("Training:EnableEssayGradingPreview")&&config.GetValue<bool>("Training:EnableEssayRecitationPreview");
    public static bool IsClient(HttpContext c)=>c.Request.Path.StartsWithSegments("/v1/client/essay-attempts");
    public static IEndpointRouteBuilder MapEssayLearningEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/client/essay-capabilities",async(HttpContext context,QBankDbContext db,IConfiguration config)=>
        {
            var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            context.Response.Headers.CacheControl="no-store";
            var enabled=Enabled(config);
            return Results.Json(new{schemaVersion=1,enabled,scope="essay-training-v1",serverAuthority=true,
                practice=enabled,simulation=enabled,privatePages=enabled,study=enabled,grading=enabled,recitation=enabled,statistics=enabled,recitationQueue=enabled,
                studyAi=enabled&&config.GetValue<bool>("Training:EnableEssayStudyAiDispatch")});
        });
        var group=app.MapGroup("/v1/client");
        group.AddEndpointFilter(async(invocation,next)=>
        {
            if(!Enabled(invocation.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))
            {
                invocation.HttpContext.Response.Headers.CacheControl="no-store";
                return Api.Error(503,"ESSAY_LEARNING_DISABLED","当前服务未开放申论专用训练");
            }
            return await next(invocation);
        });
        const string root="/essay-attempts";
        group.MapEssayAttemptClockEndpoints(root);
        group.MapEssayGradingPreviewEndpoints(root+"/{recordGid}/questions/{questionGid}/grading");
        group.MapEssayLearningGradingJobs(root+"/grading/jobs");
        group.MapGet(root+"/statistics",Statistics);
        group.MapGet(root+"/recitation-queue",EssayRecitationPreviewEndpoints.DueQueue);
        return app;
    }

    private static async Task<IResult> Statistics(HttpContext context,QBankDbContext db)
    {
        var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
        context.Response.Headers.CacheControl="no-store";
        var attempts=from a in db.EssayAttempts.AsNoTracking() join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
            where a.AccountId==owner.Id&&r.AccountId==owner.Id select new{a.RecordGid,a.Mode,a.State,r.Status};
        var modes=await attempts.GroupBy(a=>a.Mode).Select(g=>new{mode=g.Key,attempts=g.Count(),
            submitted=g.Count(a=>a.State==EssayAttemptSubmission.Submitted&&a.Status==SessionContract.RecordStatusDone),
            active=g.Count(a=>a.State!=EssayAttemptSubmission.Submitted)}).ToListAsync();
        var grades=from a in attempts join r in db.RecordAnswers.AsNoTracking() on a.RecordGid equals r.RecordGid
            where a.State==EssayAttemptSubmission.Submitted&&a.Status==SessionContract.RecordStatusDone
            select new{a.Mode,r.ReviewStatus,r.GradingSource,r.Earned,r.Full,r.PendingReview};
        var summary=await grades.GroupBy(a=>a.Mode).Select(g=>new{mode=g.Key,questions=g.Count(),pending=g.Count(x=>x.PendingReview!=0),
            confirmed=g.Count(x=>x.ReviewStatus=="confirmed"&&x.GradingSource=="human"),
            confirmedScore=g.Sum(x=>x.ReviewStatus=="confirmed"&&x.GradingSource=="human"?x.Earned:0),
            confirmedFull=g.Sum(x=>x.ReviewStatus=="confirmed"&&x.GradingSource=="human"?x.Full:0),
            full=g.Sum(x=>x.Full)}).ToListAsync();
        return Results.Json(new{schemaVersion=1,modes,summary,serverNow=EssayAttemptClockEndpoints.Now(context)});
    }
}