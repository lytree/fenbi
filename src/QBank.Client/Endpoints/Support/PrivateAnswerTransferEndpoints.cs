using Microsoft.AspNetCore.Http.Features;
using System.Security.Cryptography;
using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class PrivateAnswerTransferEndpoints
{
    private const string Route="/v1/private-answer-transfers";
    private const string MediaType="application/zip";
    private const string ShaHeader="X-Private-Package-Sha256";
    private const string CommitmentHeader="X-Private-Transfer-Commitment";
    private const string TicketHeader="X-Private-Transfer-Preview";

    public static IEndpointRouteBuilder MapPrivateAnswerTransferEndpoints(this IEndpointRouteBuilder app)
    {
        var slots=PrivateAnswerPackageEndpoints.GetPackageSlots(app);
        var previewKey=RandomNumberGenerator.GetBytes(32);
        var usedTickets=new Dictionary<string,long>(StringComparer.Ordinal);
        app.MapGet(Route+"/status",async(HttpRequest request,QBankDbContext db)=>
        {
            PrivateHeaders(request);
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            return Results.Json(new {enabled=Enabled(request),schemaVersion=PrivateAnswerTransfer.SchemaVersion,
                archiveType=PrivateAnswerTransfer.ArchiveType,requiresPinnedSourceKey=true,requiresExplicitAccountMapping=true,
                requiresExistingFrozenRecord=true,explicitImport=true,previewTicketRequired=true,maxArchiveBytes=PrivateAnswerPackage.MaxArchiveBytes});
        });
        // Destination identities travel in JSON body, never a query-string or a filename.
        app.MapPost(Route+"/export/{recordGid}/{questionGid}",async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid)=>
        {
            var(owner,error)=await Authorize(request,db);
            if(error is not null)return error;
            var content=await Api.ReadJson(request,4*1024);
            if(content is not {ValueKind:System.Text.Json.JsonValueKind.Object} body)return Api.Error(400,"PRIVATE_TRANSFER_INVALID","需要明确选择目标中心和账号");
            var center=Api.Text(body,"targetCenterId");var target=Api.Text(body,"targetAccountId");
            var ct=request.HttpContext.RequestAborted;
            if(!await slots.WaitAsync(0,ct))return Busy();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(ct);
                await StudySync.LockOwnerAsync(db,owner!);
                var zip=await PrivateAnswerTransfer.ExportAsync(db,Config(request),owner!,recordGid,questionGid,center,target,Api.Now(),ct);
                await tx.CommitAsync(ct);
                request.HttpContext.Response.Headers[ShaHeader]=PrivateAnswerPages.Fingerprint(zip);
                return Results.File(zip,MediaType,"fenbi-private-answer-transfer-v2.zip");
            }
            catch(PrivatePageException e){return Failure(e);}
            catch(DbUpdateException){return Conflict();}
            finally{slots.Release();}
        });
        app.MapPost(Route+"/preview",(HttpRequest request,QBankDbContext db)=>Import(request,db,false,slots,previewKey,usedTickets));
        app.MapPost(Route+"/import",(HttpRequest request,QBankDbContext db)=>Import(request,db,true,slots,previewKey,usedTickets));

        // Origin is owner-only and remains readable when issuing/importing transfers is disabled.
        app.MapGet(Route+"/provenance/{recordGid}/{questionGid}",async(HttpRequest request,QBankDbContext db,string recordGid,string questionGid)=>
        {
            PrivateHeaders(request);
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var ct=request.HttpContext.RequestAborted;
            if(await PrivateAnswerPages.GetFrozenManifestAsync(db,account.Id,recordGid,questionGid,ct) is null)
                return Api.Error(404,"NOT_FOUND","没有可读的原稿来源");
            var origin=await db.PrivateAnswerTransferReceipts.AsNoTracking().Where(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&
                x.QuestionGid==questionGid).Select(x=>new{x.SourceCenterId,x.SourceAccountId,x.SourceKeyFingerprint,x.TargetCenterId,
                x.ImportedAt,x.IntroducedCommitment,x.CommitmentFingerprint}).SingleOrDefaultAsync(ct);
            return Results.Json(new {isTransferred=origin is not null,origin});
        });
        return app;
    }

    private static async Task<IResult> Import(HttpRequest request,QBankDbContext db,bool commit,SemaphoreSlim slots,byte[] previewKey,Dictionary<string,long> usedTickets)
    {
        var(owner,error)=await Authorize(request,db);
        if(error is not null)return error;
        if(request.ContentType!=MediaType)return Api.Error(415,"PRIVATE_TRANSFER_FORMAT","仅支持专用签名 ZIP 交换包");
        if(commit&&(!Confirmed(request,ShaHeader)||!Confirmed(request,CommitmentHeader)||!request.Headers.TryGetValue(TicketHeader,out var ticket)||ticket.Count!=1))
            return Api.Error(400,"PRIVATE_TRANSFER_PREVIEW_REQUIRED","请确认预检中的源/目标身份映射、承诺和交换包 SHA256");
        var ct=request.HttpContext.RequestAborted;
        if(!await slots.WaitAsync(0,ct))return Busy();
        try
        {
            if(request.ContentLength>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
            var limit=request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if(limit is not null&&!limit.IsReadOnly)limit.MaxRequestBodySize=PrivateAnswerPackage.MaxArchiveBytes;
            using var buffer=new MemoryStream();
            var chunk=new byte[64*1024];
            while(true)
            {
                var n=await request.Body.ReadAsync(chunk.AsMemory(),ct);
                if(n==0)break;
                if(buffer.Length+n>PrivateAnswerPackage.MaxArchiveBytes)return TooLarge();
                await buffer.WriteAsync(chunk.AsMemory(0,n),ct);
            }
            var parsed=await PrivateAnswerTransfer.ParseAsync(buffer.ToArray(),Config(request),owner!,Api.Now(),ct);
            if(commit&&(request.Headers[ShaHeader].ToString()!=parsed.Package.Sha256||
                request.Headers[CommitmentHeader].ToString()!=parsed.CommitmentFingerprint))
                return Api.Error(409,"PRIVATE_TRANSFER_PREVIEW_CHANGED","交换包或身份映射承诺已变化");
            var ticketValue=request.Headers[TicketHeader].ToString();
            var now=Api.Now();long ticketExpiry=0;
            if(commit&&!ValidateTicket(previewKey,owner!,parsed.Package.Sha256,parsed.CommitmentFingerprint,ticketValue,now,out ticketExpiry))
                return Api.Error(409,"PRIVATE_TRANSFER_PREVIEW_EXPIRED","预检票据无效或已过期；请重新预检");
            // The single host package slot serializes issuance/use. A consumed ticket can only return an exact
            // no-write idempotent result, never restore a page that became missing again after the first commit.
            foreach(var old in usedTickets.Where(x=>x.Value<=now).Select(x=>x.Key).ToArray())usedTickets.Remove(old);
            bool used=commit&&usedTickets.ContainsKey(ticketValue);
            if(commit&&!used&&usedTickets.Count>=1024)return Busy();
            await using var tx=await db.Database.BeginTransactionAsync(ct);
            await StudySync.LockOwnerAsync(db,owner!);
            if(commit&&ticketExpiry<=Api.Now())return Api.Error(409,"PRIVATE_TRANSFER_PREVIEW_EXPIRED","预检票据已过期；请重新预检");
            var result=await PrivateAnswerTransfer.ImportAsync(db,Config(request),owner!,parsed,commit&&!used,Api.Now(),ct);
            if(used)
            {
                if(result.IntroducesCommitment||result.RestorablePages!=0)
                    return Api.Error(409,"PRIVATE_TRANSFER_PREVIEW_EXPIRED","原稿状态再次变化，请重新预检");
            }
            else if(commit)
            {
                // Once the database commit is attempted, treat even an unknown result as consumed.
                usedTickets[ticketValue]=ticketExpiry;
                await tx.CommitAsync(ct);
            }
            else
            {
                var expires=Api.Now()+10*60_000L;
                result=result with {PreviewToken=IssueTicket(previewKey,owner!,parsed.Package.Sha256,parsed.CommitmentFingerprint,expires),PreviewExpiresAt=expires};
            }
            return Results.Json(result);
        }
        catch(PrivatePageException e){return Failure(e);}
        catch(EndOfStreamException){return Api.Error(400,"PRIVATE_TRANSFER_INVALID","交换包截断");}
        catch(BadHttpRequestException e) when(e.StatusCode==413){return TooLarge();}
        catch(DbUpdateException){return Conflict();}
        finally{slots.Release();}
    }
    // A short-lived server-issued proof of successful preview, bound to the current account, entire ZIP and
    // signed mapping commitment. Server restart invalidates tickets; no database row or client secret is stored.
    private static byte[] TicketMac(byte[] key,string owner,string sha,string commitment,long expires,string nonce)=>
        HMACSHA256.HashData(key,JsonSerializer.SerializeToUtf8Bytes(new{owner,sha,commitment,expires,nonce},JsonSerializerOptions.Web));
    internal static string IssueTicket(byte[] key,string owner,string sha,string commitment,long expires)
    {
        var nonce=Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        return expires.ToString(CultureInfo.InvariantCulture)+"."+nonce+"."+Convert.ToHexStringLower(TicketMac(key,owner,sha,commitment,expires,nonce));
    }
    internal static bool ValidateTicket(byte[] key,string owner,string sha,string commitment,string ticket,long now,out long expires)
    {
        expires=0;
        if(ticket.Length is <98 or >120)return false;
        var parts=ticket.Split('.',3);
        if(parts.Length!=3||parts[1].Length!=32||!parts[1].All(char.IsAsciiHexDigitLower)||
           parts[2].Length!=64||!parts[2].All(char.IsAsciiHexDigitLower)||
           !long.TryParse(parts[0],NumberStyles.None,CultureInfo.InvariantCulture,out expires)||expires<=now||expires>now+10*60_000L)return false;
        return CryptographicOperations.FixedTimeEquals(Convert.FromHexString(parts[2]),TicketMac(key,owner,sha,commitment,expires,parts[1]));
    }
    private static bool Confirmed(HttpRequest request,string name)=>request.Headers.TryGetValue(name,out var value)&&value.Count==1&&
        value.ToString().Length==64&&value.ToString().All(char.IsAsciiHexDigitLower);
    private static IConfiguration Config(HttpRequest request)=>request.HttpContext.RequestServices.GetRequiredService<IConfiguration>();
    private static bool Enabled(HttpRequest request)
    {
        var c=Config(request);
        return bool.TryParse(c["Training:EnablePrivateAnswerPages"],out var pages)&&pages&&
            bool.TryParse(c["Training:EnablePrivateAnswerTransfers"],out var enabled)&&enabled;
    }
    private static void PrivateHeaders(HttpRequest request)
    {
        request.HttpContext.Response.Headers.CacheControl="private, no-store";
        request.HttpContext.Response.Headers["X-Content-Type-Options"]="nosniff";
    }
    private static async Task<(string? Owner,IResult? Error)> Authorize(HttpRequest request,QBankDbContext db)
    {
        PrivateHeaders(request);
        var account=await Api.Auth(request,db,Api.Now());
        if(account is null)return(null,Api.Unauthorized());
        if(!Enabled(request))return(null,Api.Error(503,"FEATURE_DISABLED","跨中心私有原稿交换尚未启用"));
        return(account.Id,null);
    }
    private static IResult Failure(PrivatePageException e)=>Api.Error(e.Status,e.Code,e.Message);
    private static IResult Conflict()=>Api.Error(409,"PRIVATE_TRANSFER_BINDING_CONFLICT","历史冻结承诺已变更；未导入");
    private static IResult Busy()=>Api.Error(429,"PRIVATE_TRANSFER_BUSY","已有原稿交换任务，请稍后重试");
    private static IResult TooLarge()=>Api.Error(413,"PRIVATE_TRANSFER_TOO_LARGE","原稿交换包超出大小限制");
}
