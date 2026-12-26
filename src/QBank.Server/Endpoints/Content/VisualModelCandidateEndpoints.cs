using System.Data;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Content;

/// <summary>Independent local model candidate dispatch. No grading provider fallback; no scene writes or publication.</summary>
public static class VisualModelCandidateEndpoints
{
    public const string HttpClientName="visual-model";
    private const string Route="/v1/editor/questions/{gid}/scene/model";
    private const string Scope="visual-model-candidate-v1";
    private sealed record Gateway(Uri Endpoint,string Model,string Key);
    private sealed record Binding(string Gid,int Rev,string Fingerprint);

    public static IEndpointRouteBuilder MapVisualModelCandidateEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet(Route+"/info",async(HttpContext ctx,QBankDbContext db,string gid,IConfiguration c)=>
        {
            ctx.Response.Headers.CacheControl="private, no-store";
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(Settings(c) is not { } gateway)return Disabled();
            var bound=await Bound(db,owner.Id,gid);if(bound is null)return Missing();
            return Results.Json(new{schemaVersion=1,questionGid=bound.Gid,questionRev=bound.Rev,questionFingerprint=bound.Fingerprint,
                endpoint=gateway.Endpoint.AbsoluteUri,model=gateway.Model,syntheticOnly=true,questionContentIncluded=false,candidateOnly=true,publishAllowed=false},JsonSerializerOptions.Web);
        });
        app.MapPost(Route+"/preview",async(HttpContext ctx,QBankDbContext db,string gid,IConfiguration c)=>
        {
            ctx.Response.Headers.CacheControl="private, no-store";
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(Settings(c) is not { } gateway)return Disabled();
            var body=await Api.ReadJson(ctx.Request,VisualModelCandidateContract.MaxInputBytes);
            if(body is not { } node||VisualModelCandidateContract.ParseParameters(node,false,out _) is not { } p)return Bad();
            var bound=await Bound(db,owner.Id,gid);if(bound is null)return Missing();
            if(bound.Rev!=p.QuestionRev)return Version();
            var fingerprint=Fingerprint(owner.Id,bound,p,gateway);
            var grant=await AiGradingAuthorization.IssueAsync(db,owner.Id,Scope,fingerprint,Api.Now(),ctx.RequestAborted);
            if(grant is null)return Api.Error(429,"MODEL_PREVIEW_LIMIT","未使用的授权过多，请稍后重试");
            return Results.Json(new {schemaVersion=1,questionGid=bound.Gid,questionRev=bound.Rev,questionFingerprint=bound.Fingerprint,
                solidKind=p.SolidKind,scale=p.Scale,endpoint=gateway.Endpoint.AbsoluteUri,model=gateway.Model,authorizationToken=grant,
                expiresInMs=AiGradingAuthorization.LifetimeMs,scope=Scope,syntheticOnly=true,questionContentIncluded=false,
                candidateOnly=true,publishAllowed=false},JsonSerializerOptions.Web);
        });

