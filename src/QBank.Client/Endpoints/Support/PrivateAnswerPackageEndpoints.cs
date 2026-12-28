using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class PrivateAnswerPackageEndpoints
{
    private const string Route="/v1/private-answer-packages";
    private const string MediaType="application/zip";
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<IServiceProvider,SemaphoreSlim> PackageSlotsByHost=new();
    internal static SemaphoreSlim GetPackageSlots(IEndpointRouteBuilder app)=>PackageSlotsByHost.GetValue(app.ServiceProvider,_=>new(1,1));

    public static IEndpointRouteBuilder MapPrivateAnswerPackageEndpoints(this IEndpointRouteBuilder app)
    {
        var slots=GetPackageSlots(app);
        app.MapGet(Route+"/status",async(HttpRequest request,QBankDbContext db)=>
        {
            PrivateHeaders(request);
            if(await Api.Auth(request,db,Api.Now()) is null)return Api.Unauthorized();
            return Results.Json(new{enabled=Enabled(request),schemaVersion=PrivateAnswerPackage.SchemaVersion,
                archiveType=PrivateAnswerPackage.ArchiveType,maxArchiveBytes=PrivateAnswerPackage.MaxArchiveBytes,
                requiresExistingFrozenCommitment=true,requiresSameAccountId=true,explicitImport=true});
        });
        app.MapPost(Route+"/export/{recordGid}/{questionGid}",async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid)=>
        {
            var (owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            var ct=request.HttpContext.RequestAborted;
            if(!await slots.WaitAsync(0,ct))return Busy();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var bytes=await PrivateAnswerPackage.ExportAsync(db,owner!,recordGid,questionGid,ct);
                await tx.CommitAsync(ct);
                request.HttpContext.Response.Headers["X-Private-Package-Sha256"]=PrivateAnswerPages.Fingerprint(bytes);
                return Results.File(bytes,MediaType,"fenbi-private-answer-pages-v1.zip");
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
            finally{slots.Release();}
        });
        app.MapPost(Route+"/preview",(HttpRequest request,QBankDbContext db)=>Import(request,db,false,slots));
        app.MapPost(Route+"/import",(HttpRequest request,QBankDbContext db)=>Import(request,db,true,slots));
        return app;
    }

    private static async Task<IResult> Import(HttpRequest request,QBankDbContext db,bool commit,SemaphoreSlim slots)
    {
        var (owner,error)=await Authorize(request,db);
        if(error is not null)return error;
        var ct=request.HttpContext.RequestAborted;
        if(request.ContentType!=MediaType)return Api.Error(415,"PRIVATE_PACKAGE_FORMAT","仅接收专用 ZIP 交换包");
        if(commit&&(!request.Headers.TryGetValue("X-Private-Package-Sha256",out var sha)||sha.Count!=1||
            sha.ToString().Length!=64||!sha.ToString().All(char.IsAsciiHexDigitLower)))
            return Api.Error(400,"PRIVATE_PACKAGE_PREVIEW_REQUIRED","导入需要明确确认预检的包 SHA256");
        if(!await slots.WaitAsync(0,ct))return Busy();
        try
        {
            if(request.ContentLength>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
            var limit=request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if(limit is not null&&!limit.IsReadOnly)limit.MaxRequestBodySize=PrivateAnswerPackage.MaxArchiveBytes;
            using var output=new MemoryStream();
            var chunk=new byte[64*1024];
            while(true)
            {
                var n=await request.Body.ReadAsync(chunk.AsMemory(),ct);
                if(n==0)break;
                if(output.Length+n>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
                await output.WriteAsync(chunk.AsMemory(0,n),ct);
            }
            var bytes=output.ToArray();
            var parsed=await PrivateAnswerPackage.ParseAsync(bytes,owner!,ct);
            if(commit&&request.Headers["X-Private-Package-Sha256"].ToString()!=parsed.Sha256)
                return Api.Error(409,"PRIVATE_PACKAGE_PREVIEW_CHANGED","交换包与预检确认内容不同");
            await using var tx=await db.Database.BeginTransactionAsync(ct);
            await StudySync.LockOwnerAsync(db,owner!);
            var result=await PrivateAnswerPackage.RestoreAsync(db,owner!,parsed,commit,ct);
            if(commit)await tx.CommitAsync(ct);
            return Results.Json(result);
        }
        catch(PrivatePageException e){return Failure(e);}
        catch(EndOfStreamException){return Api.Error(400,"PRIVATE_PACKAGE_INVALID","交换包截断");}
        catch(BadHttpRequestException e) when(e.StatusCode==413){return TooLarge();}
        catch(DbUpdateException){return Conflict();}
        finally{slots.Release();}
    }
    private static void PrivateHeaders(HttpRequest request)
    {
        request.HttpContext.Response.Headers.CacheControl="private, no-store";
        request.HttpContext.Response.Headers["X-Content-Type-Options"]="nosniff";
    }
    private static bool Enabled(HttpRequest request)
    {
        var config=request.HttpContext.RequestServices.GetRequiredService<IConfiguration>();
        return bool.TryParse(config["Training:EnablePrivateAnswerPackages"],out var package)&&package&&
            bool.TryParse(config["Training:EnablePrivateAnswerPages"],out var pages)&&pages;
    }
    private static async Task<(string? Owner,IResult? Error)> Authorize(HttpRequest request,QBankDbContext db)
    {
        PrivateHeaders(request);
        var account=await Api.Auth(request,db,Api.Now());
        if(account is null)return(null,Api.Unauthorized());
        if(!Enabled(request))return(null,Api.Error(503,"FEATURE_DISABLED","专用私有原稿交换包尚未启用"));
        return(account.Id,null);
    }
    private static IResult Failure(PrivatePageException e)=>Api.Error(e.Status,e.Code,e.Message);
    private static IResult Conflict()=>Api.Error(409,"PRIVATE_PACKAGE_BINDING_CONFLICT","冻结记录已变动；未进行恢复");
    private static IResult Busy()=>Api.Error(429,"PRIVATE_PACKAGE_BUSY","已有私有原稿交换任务，请稍后重试");
    private static IResult TooLarge()=>Api.Error(413,"PRIVATE_PACKAGE_TOO_LARGE","私有原稿交换包超出大小限制");
}
