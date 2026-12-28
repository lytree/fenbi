using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;

namespace QBank.Server.Grading;

/// <summary>预览仅生成一次性授权凭证；按账号、动作、全部有效输入和目标绑定，原稿不写入凭证表。</summary>
public static class AiGradingAuthorization
{
    public const long LifetimeMs = 5*60*1000;
    private static readonly string ProcessEpoch=Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    private static async Task<string> BindAsync(QBankDbContext db,string fingerprint,CancellationToken ct)=>Fingerprint(new{ProcessEpoch,Generation=await QBank.Server.Domain.StudyRestoreGeneration.LoadAsync(db,ct),fingerprint});
    public static string Fingerprint<T>(T value) =>
        Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value,JsonSerializerOptions.Web)));
    public static string? Target(AiGatewaySettings settings)
    {
        if(!Uri.TryCreate(settings.BaseUrl,UriKind.Absolute,out var uri) || uri.UserInfo.Length!=0
            || uri.Query.Length!=0 || uri.Fragment.Length!=0) return null;
        // Never send userinfo, token or query strings to a client.
        return uri.AbsoluteUri.TrimEnd('/');
    }
    public static string GatewayFingerprint(AiGatewaySettings settings) => Fingerprint(new {settings.BaseUrl,settings.Model,settings.SupportsImages});
    public static string RequestFingerprint(string accountId,string recordGid,string questionGid,int baseRev,AiGradingRequest request)
        => Fingerprint(new {accountId,recordGid,questionGid,baseRev,request});
    private static string TokenHash(string token) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    public static async Task<string?> IssueAsync(QBankDbContext db,string accountId,string scope,string fingerprint,long now,CancellationToken ct=default)
    {
        // Expire tokens without logging their values. Keep outstanding previews per owner bounded.
        await db.AiGradingGrants.Where(x=>x.AccountId==accountId && x.ExpiresAt<=now).ExecuteDeleteAsync(ct);
        if(await db.AiGradingGrants.CountAsync(x=>x.AccountId==accountId && x.ConsumedAt==0,ct)>=100) return null;
        var token=Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        db.AiGradingGrants.Add(new(){TokenHash=TokenHash(token),AccountId=accountId,Scope=scope,Fingerprint=await BindAsync(db,fingerprint,ct),ExpiresAt=now+LifetimeMs});
        await db.SaveChangesAsync(ct);
        return token;
    }

    public static async Task<bool> ConsumeAsync(QBankDbContext db,string accountId,string scope,string fingerprint,string token,long now,CancellationToken ct=default)
    {
        if(token.Length!=64 || token.Any(c=>!char.IsAsciiHexDigitLower(c))) return false;
        string hash=TokenHash(token); string bound=await BindAsync(db,fingerprint,ct);
        return await db.AiGradingGrants.Where(x=>x.TokenHash==hash && x.AccountId==accountId && x.Scope==scope &&
            x.Fingerprint==bound && x.ConsumedAt==0 && x.ExpiresAt>now)
            .ExecuteUpdateAsync(s=>s.SetProperty(x=>x.ConsumedAt,now),ct)==1;
    }
}
