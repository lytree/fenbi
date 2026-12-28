using System.Net;
using QBank.Server.Storage;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using C=QBank.Server.Contracts.EssayTrainingContract;

var root=Path.GetFullPath(args[0]);
if(!root.StartsWith(Path.GetFullPath(Path.GetTempPath()),StringComparison.OrdinalIgnoreCase)||!Path.GetFileName(root).StartsWith("FenbiEssayGradingHost-")||Directory.Exists(root))throw new ArgumentException("New isolated QA temp root required");Directory.CreateDirectory(root);
var clock=new QaClock(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
var builder=WebApplication.CreateBuilder(args.Skip(1).ToArray());
builder.WebHost.ConfigureKestrel(o=>o.Listen(IPAddress.Loopback,38622));
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore.Database.Command",LogLevel.Warning);
builder.Services.AddCors(o=>o.AddDefaultPolicy(b=>b.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));
builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite($"Data Source={Path.Combine(root,"qa.sqlite")};Foreign Keys=True;Pooling=False"));
builder.Services.AddSingleton<TimeProvider>(clock);
builder.Configuration["Training:EnableEssayAttemptClock"]="true";
builder.Configuration["Training:EnableEssaySubmissionPreview"]="true";
builder.Configuration["Training:EnableEssayRecitationPreview"]="true";
builder.Configuration["Training:EnableEssayStudyPreview"]="true";
builder.Configuration["Training:EnablePrivateAnswerPages"]="true";
builder.Configuration["Training:EnableEssayGradingPreview"]="true";
builder.Configuration["AI:BaseUrl"]="http://127.0.0.1:38622/__qa";
builder.Configuration["AI:ApiKey"]="synthetic-not-a-key";
builder.Services.AddSingleton(new MediaStore(Path.Combine(root,"media")));
builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false});
builder.Services.AddHostedService<AiGradingWorker>();
builder.Configuration["AI:Model"]="synthetic-local-preview";
await using var app=builder.Build();app.UseCors();
int modelCalls=0; var bodies=new System.Collections.Concurrent.ConcurrentBag<string>();
string token;
using(var scope=app.Services.CreateScope())
{
 var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();DatabaseSetup.Initialize(db);
 db.Accounts.Add(new Account{Id="qa-owner",Identifier="qa-essay"});db.Libraries.Add(new Library{Gid="lib",AccountId="qa-owner",Name="原创合成题库"});
 db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib",Title="合成题组"});
 db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="申论专项隔离验收",DurationMin=2,TotalScore=40,Profile="SHENLUN",ContentRev=1});
 db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Score=20,Stem="根据给定材料，概括社区公共阅读空间的改进举措。"},
 new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Score=20,Stem="请结合材料分析志愿服务对社区阅读的作用。"});await db.SaveChangesAsync();
 var p=await db.Papers.SingleAsync();var questions=await db.Questions.OrderBy(q=>q.Position).ToListAsync();
 var spec=new C.Paper("paper",p.ContentRev,2,
 [new("m1",1,"材料一 · 公共阅读",["p1","p2"],[new("p1","社区将闲置房间改作阅读室，增加无障碍通道。"),new("p2","志愿者组织亲子阅读，通过居民反馈改进开放时间。")])],
 questions.Select(q=>new C.Question(q.Gid,q.Rev,q.Gid=="q1"?"summary":"analysis",["m1"],0,300,2000,null,["PRIVATE_REFERENCE_MUST_NOT_LEAK"])).ToArray());
 var json=JsonSerializer.Serialize(new{schemaVersion=1,configuration=spec,questions=questions.Select(q=>new{q.Gid,q.Rev,q.Position,q.Type,q.Score,q.Stem}),paperName=p.Name,paperRev=p.Rev,paperContentRev=p.ContentRev},JsonSerializerOptions.Web);
 db.EssayConfigurationVersions.Add(new(){AccountId="qa-owner",PaperGid="paper",Revision=1,PaperRev=p.Rev,PaperContentRev=p.ContentRev,SnapshotJson=json,SnapshotHash=ContentVersioning.Sha256(json),PublishedAt=clock.Millis});
 await db.SaveChangesAsync();token=(await Accounts.IssueTokenAsync(db,"qa-owner",DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())).AccessToken;
}
app.MapEssayAttemptClockEndpoints();app.MapPrivateAnswerPageEndpoints();app.MapEssayGradingPreviewEndpoints();app.MapAiGradingJobs();
app.MapPost("/__qa/chat/completions",async(HttpRequest req)=>{
 if(req.Headers.Authorization!="Bearer synthetic-not-a-key")return Results.Unauthorized();
 using var doc=await JsonDocument.ParseAsync(req.Body);var content=doc.RootElement.GetProperty("messages")[1].GetProperty("content").GetRawText();bodies.Add(content);Interlocked.Increment(ref modelCalls);
 var feedback=new {schemaVersion=3,kind="holistic",suggestedScore=16,reason="Synthetic holistic assessment",overallEvaluation="Synthetic evaluation",scoringBasis=new[]{"Logical"},deductionReasons=new[]{"Example"},improvementSuggestions=new[]{"Expand"},sampleAnswer="Synthetic sample",evidenceReferences=Array.Empty<string>()};
 return Results.Json(new {choices=new[]{new {message=new {content=JsonSerializer.Serialize(feedback)}}}});
});
app.MapGet("/__qa/evidence",()=>new {calls=modelCalls});
app.MapPost("/qa/clock",async(HttpContext ctx)=>{using var doc=await JsonDocument.ParseAsync(ctx.Request.Body);clock.Millis=doc.RootElement.GetProperty("now").GetInt64();return Results.Json(new{clock.Millis});});
app.MapGet("/qa/invariants",async(QBankDbContext db)=>new{records=await db.Records.CountAsync(),answers=await db.RecordAnswers.CountAsync(),study=await db.EssayStudyDrafts.CountAsync(),score=await db.RecordAnswers.SumAsync(a=>(double?)a.Earned)??0,
 ordinaryPublished=(await db.Papers.SingleAsync()).Published,ordinaryConfig=(await db.Papers.SingleAsync()).ConfigJson,
 referencesLeaked=await db.RecordQuestionSnapshots.AnyAsync(q=>q.ContentJson.Contains("PRIVATE_REFERENCE_MUST_NOT_LEAK"))});
await app.StartAsync();await File.WriteAllTextAsync(Path.Combine(root,"info.json"),JsonSerializer.Serialize(new{baseUrl=app.Urls.Single(),token}));await app.WaitForShutdownAsync();
sealed class QaClock(long now):TimeProvider{public long Millis{get;set;}=now;public override DateTimeOffset GetUtcNow()=>DateTimeOffset.FromUnixTimeMilliseconds(Millis);}