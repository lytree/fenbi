using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Content;

/// <summary>S4 private editor/QA grading entry. Default off; no generic learning/sync publication.</summary>
public static class EssayGradingPreviewEndpoints
{
    private const string Root="/v1/editor/essay-attempts/{recordGid}/questions/{questionGid}/grading";
    private static bool Enabled(IConfiguration c)=>EssayAttemptSubmission.Enabled(c)&&c.GetValue<bool>("Training:EnableEssayGradingPreview");
    private static IResult Disabled()=>Api.Error(503,"ESSAY_GRADING_DISABLED","申论专用复核预览尚未开放");

    public static IEndpointRouteBuilder MapEssayGradingPreviewEndpoints(this IEndpointRouteBuilder app,string routePattern=Root)
    {
        app.MapGet(routePattern,async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid,IConfiguration config)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(config))return Disabled();
            request.HttpContext.Response.Headers.CacheControl="no-store";
            var answer=await (from a in db.RecordAnswers.AsNoTracking() join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
                where r.AccountId==account.Id&&r.Gid==recordGid&&a.QuestionGid==questionGid select a).FirstOrDefaultAsync();
            if(answer is null)return Api.Error(404,"NOT_FOUND","找不到已交卷申论答卷");
            var resolved=await EssayGradingPreparation.BuildAsync(db,account.Id,recordGid,questionGid,answer.UserAnswer,AiHolisticReport.DefaultMode,null,null,request.HttpContext.RequestAborted);
            if(resolved is null)return Api.Error(409,"ESSAY_CONFIG_CONFLICT","申论尝试尚未完成交卷或冻结配置校验失败");
            return Results.Json(new{answer=RecordStore.ToDto(answer),referenceAnswer=resolved.ReferenceAnswer,referenceRubric=Api.ParseJson(resolved.Rubric,null),
                binding=resolved.EssayBinding,previewOnly=!EssayLearningEndpoints.IsClient(request.HttpContext),learningEnabled=EssayLearningEndpoints.IsClient(request.HttpContext)},JsonSerializerOptions.Web);
        });
        app.MapPost(routePattern+"/suggest/preview",(HttpRequest r,QBankDbContext db,string recordGid,string questionGid,IConfiguration c)=>
            AiGradingActions.SingleAsync(r,db,recordGid,questionGid,true,true));
        app.MapPost(routePattern+"/suggest",(HttpRequest r,QBankDbContext db,string recordGid,string questionGid,IConfiguration c)=>
            AiGradingActions.SingleAsync(r,db,recordGid,questionGid,false,true));
        app.MapPost(routePattern+"/confirm",async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid,IConfiguration config)=>
        {
            var account=await Api.Auth(request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(config))return Disabled();
            request.HttpContext.Response.Headers.CacheControl="no-store";
            var body=await Api.ReadJson(request,64*1024);
            if(body is null||Api.Int(body.Value,"baseRev")<=0)return Api.Error(400,"BAD_REQUEST","缺少评分版本");
            var (answer,error)=await GradingService.ConfirmManualAsync(db,account.Id,recordGid,questionGid,
                Api.Number(body.Value,"score",double.NaN),Api.Text(body.Value,"comment"),null,Api.Int(body.Value,"baseRev"),
                account.Id,Api.Now(),request.HttpContext.RequestAborted,true);
            if(error=="REV_CONFLICT")
            {
                var latest=await (from a in db.RecordAnswers.AsNoTracking() join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
                    where r.AccountId==account.Id&&r.Gid==recordGid&&a.QuestionGid==questionGid select a).FirstOrDefaultAsync();
                return Results.Json(new{error=new{code="REVISION_CONFLICT",message="成绩已更新，请核对后重新确认",
                    latest=latest is null?null:RecordStore.ToDto(latest)}},JsonSerializerOptions.Web,statusCode:409);
            }
            if(error is not null)return Api.Error(400,"GRADE_INVALID",error);
            return Results.Json(new{answer=RecordStore.ToDto(answer!)},JsonSerializerOptions.Web);
        });
        return app;
    }
}
