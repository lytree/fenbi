using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class PrivateAnswerPageEndpoints
{
    private const string Route="/v1/records/{recordGid}/questions/{questionGid}/private-pages";
    public static IEndpointRouteBuilder MapPrivateAnswerPageEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/private-answer-pages/status",async(HttpRequest request,QBankDbContext db)=>
        {
            request.HttpContext.Response.Headers.CacheControl="private, no-store";
            if(await Api.Auth(request,db,Api.Now()) is null)return Api.Unauthorized();
            return Results.Json(new
            {
                enabled=Enabled(request),maxPageBytes=PrivateAnswerImage.MaximumBytes,
                maxPagesPerAttempt=PrivateAnswerPages.MaxPagesPerAttempt,maxBytesPerAttempt=PrivateAnswerPages.MaxBytesPerAttempt,
                sessionModes=new[]{"practice","exam"},timed=false,authoritativeSnapshotVersion=PrivateAnswerSourceEvidence.Version,privateSnapshotVersion=PrivateAnswerSourceEvidence.Version,authoritativeSnapshotQuestionTypes=PrivateAnswerSourceEvidence.SupportedQuestionTypes
            });
        });
        app.MapGet(Route, async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            try{return Results.Json(await PrivateAnswerPages.GetManifestAsync(db,owner!,recordGid,questionGid,request.HttpContext.RequestAborted));}
            catch(PrivatePageException e){return Failure(e);}
        });

        app.MapGet(Route+"/{pageId}", async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid,string pageId)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            try
            {
                var page=await PrivateAnswerPages.ReadPageAsync(db,owner!,recordGid,questionGid,pageId,request.HttpContext.RequestAborted);
                if(page is null)return Api.Error(404,"NOT_FOUND","找不到该原稿页");
                request.HttpContext.Response.Headers["Content-Disposition"]="inline";
                return Results.Bytes(page.Bytes,page.Metadata.ContentType);
            }
            catch(PrivatePageException e){return Failure(e);}
        });

        app.MapPut(Route+"/{pageId}", async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid,
            string pageId,int baseRev,int order,int expectedPages)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            var ct=request.HttpContext.RequestAborted;
            if(await MathTimedReceipt.IsManagedAsync(db,owner!,recordGid)&&!MathTimedReceipt.Enabled(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"MATH_RECEIPT_DISABLED","数学限时收件未开放");
            try
            {
                if(!PrivateAnswerPages.IsPageId(pageId)||pageId=="order"||baseRev<0||
                   expectedPages is <1 or >PrivateAnswerPages.MaxPagesPerAttempt||order<1||order>expectedPages)
                    return Api.Error(400,"PRIVATE_PAGES_INVALID","无效的原稿页参数");
                // Check ownership before allocating/decoding untrusted bytes, then recheck in the owner transaction.
                await PrivateAnswerPages.GetManifestAsync(db,owner!,recordGid,questionGid,ct);
                var contentType=request.ContentType??"";
                if(contentType is not ("image/png" or "image/jpeg"))
                    return Api.Error(415,"PRIVATE_PAGES_FORMAT","仅支持实际 PNG/JPEG 原稿");
                var bytes=await ReadBounded(request,ct);
                if(bytes is null)return Api.Error(413,"PRIVATE_PAGES_TOO_LARGE","单页原稿最多 10 MiB");
                if(!await PrivateAnswerImage.ValidateAsync(bytes,contentType,ct))
                    return Api.Error(400,"PRIVATE_PAGES_INVALID_IMAGE","原稿不是完整、可解码的静态 PNG/JPEG 图片或超出像素限制");
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var manifest=await PrivateAnswerPages.UploadAsync(db,owner!,recordGid,questionGid,pageId,
                    baseRev,order,expectedPages,contentType,bytes,ReceiptClock(request),ct);
                await tx.CommitAsync(ct);
                return Results.Json(manifest);
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
        });

        app.MapDelete(Route+"/{pageId}", async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid,
            string pageId,int baseRev)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            var ct=request.HttpContext.RequestAborted;
            if(await MathTimedReceipt.IsManagedAsync(db,owner!,recordGid)&&!MathTimedReceipt.Enabled(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"MATH_RECEIPT_DISABLED","数学限时收件未开放");
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var manifest=await PrivateAnswerPages.RemoveAsync(db,owner!,recordGid,questionGid,pageId,baseRev,ReceiptClock(request),ct);
                await tx.CommitAsync(ct);
                return Results.Json(manifest);
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
        });

        app.MapPut(Route+"/order", async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            var body=await Api.ReadJson(request,64*1024);
            if(body is not {ValueKind:JsonValueKind.Object} node)
                return Api.Error(400,"PRIVATE_PAGES_INVALID","无效的原稿排序");
            PrivatePagePlacement[] placements;
            try
            {
                if(!node.TryGetProperty("pages",out var p)||p.ValueKind!=JsonValueKind.Array||
                   p.GetArrayLength()>PrivateAnswerPages.MaxPagesPerAttempt)
                    return Api.Error(400,"PRIVATE_PAGES_INVALID","原稿排序参数不完整");
                placements=p.Deserialize<PrivatePagePlacement[]>(JsonSerializerOptions.Web)??[];
            }
            catch(JsonException){return Api.Error(400,"PRIVATE_PAGES_INVALID","无效的原稿排序");}
            var ct=request.HttpContext.RequestAborted;
            if(await MathTimedReceipt.IsManagedAsync(db,owner!,recordGid)&&!MathTimedReceipt.Enabled(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()))return Api.Error(503,"MATH_RECEIPT_DISABLED","数学限时收件未开放");
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var manifest=await PrivateAnswerPages.OrderAsync(db,owner!,recordGid,questionGid,
                    Api.Int(node,"baseRev",-1),Api.Int(node,"expectedPages",-1),placements,ReceiptClock(request),ct);
                await tx.CommitAsync(ct);
                return Results.Json(manifest);
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
        });
        return app;
    }

    private static async Task<(string? Owner,IResult? Error)> Authorize(HttpRequest request,QBankDbContext db)
    {
        request.HttpContext.Response.Headers.CacheControl="private, no-store";
        request.HttpContext.Response.Headers["X-Content-Type-Options"]="nosniff";
        var account=await Api.Auth(request,db,Api.Now());
        if(account is null)return(null,Api.Unauthorized());
        if(!Enabled(request))
            return(null,Api.Error(503,"FEATURE_DISABLED","私有图片作答尚未开放"));
        return(account.Id,null);
    }

    private static bool Enabled(HttpRequest request)=>
        bool.TryParse(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()["Training:EnablePrivateAnswerPages"],out var enabled)&&enabled;

    private static async Task<byte[]?> ReadBounded(HttpRequest request,CancellationToken ct)
    {
        if(request.ContentLength>PrivateAnswerImage.MaximumBytes)return null;
        using var buffer=new MemoryStream();
        var chunk=new byte[64*1024];
        while(true)
        {
            int size=await request.Body.ReadAsync(chunk.AsMemory(),ct);
            if(size==0)break;
            if(buffer.Length+size>PrivateAnswerImage.MaximumBytes)return null;
            await buffer.WriteAsync(chunk.AsMemory(0,size),ct);
        }
        return buffer.ToArray();
    }
    private static long ReceiptClock(HttpRequest request)=>(request.HttpContext.RequestServices.GetService<TimeProvider>()??TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
    private static IResult Failure(PrivatePageException error)=>Api.Error(error.Status,error.Code,error.Message);
    private static IResult Conflict()=>Api.Error(409,"PRIVATE_PAGES_CONFLICT","原稿版本已变动，请刷新后确认");
}
