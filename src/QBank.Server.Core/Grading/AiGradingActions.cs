using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QBank.Server.Data;
using QBank.Server.Domain;

namespace QBank.Server.Grading;

/// <summary>Both editor and learner use one authorization and dispatch implementation.</summary>
public static class AiGradingActions
{
    public sealed record Prepared(string RecordGid,string QuestionGid,int BaseRev,bool IncludeMaterial,string ReportMode,
        string Fingerprint,int ImageCount=0,int MaterialCount=0,string EvidenceSource="snapshot",int[]? ImagePageOrders=null,string[]? EssayMaterialGids=null,string[]? EssayMaterialTitles=null);
    public static async Task<(Prepared? Item,string? Error)> PrepareAsync(
        QBankDbContext db,string account,string record,string question,JsonElement body,bool? batchInclude=null,string? batchMode=null,CancellationToken ct=default,bool specializedEssay=false)
    {
        if(!await db.Records.AsNoTracking().AnyAsync(r=>r.AccountId==account&&r.Gid==record,ct))return (null,"AI_NOT_FOUND");
        int rev=Api.Int(body,"baseRev");
        bool include=body.TryGetProperty("includeMaterial",out var node)?node.ValueKind==JsonValueKind.True:batchInclude??true;
        string requested=Api.Text(body,"reportMode",batchMode??"");
        if(requested.Length>0&&!AiHolisticReport.IsMode(requested)) return (null,"AI_INVALID_REQUEST");
        string mode=requested.Length>0?requested:await ResolveModeAsync(db,account,record,question,ct);
        string[]? essayMaterials=null;
        if(specializedEssay)
        {
            include=true;
            if(body.TryGetProperty("materialGids",out var selection))
            {
                if(selection.ValueKind!=JsonValueKind.Array||selection.GetArrayLength()>100||
                    selection.EnumerateArray().Any(x=>x.ValueKind!=JsonValueKind.String))return (null,"AI_INVALID_REQUEST");
                essayMaterials=selection.EnumerateArray().Select(x=>x.GetString()??"").ToArray();
            }
        }
        var (req,error)=await GradingService.PrepareAiRequestAsync(db,account,record,question,rev,include,mode,ct,specializedEssay,essayMaterials);
        if(req is null) return (null,error);
        var source=await db.RecordQuestionSnapshots.AsNoTracking().AnyAsync(s=>s.RecordGid==record&&s.QuestionGid==question,ct)?"snapshot":"current";
        return (new Prepared(record,question,rev,include,mode,AiGradingAuthorization.RequestFingerprint(account,record,question,rev,req),
            req.ImageManifest?.Pages.Count??0,req.EssayBinding?.MaterialGids.Length??(string.IsNullOrWhiteSpace(req.Material)?0:1),source,req.ImageManifest?.Pages.Select(p=>p.Order).ToArray()??[],req.EssayBinding?.MaterialGids,req.EssayBinding?.MaterialTitles),null);
    }

    public static async Task<string> ResolveModeAsync(QBankDbContext db,string account,string record,string question,CancellationToken ct)
    {
        // Account preferences are server-side WebState, shared by clients; do not infer subject from question text.
        var subject="";
        var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().FirstOrDefaultAsync(s=>s.RecordGid==record && s.QuestionGid==question,ct);
        if(snapshot is not null)
        {
            try{using var d=JsonDocument.Parse(snapshot.ContentJson);subject=Api.Text(d.RootElement,"subject");}catch(JsonException){}
        }
        if(snapshot is null)
            subject=await ContentStore.HistoricalQuestions(db,account).AsNoTracking().Where(q=>q.Gid==question).Select(q=>q.Subject).FirstOrDefaultAsync(ct)??"";
        var row=await (from r in db.Records.AsNoTracking()
                       join p in db.Papers.AsNoTracking() on r.PaperGid equals p.Gid
                       join s in db.PaperSets.AsNoTracking() on p.SetGid equals s.Gid
                       join l in db.Libraries.AsNoTracking() on s.LibraryGid equals l.Gid
                       where r.AccountId==account&&r.Gid==record&&l.AccountId==account
                       select l.Gid).FirstOrDefaultAsync(ct);
        var keys=new List<string>();
        if(!string.IsNullOrWhiteSpace(row))keys.Add("learn:grading-mode:library:"+row);
        if(!string.IsNullOrWhiteSpace(subject))keys.Add("learn:grading-mode:subject:"+subject);
        keys.Add("learn:grading-mode:global");
        var modes=await db.WebStates.AsNoTracking().Where(x=>x.AccountId==account&&keys.Contains(x.Key)).ToDictionaryAsync(x=>x.Key,x=>x.Value,ct);
        foreach(var key in keys)
        {
            if(!modes.TryGetValue(key,out var value)||value is null)continue;
            // WebState stores value as JSON text; accept raw stored mode for old hosts.
            if(AiHolisticReport.IsMode(value))return value;
            try{var str=JsonSerializer.Deserialize<string>(value);if(AiHolisticReport.IsMode(str))return str!;}catch(JsonException){}
        }
        return AiHolisticReport.DefaultMode;
    }