        app.MapPost(Route+"/dispatch",async(HttpContext ctx,QBankDbContext db,string gid,IConfiguration c,IHttpClientFactory factory)=>
        {
            ctx.Response.Headers.CacheControl="private, no-store";
            var owner=await Api.Auth(ctx.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
            if(Settings(c) is not { } gateway)return Disabled();
            var body=await Api.ReadJson(ctx.Request,VisualModelCandidateContract.MaxInputBytes);
            if(body is not { } node||VisualModelCandidateContract.ParseParameters(node,true,out var token) is not { } p)return Bad();
            Binding bound;
            // Consume before any I/O. Unknown model failure does not grant a retry and never writes a scene.
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable,ctx.RequestAborted);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await Bound(db,owner.Id,gid);if(q is null)return Missing();bound=q;
                if(bound.Rev!=p.QuestionRev)return Version();
                if(!await AiGradingAuthorization.ConsumeAsync(db,owner.Id,Scope,Fingerprint(owner.Id,bound,p,gateway),token,Api.Now(),ctx.RequestAborted))
                    return Api.Error(409,"MODEL_AUTHORIZATION_INVALID","授权范围、版本或模型改变，或授权已使用");
                await tx.CommitAsync(ctx.RequestAborted);
            }
            catch(Exception e) when(e is DbUpdateException or Npgsql.PostgresException{SqlState:"40001" or "40P01" or "23505"} or Microsoft.Data.Sqlite.SqliteException{SqliteErrorCode:5 or 6}){return Version();}
            var mesh=await Generate(factory,gateway,p,ctx.RequestAborted);
            if(mesh is null)return Api.Error(502,"MODEL_CANDIDATE_INVALID","本地模型未返回可用几何候选，不会自动重试");
            // Do not return a candidate under a question or model version that changed during dispatch.
            var current=await Bound(db,owner.Id,gid);
            if(current!=bound||Settings(c)!=gateway)return Version();
            return Results.Json(new {schemaVersion=1,kind="static-mesh-candidate",questionGid=bound.Gid,questionRev=bound.Rev,
                questionFingerprint=bound.Fingerprint,solidKind=p.SolidKind,scale=p.Scale,candidateOnly=true,publishAllowed=false,
                requiresHumanReview=true,source="local-visual-model",mesh},JsonSerializerOptions.Web);
        });
        return app;
    }

    private static Gateway? Settings(IConfiguration c)
    {
        if(!c.GetValue<bool>("Training:EnableVisualModelCandidates"))return null;
        var endpoint=(c["Training:VisualModel:Endpoint"]??"").Trim();
        var model=(c["Training:VisualModel:Model"]??"").Trim();
        var key=c["Training:VisualModel:ApiKey"]??"";
        // Literal IPv4 loopback only. No domain resolution, redirects, proxies or default provider inference.
        if(!endpoint.StartsWith("http://127.0.0.1:",StringComparison.Ordinal)||!Uri.TryCreate(endpoint,UriKind.Absolute,out var uri)||uri.Scheme!="http"||uri.Host!="127.0.0.1"||
           uri.UserInfo.Length!=0||uri.Query.Length!=0||uri.Fragment.Length!=0||
           uri.AbsolutePath is not ("/v1/chat/completions" or "/chat/completions")||uri.Port<1024||
           model.Length is <1 or >100||model.Any(ch=>!(char.IsAsciiLetterOrDigit(ch)||"_.:/-".Contains(ch)))||
           key.Length>512||key.Any(ch=>char.IsControl(ch)))return null;
        return new(uri,model,key);
    }
    private static async Task<Binding?> Bound(QBankDbContext db,string owner,string gid)
    {
        var q=await db.Questions.AsNoTracking().Where(q=>q.Gid==gid&&db.Papers.Any(p=>p.Gid==q.PaperGid&&db.PaperSets.Any(s=>s.Gid==p.SetGid&&db.Libraries.Any(l=>l.Gid==s.LibraryGid&&l.AccountId==owner)))).FirstOrDefaultAsync();
        return q is null||q.Disabled!=0?null:new(q.Gid,q.Rev,LessonScripts.QuestionFingerprint(q));
    }
    private static string Fingerprint(string owner,Binding bound,VisualModelCandidateContract.Parameters p,Gateway g)=>
        AiGradingAuthorization.Fingerprint(new{owner,bound,p,target=g.Endpoint.AbsoluteUri,g.Model,keyHash=ContentVersioning.Sha256(g.Key),scope=Scope});
    private static async Task<VisualModelCandidateContract.Mesh?> Generate(IHttpClientFactory factory,Gateway gateway,VisualModelCandidateContract.Parameters p,CancellationToken ct)
    {
        try
        {
            using var deadline=CancellationTokenSource.CreateLinkedTokenSource(ct);deadline.CancelAfter(TimeSpan.FromSeconds(20));
            using var http=factory.CreateClient(HttpClientName);
            using var request=new HttpRequestMessage(HttpMethod.Post,gateway.Endpoint);
            if(gateway.Key.Length!=0)request.Headers.Authorization=new AuthenticationHeaderValue("Bearer",gateway.Key);
            // Explicitly construct synthetic input. No question stem, answer, material, IDs or account are sent.
            var json=JsonSerializer.Serialize(new {model=gateway.Model,stream=false,temperature=0,max_tokens=4096,messages=new[]{
                new{role="system",content="Return JSON only: vertices (finite xyz arrays) and triangles (zero-based index triples). Synthetic static geometry; no URLs, assets, scripts, markdown or other fields."},
                new{role="user",content=JsonSerializer.Serialize(new{solidKind=p.SolidKind,scale=p.Scale},JsonSerializerOptions.Web)}
            }},JsonSerializerOptions.Web);
            request.Content=new StringContent(json,Encoding.UTF8,"application/json");
            using var response=await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,deadline.Token);
            if(!response.IsSuccessStatusCode||response.Content.Headers.ContentLength>VisualModelCandidateContract.MaxOutputBytes||
                response.Content.Headers.ContentType?.MediaType!="application/json")return null;
            await using var stream=await response.Content.ReadAsStreamAsync(deadline.Token);
            using var buffer=new MemoryStream();var chunk=new byte[8192];
            for(;;){var n=await stream.ReadAsync(chunk,deadline.Token);if(n==0)break;if(buffer.Length+n>VisualModelCandidateContract.MaxOutputBytes)return null;buffer.Write(chunk,0,n);}
            using var doc=JsonDocument.Parse(buffer.ToArray(),new JsonDocumentOptions{MaxDepth=16});var root=doc.RootElement;
            if(root.ValueKind!=JsonValueKind.Object||!root.TryGetProperty("model",out var m)||m.ValueKind!=JsonValueKind.String||m.GetString()!=gateway.Model||
               !root.TryGetProperty("choices",out var choices)||choices.ValueKind!=JsonValueKind.Array||choices.GetArrayLength()!=1||
               !choices[0].TryGetProperty("message",out var message)||message.ValueKind!=JsonValueKind.Object||
               message.TryGetProperty("tool_calls",out _)||message.TryGetProperty("function_call",out _)||
               !message.TryGetProperty("content",out var content)||content.ValueKind!=JsonValueKind.String)return null;
            return VisualModelCandidateContract.ParseMesh(content.GetString()??"");
        }
        catch(Exception e) when(e is HttpRequestException or OperationCanceledException or JsonException or InvalidOperationException or IOException or FormatException){return null;}
    }
    private static IResult Bad()=>Api.Error(400,"MODEL_PARAMETERS_INVALID","仅允许明确合成体类型、尺寸和版本");
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","找不到题目");
    private static IResult Disabled()=>Api.Error(503,"VISUAL_MODEL_DISABLED","专用本地视觉模型暂未开放或配置无效");
    private static IResult Version()=>Api.Error(409,"CONTENT_VERSION_CONFLICT","题目或模型配置已变化，请重新预检");
}