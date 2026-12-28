using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Grading;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssayGradingPreviewTests
{
    [Fact]
    public async Task SQLite_specialized_essay_scope_and_scores_are_frozen_and_private()
    {
        await using var conn=new SqliteConnection("Data Source=:memory:");await conn.OpenAsync();
        await Scenario(o=>o.UseSqlite(conn),false);
    }
    [StudyPostgresFact]
    public async Task Postgres_specialized_essay_scope_and_scores_are_frozen_and_private()
    {
        var b=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
            {Pooling=false,SearchPath="essaygrade_qa_"+Guid.NewGuid().ToString("N")};
        await using var connection=new NpgsqlConnection(b.ConnectionString);await connection.OpenAsync();
        await using(var create=new NpgsqlCommand("CREATE SCHEMA "+b.SearchPath,connection))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(b.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand("DROP SCHEMA "+b.SearchPath+" CASCADE",connection);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Configuration["Training:EnableEssayAttemptClock"]="true";builder.Configuration["Training:EnableEssaySubmissionPreview"]="true";
        builder.Configuration["Training:EnableEssayGradingPreview"]="true";builder.Configuration["AI:BaseUrl"]="https://mock.invalid/v1";
        builder.Configuration["AI:ApiKey"]="test-only";builder.Configuration["AI:Model"]="mock";
        int calls=0;
        builder.Services.AddDbContext<QBankDbContext>(configure);
        builder.Services.AddSingleton(new MediaStore(Path.GetTempPath()));
        builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new Fake(()=>Interlocked.Increment(ref calls)));
        await using var app=builder.Build();app.MapEditorEndpoints();app.MapRecordEndpoints();app.MapRoleAliases();
        string token,otherToken;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            DatabaseSetup.Initialize(db);if(!pg)db.EnsureExtraSchema();
            db.Accounts.AddRange(new Account{Id="owner",Identifier="owner"},new Account{Id="other",Identifier="other"});
            var spec=new C.Paper("paper",1,30,
                [new("m1",1,"材料一",["p1"],[new("p1","仅属于材料一的合成正文")]),
                 new("m2",1,"材料二",["p2"],[new("p2","仅属于材料二的合成正文")])],
                [new("q1",1,"summary",["m1"],0,1000,2000),
                 new("q2",1,"analysis",["m1"],0,1000,2000,ReferenceAnswers:["冻结参考"] )]);
            Assert.Empty(C.Validate(spec));
            var config=JsonSerializer.Serialize(new{schemaVersion=1,configuration=spec,questions=Enumerable.Range(1,2).Select(i=>new{gid=$"q{i}",rev=1,position=i-1,type="subjective",score=20,stem="合成题"+i})},JsonSerializerOptions.Web);
            var hash=ContentVersioning.Sha256(config);
            db.EssayConfigurationVersions.Add(new(){AccountId="owner",PaperGid="paper",Revision=1,PaperContentRev=1,SnapshotJson=config,SnapshotHash=hash,PublishedAt=1});
            db.Records.Add(new RecordRow{Gid="essay-record",PaperGid="paper",AccountId="owner",Status="done",Scope="essay",Rev=1,FullScore=40,
                ContentFingerprint=hash,GradingStatus="pending_review",SubmittedAt=100});
            db.EssayAttempts.Add(new(){AccountId="owner",RecordGid="essay-record",PaperGid="paper",ConfigRevision=1,ConfigHash=hash,
                State=EssayAttemptSubmission.Submitted,Revision=3,Mode=C.Simulation,SelectionJson="""["q1","q2"]""",StartedAt=1,DeadlineAt=100,LockedAt=100});
            for(int i=1;i<=2;i++)
            {
                var q=new Question{Gid=$"q{i}",PaperGid="paper",Type="subjective",Stem="合成题"+i,Subject="申论",Score=20,Rev=1};
                var snap=await RecordEvidence.FreezeQuestionAsync(db,"essay-record",q,i-1,20);
                db.RecordItems.Add(new RecordItemRow{RecordGid="essay-record",QuestionGid=q.Gid,Position=i-1,ContentFingerprint=snap.ContentFingerprint});
                db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="essay-record",QuestionGid=q.Gid,Position=i-1,Full=20,Rev=1,
                    UserAnswer="我的答卷",PendingReview=1,ReviewStatus="pending_review"});
            }
            await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        await app.StartAsync();using var owner=app.GetTestClient();using var other=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        const string baseRoute="/v1/editor/essay-attempts/essay-record/questions/";
        string route=baseRoute+"q2/grading";
        var body=new{baseRev=1,reportMode="simple"};
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v1/records/essay-record")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v1/grading/records/essay-record")).StatusCode);
        using var detail=await owner.GetAsync(route);Assert.True(detail.IsSuccessStatusCode,await detail.Content.ReadAsStringAsync());
        using var detailJson=JsonDocument.Parse(await detail.Content.ReadAsStringAsync());
        Assert.Equal("冻结参考",detailJson.RootElement.GetProperty("referenceAnswer").GetString());
        Assert.Equal(new[]{"m1","m2"},detailJson.RootElement.GetProperty("binding").GetProperty("availableMaterialGids").EnumerateArray().Select(m=>m.GetString()).ToArray());
        app.Configuration["Training:EnableEssayGradingPreview"]="false";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route+"/suggest/preview",body)).StatusCode);
        app.Configuration["Training:EnableEssayGradingPreview"]="true";
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/grading/records/essay-record/questions/q2/suggest/preview",body)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(route+"/suggest/preview",body)).StatusCode);
        using var analysis=await owner.PostAsJsonAsync(route+"/suggest/preview",body);
        Assert.True(analysis.IsSuccessStatusCode,await analysis.Content.ReadAsStringAsync());
        using var defaultAnalysis=JsonDocument.Parse(await analysis.Content.ReadAsStringAsync());
        Assert.Equal(2,defaultAnalysis.RootElement.GetProperty("materialCount").GetInt32());
        using var summary=await owner.PostAsJsonAsync(baseRoute+"q1/grading/suggest/preview",body);
        Assert.True(summary.IsSuccessStatusCode,await summary.Content.ReadAsStringAsync());
        using var defaultSummary=JsonDocument.Parse(await summary.Content.ReadAsStringAsync());
        Assert.Equal(1,defaultSummary.RootElement.GetProperty("materialCount").GetInt32());
        var overrideBody=new{baseRev=1,reportMode="simple",materialGids=new[]{"m2"}};
        using var preview=await owner.PostAsJsonAsync(route+"/suggest/preview",overrideBody);
        Assert.True(preview.IsSuccessStatusCode,await preview.Content.ReadAsStringAsync());
        using var p=JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
        var grant=p.RootElement.GetProperty("previewToken").GetString();
        Assert.Equal("m2",p.RootElement.GetProperty("materialGids")[0].GetString());
        Assert.Equal(0,calls);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/suggest",new{baseRev=1,reportMode="simple",materialGids=new[]{"m1"},previewToken=grant})).StatusCode);
        using var suggested=await owner.PostAsJsonAsync(route+"/suggest",new{baseRev=1,reportMode="simple",materialGids=new[]{"m2"},previewToken=grant});
        Assert.True(suggested.IsSuccessStatusCode,await suggested.Content.ReadAsStringAsync());Assert.Equal(1,calls);
        using var d=JsonDocument.Parse(await suggested.Content.ReadAsStringAsync());
        Assert.Equal(0,d.RootElement.GetProperty("answer").GetProperty("earned").GetDouble());
        Assert.Equal(16,d.RootElement.GetProperty("answer").GetProperty("aiSuggestionJson").GetProperty("suggestedScore").GetDouble());
        using var confirmed=await owner.PostAsJsonAsync(route+"/confirm",new{baseRev=2,score=18,comment="人工复核"});
        Assert.True(confirmed.IsSuccessStatusCode,await confirmed.Content.ReadAsStringAsync());
        const string jobs="/v1/editor/essay-attempts/grading/jobs";
        var items=new[]{new{recordGid="essay-record",questionGid="q1",baseRev=1,reportMode="simple",materialGids=new[]{"m1"}}};
        using var batchPreview=await owner.PostAsJsonAsync(jobs+"/preview",new{items});
        Assert.True(batchPreview.IsSuccessStatusCode,await batchPreview.Content.ReadAsStringAsync());
        using var bp=JsonDocument.Parse(await batchPreview.Content.ReadAsStringAsync());
        Assert.Equal("m1",bp.RootElement.GetProperty("items")[0].GetProperty("materialGids")[0].GetString());
        using var batch=await owner.PostAsJsonAsync(jobs,new{items,previewToken=bp.RootElement.GetProperty("previewToken").GetString()});
        Assert.Equal(HttpStatusCode.Accepted,batch.StatusCode);
        using var batchResult=JsonDocument.Parse(await batch.Content.ReadAsStringAsync());var job=batchResult.RootElement.GetProperty("jobId").GetString();
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v2/grading/jobs/"+job)).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await owner.GetAsync(jobs+"/"+job)).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await owner.PostAsJsonAsync(jobs+"/"+job+"/cancel",new{})).StatusCode);
        Assert.Equal(1,calls); // queued-only preview never dispatched in this fixture
        using var zero=await owner.PostAsJsonAsync(baseRoute+"q1/grading/confirm",new{baseRev=1,score=0,comment="人工核对"});
        Assert.True(zero.IsSuccessStatusCode,await zero.Content.ReadAsStringAsync());
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(18,(await db.Records.SingleAsync()).Score);
            Assert.Equal(40,(await db.Records.SingleAsync()).FullScore);
            Assert.Equal("complete",(await db.Records.SingleAsync()).GradingStatus);
            Assert.Empty(await db.Changes.ToListAsync());
            Assert.Empty(await db.Revisions.ToListAsync());
            Assert.Empty(await db.ReviewEvents.ToListAsync());
        }
    }
    private sealed class Fake(Action called):HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            called();using var outer=JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            using var user=JsonDocument.Parse(outer.RootElement.GetProperty("messages")[1].GetProperty("content").GetString()!);
            Assert.Equal("冻结参考",user.RootElement.GetProperty("referenceAnswer").GetString());
            using var materials=JsonDocument.Parse(user.RootElement.GetProperty("sharedMaterial").GetString()!);
            Assert.Equal("m2",materials.RootElement[0].GetProperty("gid").GetString());Assert.Equal(1,materials.RootElement.GetArrayLength());
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new{choices=new[]{new{message=new{content="""{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"合成整体建议"}"""}}}})};
        }
    }
}