    public static string BatchFingerprint(AiGatewaySettings gateway,IEnumerable<Prepared> items)=>
        AiGradingAuthorization.Fingerprint(new{gateway=AiGradingAuthorization.GatewayFingerprint(gateway),items});
    public static object ItemDto(Prepared item)=>new{item.RecordGid,item.QuestionGid,item.BaseRev,item.IncludeMaterial,item.ReportMode,item.ImageCount,item.MaterialCount,item.EvidenceSource,item.ImagePageOrders,materialGids=item.EssayMaterialGids,materialTitles=item.EssayMaterialTitles};

    public static IResult Error(string? error)=>error switch
    {
        "REV_CONFLICT" or "AI_AUTHORIZATION_CHANGED"=>Api.Error(409,"REVISION_CONFLICT","答卷或批改配置发生改变，请重新预览"),
        "AI_NOT_FOUND"=>Api.Error(404,"NOT_FOUND","找不到该答卷"),
        "AI_ESSAY_SPECIALIZED_REQUIRED"=>Api.Error(409,"AI_ESSAY_SPECIALIZED_REQUIRED","该申论尝试需专用冻结配置评分入口"),
        "ESSAY_CONFIG_CONFLICT"=>Api.Error(409,"ESSAY_CONFIG_CONFLICT","申论冻结配置或材料范围不一致"),
        "AI_NOT_CONFIGURED"=>Api.Error(503,"AI_NOT_CONFIGURED","尚未配置可预览的 AI 服务"),
        "AI_ALREADY_SUGGESTED"=>Api.Error(409,"AI_ALREADY_SUGGESTED","该答卷已有有效建议，请刷新"),
        "AI_UNAVAILABLE"=>Api.Error(502,"AI_UNAVAILABLE","模型未返回有效整题建议，可人工评分"),
        "AI_IMAGES_UNSUPPORTED"=>Api.Error(400,"AI_IMAGES_UNSUPPORTED","当前模型未明确支持图片；不会只评文字，请人工评分"),
        "AI_IMAGES_INCOMPLETE"=>Api.Error(409,"AI_IMAGES_INCOMPLETE","原稿缺页、超出本次模型大小限制或版本不一致，请核对原稿或人工评分"),
        "AI_IMAGE_UNREADABLE"=>Api.Error(422,"AI_IMAGE_UNREADABLE","模型无法辨认完整原稿，请核对原图后人工评分或重新确认重试"),
        "AI_IMAGE_REQUEST_REJECTED"=>Api.Error(502,"AI_IMAGE_REQUEST_REJECTED","模型未接受完整图片请求，不会降级文字"),
        "AI_TIMEOUT"=>Api.Error(504,"AI_TIMEOUT","批改响应超时，请先查询任务状态，不能自动重发"),
        "AI_RESPONSE_INVALID"=>Api.Error(502,"AI_RESPONSE_INVALID","模型反馈格式或建议分不合法，可直接人工评分"),
        "AI_UPSTREAM_ERROR"=>Api.Error(502,"AI_UPSTREAM_ERROR","模型服务请求失败，请先查询任务状态"),
        "AI_RATE_LIMITED"=>Api.Error(429,"AI_RATE_LIMITED","模型服务请求受限，请稍后重新确认重试"),
        "AI_INPUT_TOO_LARGE"=>Api.Error(400,"AI_INPUT_TOO_LARGE","完整作答超出本次模型大小限制，不会截断原稿"),
        "AI_AUTHORIZATION_REQUIRED"=>Api.Error(409,"AI_AUTHORIZATION_REQUIRED","请先预览并确认本次批改，重试须重新确认"),
        _=>Api.Error(400,error??"AI_INVALID_REQUEST","当前答卷无法批改，请核对作答并人工评分"),
    };

