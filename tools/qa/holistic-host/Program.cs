using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using QBank.Rendering;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using QBank.Server.Storage;
using SkiaSharp;

if (args is not [var portText,var path,var web] || !int.TryParse(portText,out var port) || port is <1024 or 8787 or >65535)
    throw new ArgumentException("Provide an isolated new loopback port, fresh temp directory, and production QA static directory");
var root=Path.GetFullPath(path);
var tmp=Path.GetFullPath(Path.GetTempPath());
if (!root.StartsWith(tmp,StringComparison.OrdinalIgnoreCase)||!Path.GetFileName(root).StartsWith("FenbiHolisticHost-",StringComparison.Ordinal)||Directory.Exists(root))
    throw new ArgumentException("QA requires a new FenbiHolisticHost-* directory under system temp");
Directory.CreateDirectory(root);
if (!File.Exists(Path.Combine(web,"client.html"))) throw new ArgumentException("Missing QA production client build");
var origin=$"http://127.0.0.1:{port}";
var builder=WebApplication.CreateBuilder();
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore.Database.Command",LogLevel.Warning);
builder.WebHost.ConfigureKestrel(x=>x.Listen(IPAddress.Loopback,port));
builder.Configuration["Training:EnablePrivateAnswerPages"]="true";
builder.Configuration["Training:EnablePrivateAnswerPackages"]="true";
builder.Configuration["AI:BaseUrl"]=origin+"/__qa";
builder.Configuration["AI:ApiKey"]="synthetic-not-an-api-key";
builder.Configuration["AI:Model"]="fenbi-synthetic-local";
builder.Configuration["AI:SupportsImages"]="true";
builder.Configuration["QBANK_ADMIN_ID"]="qa-holistic";
builder.Configuration["QBANK_ADMIN_PASSWORD"]="qa-holistic-private-2026!";
builder.Services.AddDbContext<QBankDbContext>(x=>x.UseSqlite("Data Source="+Path.Combine(root,"synthetic.sqlite")));
builder.Services.AddSingleton(new MediaStore(Path.Combine(root,"media")));
builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false});
builder.Services.AddHostedService<AiGradingWorker>();
builder.Services.AddQBankRendering(builder.Configuration,root);
using var app=builder.Build();
using(var scope=app.Services.CreateScope()){
    var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();DatabaseSetup.Initialize(db);
    await Accounts.EnsureBootstrapAdminAsync(db,builder.Configuration,Api.Now());
    var account=await db.Accounts.SingleAsync(x=>x.Identifier=="qa-holistic");
    var now=Api.Now();
    db.Libraries.Add(new Library{Gid="qa-lib",AccountId=account.Id,Name="合成主观题库",ContentRev=1,UpdatedAt=now});
    db.PaperSets.Add(new PaperSet{Gid="qa-set",LibraryGid="qa-lib",Title="合成复核套卷",ContentRev=1,UpdatedAt=now});
    db.Papers.Add(new Paper{Gid="qa-paper",SetGid="qa-set",Name="合成主观题",Mode="practice",Published=true,AllowDownload=true,TotalScore=20,ContentRev=1,UpdatedAt=now});
    db.Questions.Add(new Question{Gid="qa-question",PaperGid="qa-paper",Stem="请用自己的话说明一个假设案例的原因。",Subject="申论",Type="subjective",Score=20,OptionsJson="[]",Position=0,UpdatedAt=now});
    await db.SaveChangesAsync();
}
using(var bitmap=new SKBitmap(200,100)){
    bitmap.Erase(SKColors.White);
    using var canvas=new SKCanvas(bitmap);using var pen=new SKPaint{Color=SKColors.Black,StrokeWidth=4,IsAntialias=true};
    canvas.DrawLine(20,25,150,25,pen);canvas.DrawLine(20,55,130,55,pen);
    using var picture=bitmap.Encode(SKEncodedImageFormat.Png,100);
    await File.WriteAllBytesAsync(Path.Combine(root,"synthetic-answer.png"),picture.ToArray());
}
int calls=0,images=0;
app.MapPost("/__qa/chat/completions",async(HttpRequest request)=>{
    if(request.Headers.Authorization!="Bearer synthetic-not-an-api-key")return Results.Unauthorized();
    using var body=await JsonDocument.ParseAsync(request.Body);
    var messages=body.RootElement.GetProperty("messages");
    var user=messages[1].GetProperty("content");
    var count=user.ValueKind==JsonValueKind.Array?user.EnumerateArray().Count(x=>x.GetProperty("type").GetString()=="image_url"):0;
    Interlocked.Increment(ref calls);Interlocked.Add(ref images,count);
    var feedback=new {schemaVersion=3,kind="holistic",suggestedScore=16,reason="合成评分理由：整体论证",overallEvaluation="合成综合评价",scoringBasis=new[]{"逻辑完整"},deductionReasons=new[]{"缺实例"},improvementSuggestions=new[]{"举例"},sampleAnswer="合成示范答案",evidenceReferences=count>0?new[]{"page:1"}:Array.Empty<string>()};
    return Results.Json(new {choices=new[]{new {message=new {content=JsonSerializer.Serialize(feedback)}}}});
});
app.MapGet("/__qa/evidence",()=>Results.Json(new{calls,images}));
// Fault injection only in this isolated synthetic Kestrel harness: preserve immutable metadata, remove test BLOB.
app.MapPost("/__qa/fault-missing-blob/{recordGid}/{questionGid}",async(HttpRequest req,QBankDbContext db,string recordGid,string questionGid)=>{
 if(req.Headers["X-QA-Only"]!="synthetic-private-package")return Results.BadRequest();
 var record=await db.Records.SingleOrDefaultAsync(r=>r.Gid==recordGid&&r.Status=="done");if(record is null)return Results.NotFound();
 var rows=await db.PrivateAnswerPages.Where(x=>x.RecordGid==recordGid&&x.QuestionGid==questionGid&&x.RemovedAt==0).ToListAsync();if(rows.Count!=1)return Results.BadRequest();
 rows[0].Original=Array.Empty<byte>();await db.SaveChangesAsync();return Results.Json(new{count=rows.Count});
});
app.MapGet("/healthz",()=>Results.Json(new{ok=true,app="qbank",name="Fenbi isolated holistic QA",version="0.0.0"}));
app.UseWebEditor(web);
app.MapClientEndpoints();app.MapEditorEndpoints();app.MapRoleAliases();
Console.WriteLine($"QA_READY {origin} {root}");
await app.RunAsync();
