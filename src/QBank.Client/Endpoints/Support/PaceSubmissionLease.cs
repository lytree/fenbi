using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>Caller holds the same account lock as WebStateEndpoints; validate before applying any push item.</summary>
public static class PaceSubmissionLease
{
    private static JsonElement? Parse(string? raw)
    {
        if(raw==null)return null;
        try{using var j=JsonDocument.Parse(raw);return j.RootElement.Clone();}catch(JsonException){return null;}
    }
    public static async Task<IResult?> ValidateAsync(QBankDbContext db,string ownerId,JsonElement items)
    {
        foreach(var item in items.EnumerateArray())
        {
            if(!string.Equals(Api.Text(item,"entity").Trim(),"record",StringComparison.OrdinalIgnoreCase)
               ||!item.TryGetProperty("payload",out var payload)||payload.ValueKind!=JsonValueKind.Object)continue;
            var gid=Api.Text(item,"gid");
            var session=payload.TryGetProperty("session",out var nested)&&nested.ValueKind==JsonValueKind.Object?nested:payload;
            var ids=new HashSet<string>(StringComparer.Ordinal){Api.Text(payload,"clientSessionId"),Api.Text(payload,"submissionId"),Api.Text(session,"clientSessionId")};
            var existing=await db.Records.AsNoTracking().Where(x=>x.AccountId==ownerId&&x.Gid==gid).Select(x=>x.ClientSessionId).SingleOrDefaultAsync();
            if(!string.IsNullOrEmpty(existing))ids.Add(existing);
            if(gid.StartsWith("web-web-",StringComparison.Ordinal))ids.Add("web:"+gid["web-web-".Length..]);
            ids.Remove("");
            if(ids.Count==0)continue;
            var keys=ids.Select(id=>"learn:pace:"+id).ToArray();
            var leases=await db.WebStates.AsNoTracking().Where(x=>x.AccountId==ownerId&&keys.Contains(x.Key)).ToListAsync();
            if(leases.Count==0)continue; // Ordinary and legacy non-pace records keep their protocol.
            if(leases.Count!=1||ids.Count!=1)return Api.Error(409,"PACE_WRITER_CHANGED","控时会话标识不一致");
            var pace=leases[0];
            var id=pace.Key["learn:pace:".Length..];
            if(pace.Value==null)return Api.Error(409,"PACE_WRITER_CHANGED","控时考试租约已失效");
            var lease=Parse(pace.Value);
            var writer=Api.Text(session,"paceWriterId");
            var version=Api.Int(session,"paceTakeoverVersion",-1);
            if(lease is not {ValueKind:JsonValueKind.Object} l||writer.Length==0||writer!=Api.Text(l,"writerId")||version!=Api.Int(l,"takeoverVersion",0))
                return Api.Error(409,"PACE_WRITER_CHANGED","控时考试已被接管");
            var row=await db.WebStates.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==ownerId&&x.Key=="learn:pace-submit:"+id);
            var frozen=Parse(row?.Value);
            if(frozen is not {ValueKind:JsonValueKind.Object} j||Api.Text(j,"writerId")!=writer||Api.Int(j,"takeoverVersion",-1)!=version||Api.Text(j,"recordCandidate")!=Api.Text(item,"gid"))
                return Api.Error(409,"PACE_NOT_FROZEN","控时交卷快照尚未确认");
        }
        return null;
    }
}
