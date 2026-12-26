using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;

namespace QBank.Server.Endpoints.Content;

/// <summary>Manual vector preflight only. No scene storage, publishing, client aliases or grading writes.</summary>
public static class VisualScenePreviewEndpoints
{
    public static IEndpointRouteBuilder MapVisualScenePreviewEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/editor/questions/{gid}/scene/preview-info", async (
            HttpContext context,QBankDbContext db,string gid,IConfiguration configuration) =>
        {
            context.Response.Headers.CacheControl="no-store";
            var account=await Api.Auth(context.Request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            if(!configuration.GetValue<bool>("Training:EnableVisualScenePreview"))
                return Api.Error(503,"SCENE_PREVIEW_DISABLED","矢量场景预检尚未开放");
            var q=await ContentStore.LoadQuestionAsync(db,account.Id,gid);
            if(q is null||q.Disabled!=0)return Api.Error(404,"NOT_FOUND","找不到可用题目");
            return Results.Json(new{schemaVersion=VisualVectorContract.SchemaVersion,questionGid=q.Gid,questionRev=q.Rev,previewOnly=true,readyToPublish=false});
        });
        app.MapPost("/v1/editor/questions/{gid}/scene/validate", async (
            HttpContext context,QBankDbContext db,string gid,IConfiguration configuration) =>
        {
            context.Response.Headers.CacheControl="no-store";
            var account=await Api.Auth(context.Request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            if(!configuration.GetValue<bool>("Training:EnableVisualScenePreview"))
                return Api.Error(503,"SCENE_PREVIEW_DISABLED","矢量场景预检尚未开放");
            var q=await ContentStore.LoadQuestionAsync(db,account.Id,gid);
            if(q is null||q.Disabled!=0)return Api.Error(404,"NOT_FOUND","找不到可用题目");
            var body=await Api.ReadJson(context.Request,VisualVectorContract.MaxBytes);
            if(body is not {ValueKind:JsonValueKind.Object} json||VisualVectorContract.Parse(json) is not { } scene)
                return Api.Error(400,"BAD_SCENE","矢量场景格式不合法（禁止未知字段、脚本和重复字段）");
            if(scene.QuestionGid!=q.Gid||scene.QuestionRev!=q.Rev)
                return Api.Error(409,"CONTENT_VERSION_CONFLICT","矢量场景与当前题目版本不匹配",new{questionGid=q.Gid,questionRev=q.Rev});
            var issues=VisualVectorContract.Validate(scene);
            return Results.Json(new{schemaVersion=VisualVectorContract.SchemaVersion,questionGid=q.Gid,questionRev=q.Rev,
                valid=issues.Count==0,previewOnly=true,readyToPublish=false,issues},JsonSerializerOptions.Web);
        });
        // G3's separate six-face geometry probe. It neither publishes nor exposes solutions before submission.
        app.MapPost("/v1/editor/questions/{gid}/scene/validate-cube-net", async (
            HttpContext context,QBankDbContext db,string gid,IConfiguration configuration) =>
        {
            context.Response.Headers.CacheControl="no-store";
            var account=await Api.Auth(context.Request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            if(!configuration.GetValue<bool>("Training:EnableVisualScenePreview"))
                return Api.Error(503,"SCENE_PREVIEW_DISABLED","空间场景预检尚未开放");
            var q=await ContentStore.LoadQuestionAsync(db,account.Id,gid);
            if(q is null||q.Disabled!=0)return Api.Error(404,"NOT_FOUND","找不到可用题目");
            var body=await Api.ReadJson(context.Request,16*1024);
            if(body is not {ValueKind:JsonValueKind.Object} json||VisualCubeNetContract.Parse(json) is not { } scene)
                return Api.Error(400,"BAD_SCENE","空间场景格式不合法");
            if(scene.QuestionGid!=q.Gid||scene.QuestionRev!=q.Rev)
                return Api.Error(409,"CONTENT_VERSION_CONFLICT","空间场景与当前题目版本不匹配",new{questionGid=q.Gid,questionRev=q.Rev});
            var result=VisualCubeNetContract.Validate(scene);
            return Results.Json(new{schemaVersion=1,questionGid=q.Gid,questionRev=q.Rev,kind="cube-net",valid=result.Ok,
                code=result.Code,previewOnly=true,readyToPublish=false},JsonSerializerOptions.Web);
        });
        return app;
    }
}
