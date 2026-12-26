using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using QBank.Rendering;

namespace QBank.Server.Endpoints.Support;

/// <summary>Opt-in M6 historical export API. Do not register before compatibility and
/// cross-end tests. Production defaults disabled. No client path/URL is accepted.</summary>
public static class StudyExportEndpoints
{
    public sealed record Options(bool IncludePersonalNotes=false);
    public sealed record Request(string Template,string TemplateVersion,StudyExportReference[] Refs,Options? Options=null,
        [property:System.Text.Json.Serialization.JsonIgnore(Condition=System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] StudyFoldReference[]? FoldRefs=null);

    public static IEndpointRouteBuilder MapStudyExportEndpoints(this IEndpointRouteBuilder app,
        TimeProvider? clock=null,TimeSpan? ttl=null)
    {
        var provider=app.ServiceProvider;
        var spool=new Lazy<StudyExportSpool>(()=>new(provider.GetRequiredService<RenderingOptions>(),
            provider.GetRequiredService<IRendererProcess>(),clock,ttl));
        provider.GetService<IHostApplicationLifetime>()?.ApplicationStopping.Register(()=>{
            if(spool.IsValueCreated)spool.Value.Dispose();
        });

        app.MapPost("/v1/study/exports/preflight",async (HttpContext ctx,QBankDbContext db,MediaStore media,CancellationToken ct)=>{
            var account=await Api.Auth(ctx.Request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(ctx))return Disabled();
            Protect(ctx);
            var request=await ReadAsync(ctx.Request);
            if(request is null)return Invalid();
            if(request.FoldRefs is {} foldRefs)
            {
                if(!FoldEnabled(ctx))return Disabled();
                var fold=await StudyFoldPreflight.FreezeAsync(db,media,account.Id,foldRefs,ct);
                return Results.Ok(new{ready=fold.Ready,issues=fold.Issues,itemCount=foldRefs.Length,template=request.Template,templateVersion=request.TemplateVersion});
            }
            var frozen=await FreezeAsync(db,media,account.Id,request,ct);
            var issue=StudyExportSpool.MediaIssue(frozen);
            var issues=frozen.Issues.Concat(issue is null?[]:[new StudyExportIssue(-1,issue)]).ToArray();
            return Results.Ok(new{ready=frozen.Ready&&issue is null,issues,itemCount=request.Refs.Length,
                template=request.Template,templateVersion=request.TemplateVersion});
        });

        app.MapPost("/v1/study/exports",async (HttpContext ctx,QBankDbContext db,MediaStore media,CancellationToken ct)=>{
            var account=await Api.Auth(ctx.Request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(ctx))return Disabled();
            Protect(ctx);
            var request=await ReadAsync(ctx.Request);
            if(request is null||ctx.Request.Headers["Idempotency-Key"].Count!=1)return Invalid();
            if(request.FoldRefs is not null&&!FoldEnabled(ctx))return Disabled();
            var key=ctx.Request.Headers["Idempotency-Key"].ToString();
            var requestHash=StudyExportSpool.RequestDigest(request);
            try
            {
                var service=spool.Value;
                var replay=service.Replay(account.Id,key,requestHash);
                if(replay is not null)return Results.Ok(replay);
                if(request.FoldRefs is {} foldRefs)
                {
                    var fold=await StudyFoldPreflight.FreezeAsync(db,media,account.Id,foldRefs,ct);
                    if(!fold.Ready)return Api.Error(422,"PRECHECK_FAILED","Fold references unavailable",new{issues=fold.Issues});
                    var foldView=service.SubmitFold(account.Id,key,requestHash,fold);
                    return Results.Json(foldView,statusCode:foldView.Replayed?200:202);
                }
                var frozen=await FreezeAsync(db,media,account.Id,request,ct);
                var issue=StudyExportSpool.MediaIssue(frozen);
                if(!frozen.Ready||issue is not null)return Api.Error(422,"PRECHECK_FAILED","选材存在缺失快照、修订或媒体问题",
                    new{issues=frozen.Issues.Concat(issue is null?[]:[new StudyExportIssue(-1,issue)])});
                var view=service.Submit(account.Id,key,requestHash,request.Template,frozen);
                return Results.Json(view,statusCode:view.Replayed?200:202);
            }
            catch(StudyExportJobException error){return JobError(error);}
            catch(IOException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
            catch(UnauthorizedAccessException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
        });

        app.MapGet("/v1/study/exports/{id:guid}",async (HttpContext ctx,QBankDbContext db,Guid id)=>{
            var account=await Api.Auth(ctx.Request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(ctx))return Disabled();Protect(ctx);
            try
            {
                var view=spool.Value.Read(account.Id,id);
                return view is null?Missing():Results.Ok(view);
            }
            catch(IOException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
            catch(UnauthorizedAccessException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
        });
        app.MapPost("/v1/study/exports/{id:guid}/cancel",async (HttpContext ctx,QBankDbContext db,Guid id)=>{
            var account=await Api.Auth(ctx.Request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(ctx))return Disabled();Protect(ctx);
            try
            {
                var view=spool.Value.Cancel(account.Id,id);
                if(view is null)return Missing();
                return view.Status=="cancelled"?Results.Ok(view):Api.Error(409,"EXPORT_CANNOT_CANCEL","作业已结束，不能取消");
            }
            catch(IOException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
            catch(UnauthorizedAccessException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
        });
        async Task<IResult> Artifact(HttpContext ctx,QBankDbContext db,Guid id,int? page)
        {
            var account=await Api.Auth(ctx.Request,db,Api.Now());if(account is null)return Api.Unauthorized();
            if(!Enabled(ctx))return Disabled();Protect(ctx);
            try
            {
                var file=spool.Value.ReadFile(account.Id,id,page);
                if(file.Status=="expired")return Api.Error(410,"EXPORT_EXPIRED","导出已过期，请重新生成");
                if(file.Status=="not-ready")return Api.Error(409,"EXPORT_NOT_READY","导出尚未完成");
                if(file.Status!="ready"||file.Bytes is null)return Missing();
                if(page is null)return Results.File(file.Bytes,"application/pdf","qbank-study.pdf");
                ctx.Response.Headers.ContentSecurityPolicy="default-src 'none'; style-src 'unsafe-inline'; img-src data:";
                return Results.File(file.Bytes,"image/svg+xml");
            }
            catch(IOException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
            catch(UnauthorizedAccessException){return Api.Error(503,"EXPORT_STORAGE_UNAVAILABLE","导出作业存储不可用");}
        }
        app.MapGet("/v1/study/exports/{id:guid}/pdf",(HttpContext ctx,QBankDbContext db,Guid id)=>Artifact(ctx,db,id,null));
        app.MapGet("/v1/study/exports/{id:guid}/pages/{page:int}",(HttpContext ctx,QBankDbContext db,Guid id,int page)=>Artifact(ctx,db,id,page));
        return app;
    }

    private static bool Enabled(HttpContext ctx)=>ctx.RequestServices.GetRequiredService<IConfiguration>()
        .GetValue<bool>("Study:EnableStudyExports");
    private static bool FoldEnabled(HttpContext ctx)=>ctx.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("Study:EnableContrast");
    private static IResult Disabled()=>Api.Error(503,"FEATURE_DISABLED","学习导出尚未开放");
    private static IResult Invalid()=>Api.Error(400,"VALIDATION_FAILED","导出模板、版本、选材或选项不合法");
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","导出作业或页面不存在");
    private static void Protect(HttpContext ctx)
    {ctx.Response.Headers.CacheControl="private, no-store";ctx.Response.Headers["X-Content-Type-Options"]="nosniff";}
    private static IResult JobError(StudyExportJobException error)=>Api.Error(error.Code switch{
        "IDEMPOTENCY_KEY_REUSED"=>409,"QUEUE_LIMIT"=>429,"RENDERER_UNAVAILABLE"=>503,
        "MEDIA_UNAVAILABLE"=>422,_=>400},error.Code,error.Message);

    private static async Task<Request?> ReadAsync(HttpRequest http)
    {
        var raw=await Api.ReadJson(http,512*1024);
        if(raw is not {ValueKind:JsonValueKind.Object} body||
            !Fields(body,"template","templateVersion","refs","options")||
            !body.TryGetProperty("refs",out var refs)||refs.ValueKind!=JsonValueKind.Array||
            refs.GetArrayLength() is <1 or >1000)return null;
        var isFold=body.TryGetProperty("template",out var template)&&template.ValueKind==JsonValueKind.String&&template.GetString()=="fold-memorization";
        foreach(var item in refs.EnumerateArray())
            if(item.ValueKind!=JsonValueKind.Object||(isFold?(!Fields(item,"source","groupGid","contentRev","contentHash","wordId")||item.EnumerateObject().Count()!=5):
                !Fields(item,"recordGid","recordRev","position","questionGid","contentRev","snapshotFingerprint","useCurrentIfMissing")))return null;
        if(body.TryGetProperty("options",out var options)&&
            options.ValueKind!=JsonValueKind.Null&&(options.ValueKind!=JsonValueKind.Object||
                !Fields(options,"includePersonalNotes")))return null;
        try
        {
            if(isFold)
            {
                if(!body.TryGetProperty("templateVersion",out var version)||version.ValueKind!=JsonValueKind.String||version.GetString()!=StudyFoldPreflight.TemplateVersion)return null;
                var foldRefs=refs.Deserialize<StudyFoldReference[]>(Api.PushJson);
                var foldOptions=body.TryGetProperty("options",out var opts)&&opts.ValueKind!=JsonValueKind.Null?opts.Deserialize<Options>(Api.PushJson):new Options();
                if(foldRefs is null||foldRefs.Any(r=>!StudyFoldPreflight.Valid(r))||foldOptions?.IncludePersonalNotes==true)return null;
                return new("fold-memorization",StudyFoldPreflight.TemplateVersion,[],foldOptions,foldRefs);
            }
            var request=body.Deserialize<Request>(Api.PushJson);
            if(request is null||!StudyExportSpool.IsTemplate(request.Template)||
                request.TemplateVersion!=StudyExportProjection.TemplateVersion||request.Refs is null||
                request.Refs.Any(r=>r is null||r.RecordGid is not {Length:>0 and <=256}||
                    r.QuestionGid is not {Length:>0 and <=256})||request.Options?.IncludePersonalNotes==true)return null;
            return request with {Options=request.Options??new Options()};
        }
        catch(JsonException){return null;}
    }

    private static bool Fields(JsonElement item,params string[] allowed)
    {
        var names=new HashSet<string>(StringComparer.Ordinal);
        return item.EnumerateObject().All(p=>allowed.Contains(p.Name,StringComparer.Ordinal)&&names.Add(p.Name));
    }
    private static async Task<StudyExportPreflightResult> FreezeAsync(QBankDbContext db,MediaStore media,string owner,
        Request request,CancellationToken ct)
    {
        await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable,ct);
        var frozen=await StudyExportPreflight.FreezeHistoricalAsync(db,media,owner,request.Refs,
            request.Template=="review-book",ct);
        await tx.RollbackAsync(ct);
        return frozen;
    }
}
