using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QBank.Server.Contracts;

namespace QBank.Server.Domain;

/// <summary>M5 account-owned immutable vocabulary sessions, with cryptographically verified frozen material.</summary>
public static class ContrastSync
{
    public static bool Enabled(HttpContext ctx)=>bool.TryParse(
        ctx.RequestServices.GetRequiredService<IConfiguration>()["Study:EnableContrast"],out var enabled)&&enabled;
    static JsonElement Parse(string json)=>JsonSerializer.Deserialize<JsonElement>(json);
    public static Task<bool> Owns(QBankDbContext db,string owner,string gid)=>
        db.ContrastSessions.AnyAsync(r=>r.AccountId==owner&&r.Gid==gid);
    public static async Task<object?> Load(QBankDbContext db,string owner,string gid,int? rev)
    {
        var json=rev.HasValue?await db.Revisions.AsNoTracking()
            .Where(r=>r.AccountId==owner&&r.Entity==StudyContrastSessionContract.Entity&&r.Gid==gid&&r.Rev==rev)
            .Select(r=>r.PayloadJson).FirstOrDefaultAsync()
            :await db.ContrastSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Gid==gid)
                .Select(r=>r.PayloadJson).FirstOrDefaultAsync();
        return json==null?null:Parse(json);
    }
    public static async Task<PushResult> Apply(QBankDbContext db,Account account,int index,string gid,string op,
        int basis,JsonElement payload,string device,long now)
    {
        if(op!="upsert"||basis<0||!StudySessionContract.IsGid(gid))
            return SyncPush.PushRejected(index,"VALIDATION_FAILED","辨析场次标识或操作无效");
        gid=gid.ToLowerInvariant();
        if(StudyContrastSessionContract.Validate(payload) is {} field)
            return SyncPush.PushRejected(index,"VALIDATION_FAILED","辨析场次字段无效",new{field});
        var row=await db.ContrastSessions.SingleOrDefaultAsync(r=>r.AccountId==account.Id&&r.Gid==gid);
        var existing=row==null?(JsonElement?)null:Parse(row.PayloadJson);
        var decision=StudyContrastSessionContract.ClassifyMutation(basis,row?.Rev,existing,payload);
        switch(decision.Status)
        {
            case "unchanged":return SyncPush.PushApplied(index,row!.Rev,row.Seq);
            case "conflict":return SyncPush.PushConflict(index,decision.Rev,existing);
            case "rejected":return SyncPush.PushRejected(index,decision.Code??"VALIDATION_FAILED","辨析场次不能应用");
            case "create":
            {
                if(payload.TryGetProperty(StudyTransfer.ImportProvenance,out _))return SyncPush.PushRejected(index,"VALIDATION_FAILED","历史迁移来源只能由服务器登记");
                var key=await StudyContrastKeyStore.LoadAsync(db);
                if(!StudyContrastProof.VerifySession(key,account.Id,payload))
                    return SyncPush.PushRejected(index,"CONTENT_PROOF_INVALID","辨析冻结材料未由当前学习空间确认");
                row=new ContrastSessionRow{AccountId=account.Id,Gid=gid,Rev=decision.Rev,
                    FinishedAt=(long)payload.GetProperty("finishedAt").GetDecimal(),
                    Source=payload.GetProperty("source").GetString()!,
                    GroupGid=payload.GetProperty("groupGid").GetString()!.ToLowerInvariant(),
                    ContentRev=(long)payload.GetProperty("contentRev").GetDecimal(),
                    ContentHash=payload.GetProperty("contentHash").GetString()!};
                db.ContrastSessions.Add(row);
                break;
            }
            case "delete":
                row!.Rev=decision.Rev;row.DeletedAt=(long)payload.GetProperty("deletedAt").GetDecimal();
                break;
            default:throw new InvalidOperationException("Unrecognized contrast mutation decision");
        }
        row!.UpdatedAt=now;row.PayloadJson=payload.GetRawText();
        SyncPush.RecordRevision(db,account.Id,StudyContrastSessionContract.Entity,gid,row.Rev,payload,device,now);
        var change=Accounts.RecordChange(db,account.Id,StudyContrastSessionContract.Entity,gid,"upsert",row.Rev,now);
        await db.SaveChangesAsync();
        row.Seq=change.Seq;
        await db.SaveChangesAsync();
        return SyncPush.PushApplied(index,row.Rev,row.Seq);
    }

    public static async Task<IResult> List(QBankDbContext db,string owner,long? cursor,int? limit)
    {
        if(cursor<0||limit is <1 or >500)return Api.Error(400,"VALIDATION_FAILED","辨析历史分页参数无效");
        var from=cursor??0;var take=limit??200;
        var rows=await db.ContrastSessions.AsNoTracking().Where(r=>r.AccountId==owner&&r.DeletedAt==0&&r.Seq>from)
            .OrderBy(r=>r.Seq).Take(take).ToListAsync();
        return Results.Json(new{items=rows.Select(r=>new{r.Gid,r.Rev,r.UpdatedAt,payload=Parse(r.PayloadJson)}),
            nextCursor=(rows.Count>0?rows[^1].Seq:from).ToString(),hasMore=rows.Count==take},Api.PushJson);
    }

    // Project current content only when a plan actually has a contrast target. This runs before
    // the daily count snapshot transaction because the existing catalog adapter owns its read transaction.
    public static async Task<StudyContrastGroups.LearningGroup?> RecommendedGroup(QBankDbContext db,string owner)
    {
        var versions=await db.Revisions.AsNoTracking().Where(r=>r.AccountId==owner&&r.Entity==DailyPlan.Entity)
            .Select(r=>r.PayloadJson).ToListAsync();
        if(!versions.Select(Parse).Any(p=>p.GetProperty("weekdayTargets").GetProperty("contrast").GetInt32()>0||
            p.GetProperty("weekendTargets").GetProperty("contrast").GetInt32()>0))return null;
        var key=await StudyContrastKeyStore.LoadAsync(db);
        var catalog=await StudyContrastGroups.ReadLearningAsync(db,StudyContrastProof.SpaceId(key),owner);
        return catalog.Status=="ready"?catalog.Groups.Where(g=>g.Group.Members.Count>=2)
            .OrderBy(g=>g.Group.GroupGid,StringComparer.Ordinal).FirstOrDefault():null;
    }
}
