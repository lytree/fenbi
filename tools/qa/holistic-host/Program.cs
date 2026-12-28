using System.Net;
using System.Security.Cryptography;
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
var mixedRole=Environment.GetEnvironmentVariable("FENBI_QA_MIXED_ROLE") ?? "";
var mixed=mixedRole is "source" or "target";
var pureTransfer=Environment.GetEnvironmentVariable("FENBI_QA_PURE_TRANSFER")=="1";
if(pureTransfer&&(!mixed||Environment.GetEnvironmentVariable("FENBI_QA_NATIVE_AUTHORITATIVE")!="1"))
    throw new ArgumentException("Pure transfer QA requires isolated signed roles and Android authority gate");
// Opt-in only: the upper supported 10-question mixed paper, identical at both isolated centers.
var mixedOfflineScale=Environment.GetEnvironmentVariable("FENBI_QA_MIXED_OFFLINE_SCALE")=="1";
if(mixedOfflineScale&&(pureTransfer||!mixed||Environment.GetEnvironmentVariable("FENBI_QA_NATIVE_AUTHORITATIVE")!="1"))
    throw new ArgumentException("Scale QA requires isolated mixed role and Android authority gate");
var builder=WebApplication.CreateBuilder();
builder.Logging.AddFilter("Microsoft.EntityFrameworkCore.Database.Command",LogLevel.Warning);
builder.WebHost.ConfigureKestrel(x=>x.Listen(IPAddress.Loopback,port));
builder.Configuration["Training:EnablePrivateAnswerPages"]="true";
builder.Configuration["Training:EnablePrivateAnswerPackages"]="true";
if(mixed){
    const string config="Training:PrivateOriginalTransfer:";
    builder.Configuration["Training:EnablePrivateAnswerTransfers"]="true";
    builder.Configuration["Training:EnablePrivateMixedRecordTransfers"]=pureTransfer?"false":"true";
    if(pureTransfer)builder.Configuration["Training:EnablePrivateRecordTransfers"]="true";
    if(Environment.GetEnvironmentVariable("FENBI_QA_NATIVE_AUTHORITATIVE")=="1")
        builder.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
    builder.Configuration[config+"CenterId"]="qa-mixed-"+mixedRole;
    if(mixedRole=="source"){
        using var key=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        builder.Configuration[config+"SigningPrivateKeyPem"]=key.ExportPkcs8PrivateKeyPem();
        await File.WriteAllTextAsync(Path.Combine(root,"synthetic-public.pem"),key.ExportSubjectPublicKeyInfoPem());
        builder.Configuration[config+"Outgoing:0:SourceAccountId"]="qa-mixed-source-account";
        builder.Configuration[config+"Outgoing:0:TargetCenterId"]="qa-mixed-target";
        builder.Configuration[config+"Outgoing:0:TargetAccountId"]=Environment.GetEnvironmentVariable("FENBI_QA_MIXED_TARGET_ACCOUNT") ?? "qa-mixed-target-account";
    }else{
        var keyPath=Path.GetFullPath(Environment.GetEnvironmentVariable("FENBI_QA_MIXED_SOURCE_KEY")??throw new ArgumentException("Missing isolated source public key"));
        if(!keyPath.StartsWith(tmp,StringComparison.OrdinalIgnoreCase)||Path.GetFileName(keyPath)!="synthetic-public.pem"||!Path.GetFileName(Path.GetDirectoryName(keyPath)!).StartsWith("FenbiHolisticHost-"))throw new ArgumentException("Not an isolated synthetic source key");
        builder.Configuration[config+"Incoming:0:SourceCenterId"]="qa-mixed-source";
        builder.Configuration[config+"Incoming:0:SourceAccountId"]="qa-mixed-source-account";
        builder.Configuration[config+"Incoming:0:TargetAccountId"]="qa-mixed-target-account";
        builder.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=await File.ReadAllTextAsync(keyPath);
    }
}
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
    if(mixed){db.Accounts.Add(new Account{Id="qa-mixed-"+mixedRole+"-account",Identifier="qa-holistic",PasswordHash=Accounts.HashPassword("qa-holistic-private-2026!"),CreatedAt=1700000000000});await db.SaveChangesAsync();}
    else await Accounts.EnsureBootstrapAdminAsync(db,builder.Configuration,Api.Now());
    var account=await db.Accounts.SingleAsync(x=>x.Identifier=="qa-holistic");
    var now=mixed?1700000000000L:Api.Now();
    db.Libraries.Add(new Library{Gid="qa-lib",AccountId=account.Id,Name="合成主观题库",ContentRev=1,UpdatedAt=now});
    db.PaperSets.Add(new PaperSet{Gid="qa-set",LibraryGid="qa-lib",Title="合成复核套卷",ContentRev=1,UpdatedAt=now});
    db.Papers.Add(new Paper{Gid="qa-paper",SetGid="qa-set",Name=mixedOfflineScale?"合成十题混合卷":"合成主观题",Mode="practice",Published=true,AllowDownload=true,TotalScore=mixedOfflineScale?56:mixed&&!pureTransfer?26:20,ContentRev=1,UpdatedAt=now});
    db.Questions.Add(new Question{Gid="qa-question",PaperGid="qa-paper",Stem="请用自己的话说明一个假设案例的原因。",Subject="申论",Type="subjective",Score=20,OptionsJson="[]",Position=0,UpdatedAt=now});
    if(mixed&&!pureTransfer){
        const string opts="""[{"key":"A","text":"甲"},{"key":"B","text":"乙"},{"key":"C","text":"丙"}]""";
        db.Questions.Add(new Question{Gid="qa-single",PaperGid="qa-paper",Stem="合成单选：选择甲。",Subject="行测",Type="single",Score=2,OptionsJson=opts,Answer="A",Position=1,UpdatedAt=now});
        db.Questions.Add(new Question{Gid="qa-multi",PaperGid="qa-paper",Stem="合成多选：选择甲和丙。",Subject="行测",Type="multi",Score=2,OptionsJson=opts,Answer="A,C",Position=2,UpdatedAt=now});
        db.Questions.Add(new Question{Gid="qa-judge",PaperGid="qa-paper",Stem="合成判断：这是一条假设陈述。",Subject="行测",Type="truefalse",Score=2,OptionsJson="""[{"key":"T","text":"正确"},{"key":"F","text":"错误"}]""",Answer="T",Position=3,UpdatedAt=now});
        if(mixedOfflineScale){
            const string judgeOptions="""[{"key":"T","text":"正确"},{"key":"F","text":"错误"}]""";
            foreach(var (gid,position,type,stem,answer) in new[]{
                ("qa-single2",4,"single","合成单选二：选择乙。","B"),
                ("qa-multi2",5,"multi","合成多选二：选择乙和丙。","B,C"),
                ("qa-judge2",6,"truefalse","合成判断二：这是一条假设错误陈述。","F"),
                ("qa-single3",7,"single","合成单选三：选择丙。","C"),
                ("qa-multi3",8,"multi","合成多选三：选择甲和乙。","A,B")})
                db.Questions.Add(new Question{Gid=gid,PaperGid="qa-paper",Position=position,Type=type,Stem=stem,
                    Subject="行测",Score=2,OptionsJson=type=="truefalse"?judgeOptions:opts,Answer=answer,UpdatedAt=now});
            db.Questions.Add(new Question{Gid="qa-question2",PaperGid="qa-paper",Stem="请补充一个完全合成的假设案例。",Subject="申论",
                Type="subjective",Score=20,OptionsJson="[]",Position=9,UpdatedAt=now});
        }
    }
    await db.SaveChangesAsync();
}
using(var bitmap=new SKBitmap(200,100)){
    bitmap.Erase(SKColors.White);
    using var canvas=new SKCanvas(bitmap);using var pen=new SKPaint{Color=SKColors.Black,StrokeWidth=4,IsAntialias=true};
    canvas.DrawLine(20,25,150,25,pen);canvas.DrawLine(20,55,130,55,pen);
    using var picture=bitmap.Encode(SKEncodedImageFormat.Png,100);
    await File.WriteAllBytesAsync(Path.Combine(root,"synthetic-answer.png"),picture.ToArray());
    if(mixedOfflineScale){
        canvas.DrawLine(25,80,180,80,pen);canvas.Flush();
        using var second=bitmap.Encode(SKEncodedImageFormat.Png,100);
        await File.WriteAllBytesAsync(Path.Combine(root,"synthetic-answer-2.png"),second.ToArray());
    }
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
