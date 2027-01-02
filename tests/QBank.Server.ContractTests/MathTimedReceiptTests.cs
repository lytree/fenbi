using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using SkiaSharp;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class MathTimedReceiptTests
{
    private sealed class Clock(long now):TimeProvider { public long Millis{get;set;}=now;public override DateTimeOffset GetUtcNow()=>DateTimeOffset.FromUnixTimeMilliseconds(Millis);}
    [Fact]
    public async Task Sqlite_mixed_steps_number_private_page_receipts_and_deadline()
    {
        var dir=Directory.CreateTempSubdirectory("qbank-math-receipt-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [Fact]
    public async Task Kestrel_stream_received_after_deadline_is_rejected_even_if_started_before()
    {
        var dir=Directory.CreateTempSubdirectory("qbank-math-kestrel-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false,true);}
        finally{dir.Delete(true);}
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Kestrel_admission_rollback_preserves_existing_owner_attempts_and_background_freeze(bool disablePrivatePages)
    {
        var dir=Directory.CreateTempSubdirectory("qbank-math-rollback-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false,true,disablePrivatePages?2:1);}
        finally{dir.Delete(true);}
    }
    private sealed class DelayedContent(byte[] data):HttpContent
    {
        public TaskCompletionSource Started{get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release{get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        protected override bool TryComputeLength(out long length){length=data.Length;return true;}
        protected override async Task SerializeToStreamAsync(Stream stream,TransportContext? context)
        {
            await stream.WriteAsync(data.AsMemory(0,data.Length/2));await stream.FlushAsync();Started.TrySetResult();
            await Release.Task.WaitAsync(TimeSpan.FromSeconds(15));await stream.WriteAsync(data.AsMemory(data.Length/2));
        }
    }
    [StudyPostgresFact]
    public Task Postgres_math_receipts_same_contract()=>PostgresScenario(0);
    [StudyPostgresFact]
    public Task Postgres_admission_rollback_preserves_existing_math_receipts()=>PostgresScenario(2);
    private static async Task PostgresScenario(int rollbackMode)
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false,SearchPath="math_receipt_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();await using(var create=new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(cs.ConnectionString),true,rollbackMode>0,rollbackMode);}finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg,bool realHttp=false,int rollbackMode=0)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);string token,foreign;int rev;
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE math_timed_attempts");DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="math-owner"},new Account{Id="other",Identifier="math-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="Synthetic"});db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="Math fixture",Profile="MATH",Published=true,DurationMin=1,TotalScore=30,ContentRev=1});
            db.Questions.AddRange(new Question{Gid="step",PaperGid="paper",Position=0,Type="subjective",Stem="计算 $x+1$",Answer="secret steps",Score=20,ResponseJson="{\"kind\":\"longText\",\"taskKind\":\"proof\"}"},new Question{Gid="num",PaperGid="paper",Position=1,Type="fill",Stem="数值",Answer="12",Score=10,ResponseJson="{\"kind\":\"number\",\"number\":{\"unit\":\"cm\",\"requireUnit\":true}}"});
            await db.SaveChangesAsync();rev=(await db.Papers.SingleAsync()).ContentRev;
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;foreign=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var clock=new Clock(Api.Now());var builder=WebApplication.CreateBuilder();if(realHttp)builder.WebHost.UseKestrel(k=>k.Listen(IPAddress.Loopback,0));else builder.WebHost.UseTestServer();builder.Logging.ClearProviders();builder.Services.AddDbContext<QBankDbContext>(configure);builder.Services.AddSingleton<TimeProvider>(clock);if(rollbackMode>0)builder.Services.AddHostedService<MathTimedExpiryWorker>();
        await using var app=builder.Build();app.MapMathTimedReceiptEndpoints();app.MapPrivateAnswerPageEndpoints();await app.StartAsync();
        using var owner=realHttp?new HttpClient{BaseAddress=new Uri(app.Urls.Single())}:app.GetTestClient();owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        using var other=realHttp?new HttpClient{BaseAddress=new Uri(app.Urls.Single())}:app.GetTestClient();other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",foreign);
        const string root="/v1/client/math-attempts";var start=new{paperGid="paper",contentRev=rev,clientStartId=Guid.NewGuid().ToString("D")};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(root,start)).StatusCode);
        app.Configuration["Training:EnableMathTimedReceipt"]="true";app.Configuration["Training:EnablePrivateAnswerPages"]="true";
        async Task<JsonNode> Json(HttpResponseMessage res){using(res){var raw=await res.Content.ReadAsStringAsync();Assert.True(res.IsSuccessStatusCode,raw);return JsonNode.Parse(raw)!;}}
        var a=await Json(await owner.PostAsJsonAsync(root,start));var record=a["recordGid"]!.GetValue<string>();var t=a["deadlineAt"]!.GetValue<long>();Assert.Equal(record,(await Json(await owner.PostAsJsonAsync(root,start)))["recordGid"]!.GetValue<string>());Assert.DoesNotContain("secret steps",a.ToJsonString());
        if(rollbackMode>0)
        {
            app.Configuration["Training:EnableMathTimedReceipt"]="false";if(rollbackMode==2)app.Configuration["Training:EnablePrivateAnswerPages"]="false";
            var capability=await Json(await owner.GetAsync("/v1/client/math-receipt-capabilities"));Assert.False(capability["enabled"]!.GetValue<bool>());Assert.True(capability["resumeExisting"]!.GetValue<bool>());Assert.True(capability["serverAuthority"]!.GetValue<bool>());
            Assert.False((await Json(await other.GetAsync("/v1/client/math-receipt-capabilities")))["resumeExisting"]!.GetValue<bool>());
            var catalog=await Json(await owner.GetAsync(root+"/catalog"));Assert.False(catalog["newStartsEnabled"]!.GetValue<bool>());Assert.Empty(catalog["papers"]!.AsArray());Assert.Equal(record,Assert.Single(catalog["attempts"]!.AsArray())!["recordGid"]!.GetValue<string>());
            Assert.Empty((await Json(await other.GetAsync(root+"/catalog")))["attempts"]!.AsArray());
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(root,new{paperGid="paper",contentRev=rev,clientStartId=Guid.NewGuid().ToString("D")})).StatusCode);
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await other.PostAsJsonAsync(root,start)).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(root,new{start.paperGid,contentRev=rev+1,start.clientStartId})).StatusCode);
            Assert.Equal(record,(await Json(await owner.PostAsJsonAsync(root,start)))["recordGid"]!.GetValue<string>());
            Assert.True((await Json(await owner.GetAsync(root+"/"+record)))["canReceive"]!.GetValue<bool>());
            if(rollbackMode==2)Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync("/v1/records/unmanaged/questions/step/private-pages")).StatusCode);
        }
        var answer=root+"/"+record+"/answers/";Assert.Equal(HttpStatusCode.NotFound,(await other.PutAsJsonAsync(answer+"step",new{text="foreign",baseRev=0})).StatusCode);
        var text="推导：$x^2+2x+1$\n因此成立";var sent=new{text,baseRev=0};
        var step=await Json(await owner.PutAsJsonAsync(answer+"step",sent));Assert.Equal(1,step["revision"]!.GetValue<int>());
        await Json(await owner.PutAsJsonAsync(answer+"num",new{text="12 cm",baseRev=0}));
        using var image=new SKBitmap(64,40);image.Erase(SKColors.Green);using var png=image.Encode(SKEncodedImageFormat.Png,90);var bytes=png.ToArray();
        var page="/v1/records/"+record+"/questions/step/private-pages";
        async Task<HttpResponseMessage> Put(string id,int baseRev,int order,int count){using var c=new ByteArrayContent(bytes);c.Headers.ContentType=new MediaTypeHeaderValue("image/png");return await owner.PutAsync(page+"/"+id+$"?baseRev={baseRev}&order={order}&expectedPages={count}",c);}
        clock.Millis=t-1;
        var accepted=await Json(await Put("page-before",0,1,2));Assert.Equal(t-1,accepted["pages"]![0]!["receivedAt"]!.GetValue<long>());
        if(realHttp)
        {
            using var delayed=new DelayedContent(bytes);delayed.Headers.ContentType=new MediaTypeHeaderValue("image/png");
            var sending=owner.PutAsync(page+"/stream-late?baseRev=1&order=2&expectedPages=2",delayed);
            try{await delayed.Started.Task.WaitAsync(TimeSpan.FromSeconds(15));clock.Millis=t;}
            finally{delayed.Release.TrySetResult();}
            using var late=await sending;Assert.Equal(HttpStatusCode.Conflict,late.StatusCode);
        }
        clock.Millis=t;
        if(rollbackMode>0)
        {
            // No owner endpoint is called while waiting: verify actual registered background worker freezes while admission is off.
            var frozen=false;for(int i=0;i<80&&!frozen;i++){await Task.Delay(100);await using var db=new QBankDbContext(options.Options);frozen=await db.MathTimedAttempts.AsNoTracking().AnyAsync(x=>x.RecordGid==record&&x.SubmittedAt==t);}
            Assert.True(frozen,"paused admission must not stop background deadline freeze");
        }
        else Assert.Equal(1,await MathTimedExpiryWorker.SweepAsync(app.Services.GetRequiredService<IServiceScopeFactory>(),t));
        Assert.Equal(0,await MathTimedExpiryWorker.SweepAsync(app.Services.GetRequiredService<IServiceScopeFactory>(),t+1000));
        Assert.Equal(HttpStatusCode.Conflict,(await Put("page-after",1,2,2)).StatusCode);
        // Lost response: same exact request and same image already received remains an idempotent lookup after T.
        var replay=await Json(await Put("page-before",0,1,2));Assert.Single(replay["pages"]!.AsArray());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(answer+"step",new{text="late different",baseRev=1})).StatusCode);
        Assert.Equal(1,(await Json(await owner.PutAsJsonAsync(answer+"step",sent)))["revision"]!.GetValue<int>());
        var view=await Json(await owner.PostAsJsonAsync(root+"/"+record+"/submit",new{}));Assert.Equal(t,view["submittedAt"]!.GetValue<long>());Assert.Equal(text,view["questions"]![0]!["text"]!.GetValue<string>());
        Assert.Equal(1,view["questions"]![0]!["result"]!["pendingReview"]!.GetValue<int>());Assert.Equal(10,view["questions"]![1]!["result"]!["earned"]!.GetValue<double>());
        Assert.Contains("secret steps",view.ToJsonString());Assert.Equal(rollbackMode==2?HttpStatusCode.ServiceUnavailable:HttpStatusCode.NotFound,(await other.GetAsync(page)).StatusCode);Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(root+"/"+record)).StatusCode);
        Assert.Equal(t,(await Json(await owner.PostAsJsonAsync(root+"/"+record+"/submit",new{})))["submittedAt"]!.GetValue<long>());
        await using var verify=new QBankDbContext(options.Options);var answers=await verify.RecordAnswers.Where(x=>x.RecordGid==record).ToListAsync();Assert.Equal(2,answers.Count);Assert.Equal(text,answers.Single(x=>x.QuestionGid=="step").UserAnswer);
        var pages=await verify.PrivateAnswerPages.Where(x=>x.RecordGid==record).ToListAsync();Assert.Single(pages);Assert.Equal(bytes,pages[0].Original);Assert.Equal(t-1,pages[0].ReceivedAt);
        if(rollbackMode>0){Assert.Single(await verify.MathTimedAttempts.ToListAsync());var pageResponse=await owner.GetAsync(page+"/page-before");Assert.Equal(HttpStatusCode.OK,pageResponse.StatusCode);Assert.Equal(bytes,await pageResponse.Content.ReadAsByteArrayAsync());}
        var grading=await Assert.ThrowsAsync<InvalidOperationException>(()=>QBank.Server.Grading.GradingService.GradeRecordAsync(verify,"owner",record,"owner",t+1000));
        Assert.Equal("MATH_ALREADY_FROZEN",grading.Message);
        var manifest=await PrivateAnswerPages.GetFrozenManifestAsync(verify,"owner",record,"step");Assert.NotNull(manifest);Assert.Equal(t,manifest.FrozenAt);Assert.Single(manifest.MissingPages);Assert.Empty(await verify.Changes.Where(c=>c.Entity=="record_answer").ToListAsync());
    }
}
