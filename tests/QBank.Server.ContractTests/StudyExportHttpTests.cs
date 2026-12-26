using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Rendering;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyExportRenderingFactAttribute : FactAttribute
{
    public StudyExportRenderingFactAttribute()
    {
        var configured=Environment.GetEnvironmentVariable("QBANK_M6_QA_RENDERING");
        var tool=string.IsNullOrWhiteSpace(configured)
            ?RendererPaths.Resolve("typst",null,"typst"+RendererPaths.ExeSuffix)
            :Path.Combine(configured,"bin","typst"+RendererPaths.ExeSuffix);
        if(!File.Exists(tool))Skip="需提供隔离渲染工具 QBANK_M6_QA_RENDERING 或仓库内置 Typst";
    }
}

public sealed class StudyExportHttpTests
{
    private sealed class Clock:TimeProvider
    {
        private DateTimeOffset _now=DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow()=>_now;
        public void Advance(TimeSpan amount)=>_now+=amount;
    }
    private sealed class BlockingProcess:IRendererProcess
    {
        public TaskCompletionSource Entered {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public async Task<ProcessRunResult> RunAsync(string executable,IReadOnlyList<string> arguments,
            string workingDirectory,IReadOnlyDictionary<string,string>? environment,int timeoutSeconds,CancellationToken cancellationToken)
        {
            Entered.TrySetResult();
            await Task.Delay(Timeout.Infinite,cancellationToken);
            return new(0,"","");
        }
    }
    private readonly Xunit.Abstractions.ITestOutputHelper _output;
    public StudyExportHttpTests(Xunit.Abstractions.ITestOutputHelper output)=>_output=output;

    private static RenderingOptions Options(string root)
    {
        var tools=Environment.GetEnvironmentVariable("QBANK_M6_QA_RENDERING");
        return new RenderingOptions{CacheDirectory=Path.Combine(root,"cache"),TypstTimeoutSeconds=120,
            TypstPath=tools is null?null:Path.Combine(tools,"bin","typst"+RendererPaths.ExeSuffix),
            RatexSvgPath=tools is null?null:Path.Combine(tools,"bin","render-svg"+RendererPaths.ExeSuffix),
            FontsDirectory=tools is null?null:Path.Combine(tools,"fonts"),
            UnicodeFontPath=tools is null?null:Path.Combine(tools,"fonts","NotoSansSC-Regular.otf")};
    }

    private static async Task<WebApplication> Launch(SqliteConnection sql,string root,Clock clock,
        IRendererProcess? process=null,RenderingOptions? options=null)
    {
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();
        builder.Configuration["Study:EnableStudyExports"]="true";
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        builder.Services.AddSingleton(new MediaStore(Path.Combine(root,"media")));
        builder.Services.AddSingleton(options??Options(root));
        builder.Services.AddSingleton<IRendererProcess>(process??new RendererProcess());
        var app=builder.Build();
        app.MapStudyExportEndpoints(clock,TimeSpan.FromMinutes(10));
        app.MapRoleAliases();
        await app.StartAsync();
        return app;
    }
    private static string AHash=>new('a',64);
    private static string BHash=>new('b',64);
    private static StudyExportReference Ref1=>new("r1",2,0,"q",1,AHash);
    private static StudyExportReference Ref2=>new("r2",1,0,"q",2,BHash);
    private static StudyExportEndpoints.Request Request(string template,params StudyExportReference[] refs)=>
        new(template,StudyExportProjection.TemplateVersion,refs,new());

