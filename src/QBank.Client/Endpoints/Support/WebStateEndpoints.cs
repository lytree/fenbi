using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class WebStateEndpoints
{
    public static IEndpointRouteBuilder MapWebStateEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/web-state",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            return Results.Json(await db.WebStates.AsNoTracking().Where(x=>x.AccountId==account.Id)
                .Select(x=>new {x.Key,x.Value,x.Rev}).ToListAsync());
        });
        app.MapPost("/v1/web-state",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var body=await Api.ReadJson(request,Api.MaxJsonBytes);
            if(body is not {ValueKind:JsonValueKind.Object} item ||
                !item.TryGetProperty("value",out var value) || value.ValueKind is not (JsonValueKind.String or JsonValueKind.Null))
                return Api.Error(400,"INVALID","暂存内容格式错误");
            var key=Api.Text(item,"key");
            var rev=Api.Int(item,"baseRev",-1);
            if(key.Length is 0 or > 1024 || rev<0)return Api.Error(400,"INVALID","缺少键或版本");
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,account.Id);
            var row=await db.WebStates.SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key==key);
            if(row==null){
                if(rev!=0)return Api.Error(409,"STALE","数据已变化，请刷新");
                row=new WebState{AccountId=account.Id,Key=key};
                db.WebStates.Add(row);
            }else if(row.Rev!=rev && row.Value!=value.GetString()){
                return Api.Error(409,"STALE","其他页面已修改，保留当前草稿，请核对版本");
            }
            if(row.Rev==0 || row.Value!=value.GetString()){
                row.Value=value.GetString();
                row.Rev++;
                await db.SaveChangesAsync();
            }
            await tx.CommitAsync();
            return Results.Json(new {row.Rev});
        });
        app.MapGet("/v1/study/calculations",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var rows=await db.CalcSessions.AsNoTracking().Where(s=>s.AccountId==account.Id && s.DeletedAt==0)
                .OrderByDescending(s=>s.FinishedAt).ToListAsync();
            return Results.Json(rows.Select(r=>new {r.Gid,r.Rev,r.UpdatedAt,state="synced",payload=JsonSerializer.Deserialize<JsonElement>(r.PayloadJson)}));
        });
        return app;
    }
}
