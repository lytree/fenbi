using System.Text.Json;
using static QBank.Server.Domain.StudyContrastGroups;

namespace QBank.Server.Endpoints.Support;

/// <summary>
/// Registration remains opt-in at M5 activation. A host must provide its durable proof key. The study-space
/// ID is derived internally; callers cannot select another account/space by query/body. Editor mappings are
/// separate and require a host-supplied editor authorization decision after account auth.
/// </summary>
public static class StudyContrastEndpoints
{
    public static IEndpointRouteBuilder MapStudyContrastLearningReads(this IEndpointRouteBuilder app,
        Func<QBankDbContext,CancellationToken,Task<byte[]>> loadKey)
    {
        app.MapGet("/v1/study/contrast/groups",async (HttpContext ctx,QBankDbContext db,CancellationToken ct)=>{
            var owner=await Api.Auth(ctx.Request,db,Api.Now());
            if(owner is null) return Api.Unauthorized();
            ctx.Response.Headers.CacheControl="private, no-store";
            if(!ctx.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("Study:EnableContrast"))
                return Api.Error(503,"FEATURE_DISABLED","辨析学习尚未开放");
            var key=await loadKey(db,ct);
            var catalog=await ReadLearningAsync(db,StudyContrastProof.SpaceId(key),owner.Id,ct);
            return catalog.Status=="stale" ? Api.Error(409,"STALE","词组正在更新，请重试") : Results.Ok(StudyContrastProof.AttachProofs(key,owner.Id,catalog));
        });
        return app;
    }

    public static IEndpointRouteBuilder MapStudyContrastEditor(this IEndpointRouteBuilder app,
        Func<QBankDbContext,CancellationToken,Task<byte[]>> loadKey,Func<HttpContext,Account,bool> mayEdit)
    {
        app.MapGet("/v1/editor/study/contrast/configurations",async (HttpContext ctx,QBankDbContext db,
            string workspaceId,CancellationToken ct)=>{
            var owner=await Api.Auth(ctx.Request,db,Api.Now());
            if(owner is null) return Api.Unauthorized();
            if(!mayEdit(ctx,owner)) return Results.StatusCode(403);
            ctx.Response.Headers.CacheControl="private, no-store";
            var key=await loadKey(db,ct);
            var result=await ReadEditorAsync(db,StudyContrastProof.SpaceId(key),owner.Id,workspaceId,ct);
            return result.Status switch
            {
                "not-found" => Api.Error(404,"NOT_FOUND","工作集不存在"),
                "unavailable" => Api.Error(409,"UPGRADE_REQUIRED","词组编辑尚未开放或工作集未迁移"),
                _ => Results.Ok(result)
            };
        });
        foreach (var mode in new[] {"preview","save"})
        {
            var preview=mode=="preview";
            app.MapPost("/v1/editor/study/contrast/"+mode,async (HttpContext ctx,QBankDbContext db,CancellationToken ct)=>{
                var owner=await Api.Auth(ctx.Request,db,Api.Now());
                if(owner is null) return Api.Unauthorized();
                if(!mayEdit(ctx,owner)) return Results.StatusCode(403);
                ctx.Response.Headers.CacheControl="private, no-store";
                var payload=await Api.ReadJson(ctx.Request,262144);
                Edit? edit;
                try {edit=payload?.Deserialize<Edit>(Api.PushJson);}
                catch(JsonException) {edit=null;}
                if(edit is null) return Api.Error(400,"INVALID","词组预览数据无效");
                var key=await loadKey(db,ct);
                var space=StudyContrastProof.SpaceId(key);
                if(preview)
                {
                    var result=await PreviewAsync(db,space,owner.Id,edit,ct);
                    return Respond(result.Status,result);
                }
                var saved=await SaveAsync(db,space,owner.Id,edit,ct);
                return saved.Status=="needs-confirmation" ? Api.Error(400,"CONFIRMATION_REQUIRED","例句或词条已改变，请重新确认",saved) : Respond(saved.Status,saved);
            });
        }
        return app;
    }

    private static IResult Respond(string status,object details) => status switch
    {
        "stale" => Api.Error(409,"STALE","工作集或词组已更新，保留草稿后核对",details),
        "deleted" => Api.Error(409,"DELETED","词组已删除，不能以旧版本恢复",details),
        "not-found" => Api.Error(404,"NOT_FOUND","词组或工作集不存在"),
        "unavailable" => Api.Error(409,"UPGRADE_REQUIRED","词组编辑尚未开放或工作集未迁移"),
        "invalid" => Api.Error(400,"INVALID_GROUP","请检查成员、例句、人工确认和变更预览",details),
        _ => Results.Ok(details)
    };
}
