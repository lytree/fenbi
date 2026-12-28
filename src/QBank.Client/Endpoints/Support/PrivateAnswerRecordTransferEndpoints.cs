using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using System.Security.Cryptography;

namespace QBank.Server.Endpoints.Support;

public static class PrivateAnswerRecordTransferEndpoints
{
    private const string Route="/v1/private-record-transfers";
    private const string MediaType="application/zip";
    private const string ShaHeader="X-Private-Package-Sha256";
    private const string CommitmentHeader="X-Private-Transfer-Commitment";
    private const string TicketHeader="X-Private-Transfer-Preview";
    public static IEndpointRouteBuilder MapPrivateAnswerRecordTransferEndpoints(this IEndpointRouteBuilder app)
    {
        MapVersion(app,false);
        MapVersion(app,true);
        return app;
    }
    private static void MapVersion(IEndpointRouteBuilder app,bool mixed)
    {
        var route=mixed?"/v1/private-mixed-record-transfers":Route;
        var version=mixed?PrivateAnswerRecordTransfer.MixedSchemaVersion:PrivateAnswerRecordTransfer.SchemaVersion;
        var slots=PrivateAnswerPackageEndpoints.GetPackageSlots(app);
        var key=RandomNumberGenerator.GetBytes(32);
        var used=new Dictionary<string,long>(StringComparer.Ordinal);
        app.MapGet(route+"/status",async(HttpRequest request,QBankDbContext db)=>
        {
            PrivateHeaders(request);
            if(await Api.Auth(request,db,Api.Now()) is null)return Api.Unauthorized();
            return Results.Json(new {enabled=Enabled(request,mixed),schemaVersion=version,
                archiveType=PrivateAnswerRecordTransfer.ArchiveTypeFor(version),maxQuestions=PrivateAnswerRecordTransfer.MaxQuestions,
                maxArchiveBytes=PrivateAnswerPackage.MaxArchiveBytes,requiresPinnedSourceKey=true,requiresExplicitAccountMapping=true,
                requiresExactExistingPaper=true,requiresCompletePages=true,ordinaryUntimedSubjectiveOnly=!mixed,ordinaryUntimedMixedOnly=mixed,
                supportedQuestionTypes=mixed?new[]{"subjective","single","multi","judge","truefalse"}:new[]{"subjective"},requiresServerGradeEvidence=mixed,
                supportsAndroidAuthoritativeSource=Enabled(request,mixed)&&PrivateAnswerRecordTransfer.AndroidAuthoritativeEnabled(Config(request)),
                supportsTimedOrdinary=false,timedOrdinaryUnavailableReason="SERVER_DEADLINE_EVIDENCE_UNAVAILABLE",
                supportsManagedEssay=false,supportsMedia=false,supportsRubric=false,supportsAiSuggestion=false,
                createsNewCompleteRecordOnly=true,previewTicketRequired=true});
        });
        app.MapPost(route+"/export/{recordGid}",async(HttpRequest request,QBankDbContext db,string recordGid)=>
        {
            var(owner,error)=await Authorize(request,db,mixed);if(error is not null)return error;
            var json=await Api.ReadJson(request,4096);
            if(json is not {ValueKind:System.Text.Json.JsonValueKind.Object} body)return Api.Error(400,"PRIVATE_RECORD_TRANSFER_INVALID","请选择目标中心和账号");
            var targetCenter=Api.Text(body,"targetCenterId");var targetAccount=Api.Text(body,"targetAccountId");
            var ct=request.HttpContext.RequestAborted;
            if(!await slots.WaitAsync(0,ct))return Busy();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var zip=await PrivateAnswerRecordTransfer.ExportAsync(db,Config(request),owner!,recordGid,targetCenter,targetAccount,Api.Now(),ct,version);
                await tx.CommitAsync(ct);
                request.HttpContext.Response.Headers[ShaHeader]=PrivateAnswerPages.Fingerprint(zip);
                return Results.File(zip,MediaType,mixed?"fenbi-private-mixed-record-transfer-v4.zip":"fenbi-private-record-transfer-v3.zip");
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
            finally{slots.Release();}
        });
        app.MapPost(route+"/preview",(HttpRequest request,QBankDbContext db)=>Import(request,db,false,slots,key,used,mixed,version));
        app.MapPost(route+"/import",(HttpRequest request,QBankDbContext db)=>Import(request,db,true,slots,key,used,mixed,version));
    }
    private static async Task<IResult> Import(HttpRequest request,QBankDbContext db,bool commit,SemaphoreSlim slots,byte[] key,Dictionary<string,long> used,bool mixed,int version)
    {
        var(owner,error)=await Authorize(request,db,mixed);if(error is not null)return error;
        if(request.ContentType!=MediaType)return Api.Error(415,"PRIVATE_RECORD_TRANSFER_FORMAT","仅支持专用完整答卷 ZIP");
        if(commit&&(!Confirmed(request,ShaHeader)||!Confirmed(request,CommitmentHeader)||
            !request.Headers.TryGetValue(TicketHeader,out var ticket)||ticket.Count!=1))
            return Api.Error(400,"PRIVATE_RECORD_TRANSFER_PREVIEW_REQUIRED","必须先预检并确认账号映射、整包和冻结承诺");
        var ct=request.HttpContext.RequestAborted;
        if(!await slots.WaitAsync(0,ct))return Busy();
        try
        {
            if(request.ContentLength>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
            var limit=request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if(limit is not null&&!limit.IsReadOnly)limit.MaxRequestBodySize=PrivateAnswerPackage.MaxArchiveBytes;
            using var buffer=new MemoryStream();var chunk=new byte[64*1024];
            while(true)
            {
                var n=await request.Body.ReadAsync(chunk.AsMemory(),ct);if(n==0)break;
                if(buffer.Length+n>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
                await buffer.WriteAsync(chunk.AsMemory(0,n),ct);
            }
            var parsed=await PrivateAnswerRecordTransfer.ParseAsync(buffer.ToArray(),Config(request),owner!,Api.Now(),ct,version);
            if(commit&&(request.Headers[ShaHeader].ToString()!=parsed.Package.Sha256||request.Headers[CommitmentHeader].ToString()!=parsed.CommitmentFingerprint))
                return Api.Error(409,"PRIVATE_RECORD_TRANSFER_PREVIEW_CHANGED","完整包或冻结承诺变化");
            var token=request.Headers[TicketHeader].ToString();var now=Api.Now();long expiry=0;
            if(commit&&!PrivateAnswerTransferEndpoints.ValidateTicket(key,owner!,parsed.Package.Sha256,parsed.CommitmentFingerprint,token,now,out expiry))
                return Api.Error(409,"PRIVATE_RECORD_TRANSFER_PREVIEW_EXPIRED","预检票据失效，请重新预检");
            foreach(var old in used.Where(x=>x.Value<=now).Select(x=>x.Key).ToArray())used.Remove(old);
            var replay=commit&&used.ContainsKey(token);
            if(commit&&!replay&&used.Count>=1024)return Busy();
            await using var tx=await db.Database.BeginTransactionAsync(ct);
            await StudySync.LockOwnerAsync(db,owner!);
            if(commit&&expiry<=Api.Now())return Api.Error(409,"PRIVATE_RECORD_TRANSFER_PREVIEW_EXPIRED","预检票据已过期");
            var result=await PrivateAnswerRecordTransfer.ImportAsync(db,Config(request),owner!,parsed,commit&&!replay,Api.Now(),ct);
            if(replay)
            {
                if(!result.AlreadyImported)return Api.Error(409,"PRIVATE_RECORD_TRANSFER_PREVIEW_EXPIRED","记录状态变化，请重新预检");
            }
            else if(commit)
            {
                used[token]=expiry;
                await tx.CommitAsync(ct);
            }
            else
            {
                var expires=Api.Now()+10*60_000L;
                result=result with {PreviewToken=PrivateAnswerTransferEndpoints.IssueTicket(key,owner!,parsed.Package.Sha256,parsed.CommitmentFingerprint,expires),PreviewExpiresAt=expires};
            }
            return Results.Json(result);
        }
        catch(PrivatePageException e){return Failure(e);}
        catch(EndOfStreamException){return Api.Error(400,"PRIVATE_RECORD_TRANSFER_INVALID","完整答卷包截断");}
        catch(BadHttpRequestException e) when(e.StatusCode==413){return TooLarge();}
        catch(DbUpdateException){return Conflict();}
        finally{slots.Release();}
    }
    private static IConfiguration Config(HttpRequest request)=>request.HttpContext.RequestServices.GetRequiredService<IConfiguration>();
    private static bool Enabled(HttpRequest request,bool mixed)
    {
        var c=Config(request);
        return bool.TryParse(c["Training:EnablePrivateAnswerPages"],out var pages)&&pages&&
            bool.TryParse(c["Training:EnablePrivateAnswerTransfers"],out var transfer)&&transfer&&
            bool.TryParse(c[mixed?"Training:EnablePrivateMixedRecordTransfers":"Training:EnablePrivateRecordTransfers"],out var enabled)&&enabled;
    }
    private static void PrivateHeaders(HttpRequest request)
    {
        request.HttpContext.Response.Headers.CacheControl="private, no-store";
        request.HttpContext.Response.Headers["X-Content-Type-Options"]="nosniff";
    }
    private static async Task<(string? Owner,IResult? Error)> Authorize(HttpRequest request,QBankDbContext db,bool mixed)
    {
        PrivateHeaders(request);var account=await Api.Auth(request,db,Api.Now());
        if(account is null)return(null,Api.Unauthorized());
        if(!Enabled(request,mixed))return(null,Api.Error(503,"FEATURE_DISABLED","完整签名答卷联合迁移尚未启用"));
        return(account.Id,null);
    }
    private static bool Confirmed(HttpRequest request,string name)=>request.Headers.TryGetValue(name,out var value)&&value.Count==1&&
        value.ToString().Length==64&&value.ToString().All(char.IsAsciiHexDigitLower);
    private static IResult Failure(PrivatePageException e)=>Api.Error(e.Status,e.Code,e.Message);
    private static IResult Conflict()=>Api.Error(409,"PRIVATE_RECORD_TRANSFER_CONFLICT","目标记录发生冲突；未导入");
    private static IResult Busy()=>Api.Error(429,"PRIVATE_RECORD_TRANSFER_BUSY","已有原稿交换任务，请稍后重试");
    private static IResult TooLarge()=>Api.Error(413,"PRIVATE_RECORD_TRANSFER_TOO_LARGE","完整答卷交换包超限");
}