    public static async Task<IResult> SingleAsync(HttpRequest http,QBankDbContext db,string record,string question,bool preview,bool specializedEssay=false)
    {
        var ct=http.HttpContext.RequestAborted;var now=Api.Now();
        var account=await Api.Auth(http,db,now);
        if(account is null)return Api.Unauthorized();
        http.HttpContext.Response.Headers.CacheControl="no-store";
        if(specializedEssay){var config=http.HttpContext.RequestServices.GetRequiredService<IConfiguration>(); if(!EssayAttemptSubmission.Enabled(config)||!config.GetValue<bool>("Training:EnableEssayGradingPreview"))return Api.Error(503,"ESSAY_GRADING_DISABLED","申论专用复核预览尚未开放");}
        var body=await Api.ReadJson(http,64*1024);
        if(body is null)return Api.Error(400,"BAD_JSON","请求不是合法 JSON");
        var gateway=AiGatewaySettings.LoadGrading(http.HttpContext.RequestServices.GetRequiredService<IConfiguration>());
        if(gateway is null||AiGradingAuthorization.Target(gateway) is not { } target)return Error("AI_NOT_CONFIGURED");
        var (item,error)=await PrepareAsync(db,account.Id,record,question,body.Value,ct:ct,specializedEssay:specializedEssay);
        if(item is null)return Error(error);
        if(item.ImageCount>0&&!gateway.SupportsImages)return Error("AI_IMAGES_UNSUPPORTED");
        var fingerprint=BatchFingerprint(gateway,[item]);
        string scope=specializedEssay?"essay-grading":"record-grading";
        if(preview)
        {
            var token=await AiGradingAuthorization.IssueAsync(db,account.Id,scope,fingerprint,now,ct);
            if(token is null)return Api.Error(429,"AI_PREVIEW_LIMIT","请稍后重新预览");
            return Results.Json(new{previewToken=token,targetService=target,model=gateway.Model,reportMode=item.ReportMode,
                recordGid=record,questionGid=question,baseRev=item.BaseRev,includeMaterial=item.IncludeMaterial,imageCount=item.ImageCount,materialCount=item.MaterialCount,evidenceSource=item.EvidenceSource,imagePageOrders=item.ImagePageOrders,
                materialGids=item.EssayMaterialGids,materialTitles=item.EssayMaterialTitles,expiresAt=now+AiGradingAuthorization.LifetimeMs},JsonSerializerOptions.Web);
        }
        // Both synchronous single-item calls and worker-owned batch calls share the active-job uniqueness guard.
        var tokenText=Api.Text(body.Value,"previewToken");
        var jobId=AiGradingAuthorization.Fingerprint(new{account=account.Id,scope,tokenText});
        var job=new QBank.Server.Data.Entities.AiGradingJobItem
        {
            Id=Guid.NewGuid().ToString("N"),JobId=jobId,AccountId=account.Id,RecordGid=record,QuestionGid=question,
            BaseRev=item.BaseRev,IncludeMaterial=item.IncludeMaterial?1:0,ReportMode=item.ReportMode,
            AuthorizedFingerprint=item.Fingerprint,GatewayFingerprint=AiGradingAuthorization.GatewayFingerprint(gateway),
            SpecializedEssay=specializedEssay?1:0,EssayMaterialGidsJson=JsonSerializer.Serialize(item.EssayMaterialGids??[]),
            State="running",Attempts=1,CreatedAt=now,UpdatedAt=now
        };
        await using(var tx=await db.Database.BeginTransactionAsync(ct))
        {
            if(!await AiGradingAuthorization.ConsumeAsync(db,account.Id,scope,fingerprint,tokenText,now,ct))
                return Error("AI_AUTHORIZATION_REQUIRED");
            db.AiGradingJobItems.Add(job);
            try{await db.SaveChangesAsync(ct);await tx.CommitAsync(ct);}
            catch(DbUpdateException){return Api.Error(409,"AI_JOB_CONFLICT","该题已有进行中的批改，请刷新任务");}
        }
        string? fail="AI_JOB_FAILED";
        try
        {
            // Use the captured verified destination and the configured transport; never reload a new gateway.
            using var client=http.HttpContext.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient("grading-ai");
            var grader=new QBank.Server.Endpoints.Support.OpenAiCompatibleGrader(client,gateway.BaseUrl,gateway.Model,gateway.ApiKey,gateway.SupportsImages);
            var (answer,dispatchError)=await GradingService.SuggestAiAsync(db,account.Id,record,question,item.BaseRev,grader,account.Id,now,ct,
                item.IncludeMaterial,item.ReportMode,item.Fingerprint,specializedEssay,item.EssayMaterialGids);
            fail=dispatchError;
            return dispatchError is not null?Error(dispatchError):Results.Json(new{answer=RecordStore.ToDto(answer!)},JsonSerializerOptions.Web);
        }
        finally
        {
            db.ChangeTracker.Clear();
            // A lost client response does not auto-resend; status is queryable from persistent jobs.
            await db.AiGradingJobItems.Where(x=>x.Id==job.Id&&x.State=="running").ExecuteUpdateAsync(u=>u
                .SetProperty(x=>x.State,fail==null?"success":"failed")
                .SetProperty(x=>x.ErrorCode,fail==null?"":fail.All(c=>char.IsAsciiLetterOrDigit(c)||c=='_')?fail:"AI_JOB_FAILED")
                .SetProperty(x=>x.UpdatedAt,Api.Now()),CancellationToken.None);
        }
    }
}
