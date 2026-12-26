using System.Text.Json.Nodes;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class WebStateEndpoints
{
    private static JsonObject? Parse(string? value){try{return JsonNode.Parse(value??"null") as JsonObject;}catch{return null;}}
    private static string Text(JsonObject? value,string name)=>value?[name] is JsonValue v&&v.TryGetValue<string>(out var x)?x:"";
    private static bool Flag(JsonObject? value,string name)=>value?[name] is JsonValue v&&v.TryGetValue<bool>(out var x)&&x;
    private static int Number(JsonObject? value,string name)=>value?[name] is JsonValue v&&v.TryGetValue<int>(out var x)?x:0;
    public static IEndpointRouteBuilder MapWebStateEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/web-state",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var key=request.Query["key"].ToString();var prefix=request.Query["prefix"].ToString();
            var rows=db.WebStates.AsNoTracking().Where(x=>x.AccountId==account.Id);
            if(key.Length>0)rows=rows.Where(x=>x.Key==key);
            else if(prefix.Length>0)rows=rows.Where(x=>x.Key.StartsWith(prefix));
            return Results.Json(await rows.Select(x=>new {x.Key,x.Value,x.Rev}).ToListAsync());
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
            var prefix=new[]{"learn:exam:","learn:pace:","learn:pace-submit:"}.FirstOrDefault(key.StartsWith);
            if(prefix!=null)
            {
                var sessionId=key[prefix.Length..];
                var pace=prefix=="learn:pace:"?row:await db.WebStates.SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key=="learn:pace:"+sessionId);
                var old=Parse(pace?.Value);
                var next=Parse(value.GetString());
                if(pace!=null&&old==null)return Api.Error(409,"PACE_WRITER_CHANGED","控时考试租约已失效");
                if(old!=null)
                {
                    var writer=Text(old,"writerId");
                    var version=Number(old,"takeoverVersion");
                    if(prefix=="learn:pace:"&&next==null)return Api.Error(409,"PACE_WRITER_CHANGED","不能删除控时租约");
                    if(prefix=="learn:pace:"&&!JsonNode.DeepEquals(old,next)&&
                      await db.WebStates.AsNoTracking().AnyAsync(x=>x.AccountId==account.Id&&x.Key=="learn:pace-submit:"+sessionId&&x.Value!=null))
                        return Api.Error(409,"PACE_FROZEN","交卷后不能修改控时检查点");
                    if(prefix=="learn:pace-submit:"&&row?.Value==null){
                        var draft=await db.WebStates.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key=="learn:exam:"+sessionId);
                        if(draft==null||!Flag(Parse(draft.Value),"submissionFrozen")||draft.Rev!=Number(old,"draftVersion"))
                            return Api.Error(409,"PACE_NOT_FROZEN","答题与计时快照尚未共同确认");
                    }
                    if(prefix=="learn:exam:"&&Flag(Parse(row?.Value),"submissionFrozen")&&next!=null&&!JsonNode.DeepEquals(Parse(row?.Value),next))
                        return Api.Error(409,"PACE_FROZEN","已冻结的考试草稿不可修改");
                    var supplied=prefix=="learn:pace:"?Text(next,"writerId"):prefix=="learn:exam:"?Text(next,"paceWriterId"):Text(next,"writerId");
                    var suppliedVersion=prefix=="learn:exam:"?Number(next,"paceTakeoverVersion"):Number(next,"takeoverVersion");
                    if(next==null){supplied=Api.Text(item,"writerId");suppliedVersion=Api.Int(item,"takeoverVersion",-1);}
                    if(string.IsNullOrEmpty(writer)||supplied!=writer||suppliedVersion!=version)
                        return Api.Error(409,"PACE_WRITER_CHANGED","控时考试已由其他页面接管");
                    if(prefix=="learn:pace-submit:"&&Parse(row?.Value) is JsonObject prior&&
                      (next==null||!JsonNode.DeepEquals(prior["payload"],next["payload"])||Text(prior,"gid")!=Text(next,"gid")||Text(prior,"recordCandidate")!=Text(next,"recordCandidate")))
                        return Api.Error(409,"PACE_FROZEN","已冻结控时结果不可修改");
                }
                else if(prefix=="learn:pace:"&&(next==null||string.IsNullOrEmpty(Text(next,"writerId"))||Number(next,"takeoverVersion")<0))
                    return Api.Error(400,"INVALID","控时写入者无效");
            }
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
        app.MapPost("/v1/web-state/pace-takeover",async (HttpRequest request,QBankDbContext db)=>{
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null)return Api.Unauthorized();
            var body=await Api.ReadJson(request,Api.MaxJsonBytes);
            if(body is not {ValueKind:JsonValueKind.Object} item)return Api.Error(400,"INVALID","接管格式错误");
            var id=Api.Text(item,"sessionId");
            var writer=Api.Text(item,"writerId");
            if(id.Length is 0 or >160 || writer.Length is 0 or >160)return Api.Error(400,"INVALID","接管标识错误");
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,account.Id);
            var draft=await db.WebStates.SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key=="learn:exam:"+id);
            var pace=await db.WebStates.SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key=="learn:pace:"+id);
            var journal=await db.WebStates.SingleOrDefaultAsync(x=>x.AccountId==account.Id&&x.Key=="learn:pace-submit:"+id);
            var frozen=Parse(journal?.Value);
            if(frozen!=null&&Text(frozen,"state")!="waiting")return Api.Error(409,"PACE_FROZEN","考试已交卷或正在同步，请查看成绩记录");
            var d=Parse(draft?.Value);var p=Parse(pace?.Value);
            if(d==null||p==null||draft==null||pace==null||Text(d,"sessionId")!=id||Text(p,"sessionId")!=id)
                return Api.Error(409,"STALE","原草稿或检查点缺失");
            if(draft.Rev!=Api.Int(item,"baseRev",-1)||pace.Rev!=Api.Int(item,"paceBaseRev",-1))
                return Api.Error(409,"STALE","草稿已修改，请重新读取");
            var version=checked(Number(p,"takeoverVersion")+1);
            d["paceWriterId"]=writer;d["paceTakeoverVersion"]=version;
            p["writerId"]=writer;p["takeoverVersion"]=version;p["draftVersion"]=draft.Rev+1;
            draft.Value=d.ToJsonString();draft.Rev++;
            pace.Value=p.ToJsonString();pace.Rev++;
            if(frozen!=null&&journal!=null){
                frozen["writerId"]=writer;frozen["takeoverVersion"]=version;
                journal.Value=frozen.ToJsonString();journal.Rev++;
            }
            await db.SaveChangesAsync();await tx.CommitAsync();
            return Results.Json(new {draft=new {draft.Key,draft.Value,draft.Rev},pace=new {pace.Key,pace.Value,pace.Rev}});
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