    private static async Task<(string Owner,string Other)> Seed(WebApplication app)
    {
        using var scope=app.Services.CreateScope();
        var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var media=scope.ServiceProvider.GetRequiredService<MediaStore>();
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id="a",Identifier="a"},new Account{Id="b",Identifier="b"});
        db.Records.AddRange(new RecordRow{Gid="r1",AccountId="a",Name="合成一",Status="done",Rev=2},
            new RecordRow{Gid="r2",AccountId="a",Name="合成二",Status="done",Rev=1},
            new RecordRow{Gid="foreign",AccountId="b",Name="他人",Status="done",Rev=1});
        const string material="合成共用材料 ![](/v1/files/qa-image)";
        string Content(string stem,string answer,string analysis)=>System.Text.Json.JsonSerializer.Serialize(new{
            type="single",stem,material,options=new[]{"甲","乙"},answer,analysis,score=1});
        db.RecordQuestionSnapshots.AddRange(
            new RecordQuestionSnapshotRow{RecordGid="r1",QuestionGid="q",Position=0,SourceQuestionRev=1,
                ContentFingerprint=AHash,ContentJson=Content("VERSION_ONE","A","SECRET_ANALYSIS_ONE")},
            new RecordQuestionSnapshotRow{RecordGid="r2",QuestionGid="q",Position=0,SourceQuestionRev=2,
                ContentFingerprint=BHash,ContentJson=Content("VERSION_TWO","B","SECRET_ANALYSIS_TWO")},
            new RecordQuestionSnapshotRow{RecordGid="foreign",QuestionGid="q",Position=0,SourceQuestionRev=1,
                ContentFingerprint=AHash,ContentJson=Content("FOREIGN_QUESTION","A","FOREIGN_ANSWER")});
        var image=Encoding.UTF8.GetBytes("""<svg xmlns="http://www.w3.org/2000/svg" width="120" height="30"><rect width="110" height="20" fill="#5274aa"/></svg>""");
        await File.WriteAllBytesAsync(Path.Combine(media.Root,"image.svg"),image);
        db.MediaFiles.Add(new MediaFile{Id="qa-image",AccountId="a",ContentType="image/svg+xml",Bytes=image.Length,
            Sha256=Convert.ToHexStringLower(SHA256.HashData(image)),StoragePath="image.svg"});
        await db.SaveChangesAsync();
        return ((await Accounts.IssueTokenAsync(db,"a",Api.Now())).AccessToken,
            (await Accounts.IssueTokenAsync(db,"b",Api.Now())).AccessToken);
    }
    private static void Login(HttpClient client,string token)=>
        client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
    private static async Task<HttpResponseMessage> Submit(HttpClient client,StudyExportEndpoints.Request request,string key)
    {
        using var message=new HttpRequestMessage(HttpMethod.Post,"/v1/study/exports") {Content=JsonContent.Create(request)};
        message.Headers.Add("Idempotency-Key",key);
        return await client.SendAsync(message);
    }
    private static async Task<StudyExportSpool.View> PollReady(HttpClient client,Guid id)
    {
        for(int i=0;i<600;i++)
        {
            var view=await client.GetFromJsonAsync<StudyExportSpool.View>($"/v1/study/exports/{id}");
            Assert.NotNull(view);
            if(view.Status=="ready")return view;
            Assert.True(view.Status is "queued" or "rendering",$"Job ended {view.Status}: {view.ErrorCode}");
            await Task.Delay(200);
        }
        throw new TimeoutException("Study export did not become ready");
    }

    [StudyExportRenderingFact]
    public async Task Actual_Typst_HTTP_export_hides_answers_enforces_owner_and_persists_until_expiry()
    {
        var root=Path.Combine(Path.GetTempPath(),"Fenbi-M6-Actual-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);_output.WriteLine("M6 isolated output: "+root);
        var clock=new Clock();
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await sql.OpenAsync();
        Guid redoId,reviewId;string owner,other;byte[] redoPdf,reviewPdf;
        await using(var app=await Launch(sql,root,clock))
        {
            (owner,other)=await Seed(app);
            using var client=app.GetTestClient();
            const string preflight="/v1/study/exports/preflight";
            var request=Request("redo-paper",Ref2,Ref1);
            Assert.Equal(HttpStatusCode.Unauthorized,(await client.PostAsJsonAsync(preflight,request)).StatusCode);
            Login(client,owner);
            app.Configuration["Study:EnableStudyExports"]="false";
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await client.PostAsJsonAsync(preflight,request)).StatusCode);
            Assert.False(Directory.Exists(Path.Combine(root,"cache","study-export-jobs-v1")));
            app.Configuration["Study:EnableStudyExports"]="true";

            var missing=await client.PostAsJsonAsync(preflight,Request("redo-paper",Ref1 with {Position=1}));
            var missingJson=JsonNode.Parse(await missing.Content.ReadAsStringAsync())!;
            Assert.False(missingJson["ready"]!.GetValue<bool>());
            Assert.Equal("SNAPSHOT_UNAVAILABLE",missingJson["issues"]![0]!["code"]!.GetValue<string>());
            var stale=await client.PostAsJsonAsync(preflight,Request("redo-paper",Ref1 with {RecordRev=1}));
            Assert.Equal("REVISION_CHANGED",JsonNode.Parse(await stale.Content.ReadAsStringAsync())!["issues"]![0]!["code"]!.GetValue<string>());
            var unavailable=await Submit(client,Request("redo-paper",new StudyExportReference("foreign",1,0,"q",1,AHash)),"foreign-key");
            Assert.Equal(HttpStatusCode.UnprocessableEntity,unavailable.StatusCode);
            Assert.Contains("REFERENCE_UNAVAILABLE",await unavailable.Content.ReadAsStringAsync());
            Assert.Equal(HttpStatusCode.BadRequest,(await Submit(client,Request("fold-memorization",Ref1),"fold")).StatusCode);

            var preview=JsonNode.Parse(await (await client.PostAsJsonAsync(preflight,request)).Content.ReadAsStringAsync())!;
            Assert.True(preview["ready"]!.GetValue<bool>());
            var receipt=await Submit(client,request,"redo-key");
            Assert.Equal(HttpStatusCode.Accepted,receipt.StatusCode);
            redoId=(await receipt.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.JobId;
            var replay=await Submit(client,request,"redo-key");
            var replayed=(await replay.Content.ReadFromJsonAsync<StudyExportSpool.View>())!;
            Assert.Equal(redoId,replayed.JobId);Assert.True(replayed.Replayed);
            Assert.Equal(HttpStatusCode.Conflict,(await Submit(client,Request("redo-paper",Ref1,Ref2),"redo-key")).StatusCode);
            Login(client,other);
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync($"/v1/study/exports/{redoId}")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync($"/v1/study/exports/{redoId}/pdf")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync($"/v1/study/exports/{redoId}/pages/1")).StatusCode);
            Login(client,owner);
            var ready=await PollReady(client,redoId);
            Assert.True(ready.PageCount>=1);_output.WriteLine($"redo ready pages={ready.PageCount}");
            var pdf=await client.GetAsync($"/v1/study/exports/{redoId}/pdf");
            Assert.Equal("application/pdf",pdf.Content.Headers.ContentType!.MediaType);
            Assert.True(pdf.Headers.CacheControl!.NoStore);
            redoPdf=await pdf.Content.ReadAsByteArrayAsync();
            Assert.True(redoPdf.AsSpan().StartsWith("%PDF"u8));
            var page=await client.GetAsync($"/v1/client/study/exports/{redoId}/pages/1");
            Assert.Equal("image/svg+xml",page.Content.Headers.ContentType!.MediaType);
            Assert.Contains("<svg",await page.Content.ReadAsStringAsync());
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync($"/v1/study/exports/{redoId}/pages/0")).StatusCode);

            var review=await Submit(client,Request("review-book",Ref2,Ref1),"review-key");
            Assert.Equal(HttpStatusCode.Accepted,review.StatusCode);
            reviewId=(await review.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.JobId;
            var readyReview=await PollReady(client,reviewId);_output.WriteLine($"review ready pages={readyReview.PageCount}");
            reviewPdf=await client.GetByteArrayAsync($"/v1/study/exports/{reviewId}/pdf");
            Assert.False(redoPdf.SequenceEqual(reviewPdf));
            var redoPath=Path.Combine(root,"redo-fixture.pdf");var reviewPath=Path.Combine(root,"review-fixture.pdf");
            await File.WriteAllBytesAsync(redoPath,redoPdf);await File.WriteAllBytesAsync(reviewPath,reviewPdf);
            var textCommand=Environment.GetEnvironmentVariable("QBANK_M6_PDFTEXT");
            if(!string.IsNullOrWhiteSpace(textCommand))
            {
                var student=await PdfText(redoPath,textCommand);
                var practice=await PdfText(reviewPath,textCommand);
                Assert.Contains("VERSION_ONE",student);Assert.Contains("VERSION_TWO",student);
                Assert.True(student.IndexOf("VERSION_TWO",StringComparison.Ordinal)<student.IndexOf("VERSION_ONE",StringComparison.Ordinal));
                Assert.DoesNotContain("SECRET_ANALYSIS_ONE",student);Assert.DoesNotContain("SECRET_ANALYSIS_TWO",student);
                Assert.Contains("SECRET_ANALYSIS_ONE",practice);Assert.Contains("SECRET_ANALYSIS_TWO",practice);
                Assert.DoesNotContain("FOREIGN_QUESTION",practice);
                Assert.DoesNotContain("图片未导入",student);
                _output.WriteLine("PDF text: refs order, answer/analysis leak absent in redo, review contains analysis, media present");
            }
            await app.StopAsync();
        }

        // Same SQLite auth and spool directory, new host instance, no recomputation.
        await using(var resumed=await Launch(sql,root,clock))
        {
            using var client=resumed.GetTestClient();Login(client,owner);
            var ready=await client.GetFromJsonAsync<StudyExportSpool.View>($"/v1/study/exports/{redoId}");
            Assert.Equal("ready",ready!.Status);
            Assert.Equal(redoPdf,await client.GetByteArrayAsync($"/v1/study/exports/{redoId}/pdf"));
            Assert.Equal(reviewPdf,await client.GetByteArrayAsync($"/v1/study/exports/{reviewId}/pdf"));
            var replay=await Submit(client,Request("redo-paper",Ref2,Ref1),"redo-key");
            Assert.Equal(redoId,(await replay.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.JobId);
            clock.Advance(TimeSpan.FromMinutes(11));
            var expired=await client.GetFromJsonAsync<StudyExportSpool.View>($"/v1/study/exports/{redoId}");
            Assert.Equal("expired",expired!.Status);
            Assert.Equal(HttpStatusCode.Gone,(await client.GetAsync($"/v1/study/exports/{redoId}/pdf")).StatusCode);
            Assert.False(Directory.Exists(Path.Combine(root,"cache","study-export-jobs-v1",redoId.ToString("N"),"result")));
        }
    }

    [StudyExportRenderingFact]
    public async Task Ordinary_cross_paper_choices_render_from_deep_Windows_job_directory()
    {
        var root=Path.Combine(Path.GetTempPath(),"Fenbi-M6-Deep-"+Guid.NewGuid().ToString("N"),"edge-db");
        while(root.Length<112)root=Path.Combine(root,"deep-root");
        Directory.CreateDirectory(root);_output.WriteLine("M6 deep synthetic root: "+root);
        var context=Path.Combine(root,"render-cache","study-export-jobs-v1",Guid.NewGuid().ToString("N"),"render-cache");
        var rendererOptions=Options(root);rendererOptions.CacheDirectory=context;
        var rendererProcess=new RendererProcess();
        var formulas=new RatexFormulaRenderer(rendererOptions,rendererProcess,new FileFormulaCache(rendererOptions));
        var renderer=new TypstPaperRenderer(rendererOptions,rendererProcess,formulas,new PaperFingerprint(),new PaperRenderModelBuilder());
        PaperSourceQuestion Question(int i)=>new()
        {
            Gid="ordinary-"+i,Position=0,Type="single",Stem="M6 合成练习 "+i+" 第一道",
            OptionsJson="""[{"key":"A","text":"正确项"},{"key":"B","text":"干扰项"}]""",
            Answer="A",Analysis="M6 验证解析 "+i,Score=1,ResponseJson="null"
        };
        var paper=StudyExportProjection.CreatePaper([
            new StudyExportQuestion("synthetic-record-1",0,1,AHash,Question(1),new Dictionary<string,string>()),
            new StudyExportQuestion("synthetic-record-2",0,1,BHash,Question(2),new Dictionary<string,string>())
        ],false);
        var artifact=await renderer.RenderAsync("synthetic-owner",paper,AnswerModes.Student);
        Assert.True(File.Exists(artifact.PdfPath));Assert.Single(artifact.PagePaths);

        var clock=new Clock();await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        await using var app=await Launch(sql,root,clock);
        var tokens=await Seed(app);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            foreach(var snap in await db.RecordQuestionSnapshots.Where(s=>s.RecordGid=="r1"||s.RecordGid=="r2").ToListAsync())
            {
                var i=snap.RecordGid=="r1"?1:2;
                snap.ContentJson=System.Text.Json.JsonSerializer.Serialize(new{type="single",stem="M6 合成练习 "+i+" 第一道",
                    options=new[]{new{key="A",text="正确项"},new{key="B",text="干扰项"}},answer="A",analysis="M6 验证解析 "+i,score=1,
                    response=(object?)null});
            }
            await db.SaveChangesAsync();
        }
        using var client=app.GetTestClient();Login(client,tokens.Owner);
        foreach(var template in new[]{"redo-paper","review-book"})
        {
            var request=Request(template,Ref1,Ref2);
            var preflight=JsonNode.Parse(await (await client.PostAsJsonAsync("/v1/study/exports/preflight",request)).Content.ReadAsStringAsync())!;
            Assert.True(preflight["ready"]!.GetValue<bool>());
            var receipt=await Submit(client,request,"deep-"+template);Assert.Equal(HttpStatusCode.Accepted,receipt.StatusCode);
            var job=(await receipt.Content.ReadFromJsonAsync<StudyExportSpool.View>())!;
            var result=await PollReady(client,job.JobId);Assert.True(result.PageCount>=1);
            Assert.True((await client.GetByteArrayAsync(result.PdfUrl!)).AsSpan().StartsWith("%PDF"u8));
            Assert.Contains("<svg",await client.GetStringAsync(result.PageUrlTemplate!.Replace("{page}","1")));
        }
        await app.StopAsync();
    }

    [StudyExportRenderingFact]
    public async Task Actual_fold_uses_current_owner_catalog_and_frozen_long_text()
    {
        var root=Path.Combine(Path.GetTempPath(),"Fenbi-M6-Fold-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
        _output.WriteLine("M6 fold isolated output: "+root);
        var clock=new Clock();
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        await using var app=await Launch(sql,root,clock);
        var tokens=await Seed(app);
        StudyFoldReference[] refs;
        var text="START_LONG "+string.Concat(Enumerable.Range(0,250).Select(i=>$" 完整释义 FOLD_TOKEN_{i:D3} 的连续段落。"))+" END_LONG";
        var payload=System.Text.Json.JsonSerializer.Serialize(new{words=new[]{
            new{id=1,text="FIRST_WORD",category="word",tag="对比辨析·测试",meaning=text,comparison="示例辨析",collocation="示例搭配",example="![](/v1/files/qa-image)"},
            new{id=2,text="SECOND_WORD",category="word",tag="对比辨析·测试",meaning="SECOND_MEANING",comparison="",collocation="",example=""}
        }});
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Database.ExecuteSqlRawAsync("CREATE TABLE IF NOT EXISTS study_contrast_proof_key(id INTEGER PRIMARY KEY,secret TEXT NOT NULL)");
            db.ReciteDocs.Add(new ReciteDocRow{AccountId="a",Subject="words",PayloadJson=payload,Rev=3});
            db.ReciteDocs.Add(new ReciteDocRow{AccountId="b",Subject="words",PayloadJson=payload,Rev=3});
            await db.SaveChangesAsync();
            var key=await StudyContrastKeyStore.LoadAsync(db);
            var catalog=await StudyContrastGroups.ReadLearningAsync(db,StudyContrastProof.SpaceId(key),"a");
            var group=Assert.Single(catalog.Groups).Group;
            refs=group.Members.OrderByDescending(m=>m.Word).Select(m=>new StudyFoldReference(group.Source,
                group.GroupGid,group.ContentRev,group.ContentHash,m.WordId)).ToArray();
        }
        object RequestFold(StudyFoldReference[] r)=>new{template="fold-memorization",templateVersion="study-fold-v1",refs=r,options=new{includePersonalNotes=false}};
        using var client=app.GetTestClient();Login(client,tokens.Owner);
        const string preflight="/v1/study/exports/preflight";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await client.PostAsJsonAsync(preflight,RequestFold(refs))).StatusCode);
        app.Configuration["Study:EnableContrast"]="true";
        var stale=JsonNode.Parse(await (await client.PostAsJsonAsync(preflight,RequestFold([refs[0] with{ContentRev=2}]))).Content.ReadAsStringAsync())!;
        Assert.Equal("REVISION_CHANGED",stale["issues"]![0]!["code"]!.GetValue<string>());
        Login(client,tokens.Other);
        var denied=JsonNode.Parse(await (await client.PostAsJsonAsync(preflight,RequestFold(refs))).Content.ReadAsStringAsync())!;
        Assert.Equal("REFERENCE_UNAVAILABLE",denied["issues"]![0]!["code"]!.GetValue<string>());
        Login(client,tokens.Owner);
        var invalid=new{template="fold-memorization",templateVersion="study-fold-v1",refs=new[]{new{source=refs[0].Source,
            groupGid=refs[0].GroupGid,wordId=refs[0].WordId,contentRev=refs[0].ContentRev,contentHash=refs[0].ContentHash,path="../malicious"}}};
        Assert.Equal(HttpStatusCode.BadRequest,(await client.PostAsJsonAsync(preflight,invalid)).StatusCode);
        var preview=JsonNode.Parse(await (await client.PostAsJsonAsync(preflight,RequestFold(refs))).Content.ReadAsStringAsync())!;
        Assert.True(preview["ready"]!.GetValue<bool>());
        async Task<HttpResponseMessage> SubmitFold(StudyFoldReference[] r,string key)
        {
            using var msg=new HttpRequestMessage(HttpMethod.Post,"/v1/study/exports"){Content=JsonContent.Create(RequestFold(r))};
            msg.Headers.Add("Idempotency-Key",key);return await client.SendAsync(msg);
        }
        var receipt=await SubmitFold(refs,"fold-test");
        Assert.Equal(HttpStatusCode.Accepted,receipt.StatusCode);
        var job=(await receipt.Content.ReadFromJsonAsync<StudyExportSpool.View>())!;
        Assert.Equal("study-fold-v1",job.TemplateVersion);
        var ready=await PollReady(client,job.JobId);Assert.True(ready.PageCount>1);
        var repeated=await SubmitFold(refs,"fold-test");Assert.Equal(HttpStatusCode.OK,repeated.StatusCode);
        Assert.Equal(job.JobId,(await repeated.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.JobId);
        Assert.Equal(HttpStatusCode.Conflict,(await SubmitFold(refs.Reverse().ToArray(),"fold-test")).StatusCode);
        var pdf=await client.GetByteArrayAsync($"/v1/study/exports/{job.JobId}/pdf");
        var path=Path.Combine(root,"fold-fixture.pdf");await File.WriteAllBytesAsync(path,pdf);
        Assert.Contains("/MediaBox[0 0 595.2756 841.8898]",Encoding.Latin1.GetString(pdf));
        var page=await client.GetStringAsync($"/v1/study/exports/{job.JobId}/pages/1");
        Assert.Contains("<svg",page);Assert.Contains("stroke-dasharray",page);
        var pdftext=Environment.GetEnvironmentVariable("QBANK_M6_PDFTEXT");
        if(!string.IsNullOrEmpty(pdftext))
        {
            var strings=await PdfText(path,pdftext);
            Assert.Contains("FIRST_WORD",strings);Assert.Contains("SECOND_WORD",strings);
            Assert.True(strings.IndexOf("SECOND_WORD",StringComparison.Ordinal)<strings.IndexOf("FIRST_WORD",StringComparison.Ordinal));
            Assert.Contains("START_LONG",strings);Assert.Contains("END_LONG",strings);
            for(int i=0;i<250;i++)Assert.Contains($"FOLD_TOKEN_{i:D3}",strings);
        }
        Login(client,tokens.Other);
        Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync($"/v1/study/exports/{job.JobId}/pdf")).StatusCode);
        Login(client,tokens.Owner);clock.Advance(TimeSpan.FromMinutes(11));
        Assert.Equal(HttpStatusCode.Gone,(await client.GetAsync($"/v1/study/exports/{job.JobId}/pdf")).StatusCode);
        await app.StopAsync();
        _output.WriteLine($"fold pages={ready.PageCount}; all 250 long-text tokens; A4 fold dashed line");
    }

    [StudyExportRenderingFact]
    public async Task Cancellation_and_missing_renderer_are_explicit_without_public_artifacts()
    {
        var root=Path.Combine(Path.GetTempPath(),"Fenbi-M6-Cancel-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);
        var clock=new Clock();var process=new BlockingProcess();
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        string owner;
        await using(var app=await Launch(sql,root,clock,process))
        {
            (owner,_)=await Seed(app);using var client=app.GetTestClient();Login(client,owner);
            var response=await Submit(client,Request("redo-paper",Ref1),"cancel-key");
            var id=(await response.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.JobId;
            await process.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var cancellation=await client.PostAsync($"/v1/study/exports/{id}/cancel",null);
            Assert.Equal(HttpStatusCode.OK,cancellation.StatusCode);
            Assert.Equal("cancelled",(await cancellation.Content.ReadFromJsonAsync<StudyExportSpool.View>())!.Status);
            Assert.Equal(HttpStatusCode.Conflict,(await client.GetAsync($"/v1/study/exports/{id}/pdf")).StatusCode);
        }
        var absent=Options(Path.Combine(root,"missing"));absent.TypstPath=Path.Combine(root,"absent.exe");
        await using(var missing=await Launch(sql,root,clock,options:absent))
        {
            using var client=missing.GetTestClient();Login(client,owner);
            var response=await Submit(client,Request("redo-paper",Ref1),"renderer-missing");
            Assert.Equal(HttpStatusCode.ServiceUnavailable,response.StatusCode);
            Assert.Contains("RENDERER_UNAVAILABLE",await response.Content.ReadAsStringAsync());
        }
    }

    private static async Task<string> PdfText(string pdf,string command)
    {
        var start=new ProcessStartInfo(command){UseShellExecute=false,RedirectStandardOutput=true,
            RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,CreateNoWindow=true};
        start.ArgumentList.Add("-layout");start.ArgumentList.Add(pdf);start.ArgumentList.Add("-");
        using var process=Process.Start(start)!;
        var output=process.StandardOutput.ReadToEndAsync();var errors=process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();Assert.True(process.ExitCode==0,await errors);
        return await output;
    }
}
