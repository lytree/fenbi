using System.Data;
using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace QBank.Server.Endpoints.Sync;

/// <summary>Opt-in recovery inspection, not a sync mutation or a replacement for a local backup.</summary>
internal static class StudyControlledRecovery
{
    public static bool Enabled(HttpContext context)=>bool.TryParse(context.RequestServices.GetRequiredService<IConfiguration>()["Study:EnableControlledRecovery"],out var enabled)&&enabled;
    public static bool IsGeneration(string? value)=>value is {Length:36}&&Guid.TryParseExact(value,"D",out var id)
        &&id!=Guid.Empty&&id.ToString()==value;
    public static bool TryCursor(string? value,out long cursor)
    {
        cursor=0;return value is {Length:>0 and <=19}&&value.All(c=>c is >= '0' and <= '9')
            &&long.TryParse(value,NumberStyles.None,CultureInfo.InvariantCulture,out cursor)
            &&cursor.ToString(CultureInfo.InvariantCulture)==value;
    }
    public static Task<IDbContextTransaction> Snapshot(QBankDbContext db,CancellationToken ct)=>
        db.Database.BeginTransactionAsync(db.Database.IsNpgsql()?IsolationLevel.RepeatableRead:IsolationLevel.Serializable,ct);
    public sealed record Stamp(string? Generation,long Head);
    public static async Task<Stamp> ReadStamp(QBankDbContext db,string owner,string entity,CancellationToken ct)
    {
        var generation=await StudyRestoreGeneration.ReadAsync(db,ct);
        var head=await db.Changes.AsNoTracking().Where(c=>c.AccountId==owner&&c.Entity==entity).MaxAsync(c=>(long?)c.Seq,ct)??0;
        return new(generation,head);
    }
    public static IResult? Changed(Stamp current,string expectedGeneration,long expectedHead)
    {
        string? status=current.Generation!=expectedGeneration?"generation_changed":current.Head!=expectedHead?"head_changed":null;
        return status==null?null:Results.Json(new{status,restoreGeneration=current.Generation,headCursor=current.Head.ToString(CultureInfo.InvariantCulture)},
            Api.PushJson,statusCode:409);
    }
    public static IResult Disabled()=>Api.Error(503,"FEATURE_DISABLED","受控同步恢复尚未开放");

    public static void MapReceipt(IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/sync/recovery/receipt",async (HttpContext context,QBankDbContext db,CancellationToken ct)=>
        {
            var account=await Api.Auth(context.Request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            context.Response.Headers.CacheControl="private, no-store";
            if(!Enabled(context))return Disabled();
            var data=await Api.ReadJson(context.Request,8192);
            if(data is not {ValueKind:JsonValueKind.Object} root||root.EnumerateObject().Count()!=3||
                root.EnumerateObject().Select(p=>p.Name).Distinct(StringComparer.Ordinal).Count()!=3||
                !root.TryGetProperty("generation",out var g)||g.ValueKind!=JsonValueKind.String||
                !root.TryGetProperty("key",out var k)||k.ValueKind!=JsonValueKind.String||
                !root.TryGetProperty("requestHash",out var h)||h.ValueKind!=JsonValueKind.String)
                return Api.Error(400,"VALIDATION_FAILED","恢复收据查询参数无效");
            var generation=g.GetString()!;var key=k.GetString()!;var hash=h.GetString()!;
            if(!IsGeneration(generation)||key.Length is <1 or >200||key!=key.Trim()||
                key.Any(char.IsControl)||hash.Length!=64||hash.Any(c=>c is not (>= '0' and <= '9' or >= 'a' and <= 'f')))
                return Api.Error(400,"VALIDATION_FAILED","恢复收据查询参数无效");
            string? current;string? response=null;string status;
            await using(var snapshot=await Snapshot(db,ct))
            {
                current=await StudyRestoreGeneration.ReadAsync(db,ct);
                if(current!=generation)status="generation_changed";
                else
                {
                    var receipt=await db.StudyPushReceipts.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==account.Id&&r.Key==key,ct);
                    status=receipt==null?"missing":receipt.RequestHash!=hash?"mismatch":"matched";
                    if(status=="matched")response=receipt!.ResponseJson;
                }
                await snapshot.CommitAsync(ct);
            }
            // A real restore runs against a separate DB, but verify after read snapshot as well.
            var after=await StudyRestoreGeneration.ReadAsync(db,ct);
            if(after!=generation){current=after;status="generation_changed";response=null;}
            if(status=="matched"&&response is not null)
            {
                using var doc=JsonDocument.Parse(response);
                return Results.Json(new{status,restoreGeneration=current,response=doc.RootElement.Clone()},Api.PushJson);
            }
            return Results.Json(new{status,restoreGeneration=current},Api.PushJson);
        });
    }
}