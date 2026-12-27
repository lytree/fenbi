using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;
using S=QBank.Server.Contracts.EssayStudyContract;

namespace QBank.Server.ContractTests;

public sealed class EssayStudyPreviewTests
{
    [Fact]
    public async Task Sqlite_material_notes_manual_outline_strict_gate_and_no_dispatch()
    {
        var dir=Directory.CreateTempSubdirectory("qbank-essay-study-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"qa.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [StudyPostgresFact]
    public async Task Postgres_same_manual_study_http_scenario()
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
            {Pooling=false,SearchPath="essay_study_test_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(cs.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string ownerToken,otherToken;
        const string secretReference="PRIVATE_REFERENCE_DO_NOT_RETURN";
        const string secretRubric="PRIVATE_RUBRIC_DO_NOT_RETURN";
        var spec=new C.Paper("paper",1,120,
            [new("m1",1,"Material 1",["p1"],[new("p1","Public paragraph one")]),new("m2",1,"Material 2",["p2"],[new("p2","Public paragraph two")])],
            [new("q1",1,"summary",["m1"],0,300,2000,[new("point",secretRubric,1000)],[secretReference]),new("q2",1,"analysis",["m1"],0,500,2000)]);
        var frozen=JsonSerializer.Serialize(new{configuration=spec},JsonSerializerOptions.Web);
        var hash=ContentVersioning.Sha256(frozen);
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE essay_study_drafts;");DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="study-owner"},new Account{Id="other",Identifier="study-other"});
            db.EssayConfigurationVersions.Add(new(){AccountId="owner",PaperGid="paper",Revision=1,PaperContentRev=1,SnapshotJson=frozen,SnapshotHash=hash,PublishedAt=1});
            foreach(var (id,mode,state,status,question) in new[]{
                ("practice","practice","active","ongoing","q1"),("simulation","simulation","active","ongoing","q2"),
                ("locked","simulation","locked","ongoing","q2"),("review","simulation","submitted","done","q2")})
            {
                db.EssayAttempts.Add(new(){AccountId="owner",RecordGid=id,ClientStartId=Guid.NewGuid().ToString("D"),
                    PaperGid="paper",ConfigRevision=1,ConfigHash=hash,Mode=mode,State=state,StartedAt=1,DeadlineAt=2});
                db.Records.Add(new(){Gid=id,AccountId="owner",PaperGid="paper",Status=status,Score=id=="review"?7:0});
                db.RecordItems.Add(new(){RecordGid=id,QuestionGid=question,Position=0});
            }
            await db.SaveChangesAsync();
            ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var b=WebApplication.CreateBuilder();b.WebHost.UseTestServer();b.Logging.ClearProviders();b.Services.AddDbContext<QBankDbContext>(configure);
        var fake=new FakeStudyHandler();b.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>fake);
        b.Configuration["Training:EnableEssayAttemptClock"]="true";
        b.Configuration["QBANK_AI_BASE_URL"]="https://synthetic-user:secret@example.invalid/v1?key=secret";
        b.Configuration["QBANK_AI_MODEL"]="test-model";
        await using var app=b.Build();app.MapEssayStudyPreviewEndpoints();app.MapRoleAliases();await app.StartAsync();
        using var own=app.GetTestClient();own.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
        using var other=app.GetTestClient();other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        string Path(string id,string q)=>"/v1/editor/essay-attempts/"+id+"/study/"+q;
        async Task<JsonNode> Json(HttpResponseMessage r)
        {
            using(r){var raw=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,raw);
                Assert.Equal("no-store",r.Headers.CacheControl?.ToString());Assert.DoesNotContain(secretReference,raw);Assert.DoesNotContain(secretRubric,raw);
                return JsonNode.Parse(raw)!;}
        }
        var doc=new S.Document([new(new("m2","p2"),"evidence","Manual note")],
            [new("node1","论点","人工提纲",[new("m2","p2"),new("m1","p1")])]);
        object Body(S.Document d,int r=0)=>new{schemaVersion=1,configRevision=1,baseRev=r,document=d};
        object Preview(int r=1,string action="outline_review")=>new{schemaVersion=1,configRevision=1,baseRev=r,action};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await own.GetAsync(Path("practice","q1"))).StatusCode);
        app.Configuration["Training:EnableEssayStudyPreview"]="true";
        foreach(var id in new[]{"simulation","locked"})
        {
            var path=Path(id,"q2");
            Assert.Equal(HttpStatusCode.Conflict,(await own.GetAsync(path)).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await own.PutAsJsonAsync(path,Body(doc))).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(path+"/ai-preview",Preview())).StatusCode);
        }
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(Path("practice","q1"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await own.GetAsync(Path("practice","q2"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await own.GetAsync("/v1/client/essay-attempts/practice/study/q1")).StatusCode);
        var practice=Path("practice","q1");
        var initial=await Json(await own.GetAsync(practice));
        Assert.Single(initial["suggestedMaterialGids"]!.AsArray());Assert.Equal("m1",initial["suggestedMaterialGids"]![0]!.GetValue<string>());
        Assert.Equal(2,initial["materials"]!.AsArray().Count);
        Assert.Equal(HttpStatusCode.BadRequest,(await own.PutAsJsonAsync(practice,Body(doc with{Selections=[new(new("m2","foreign"),"x","x")]}))).StatusCode);
        Assert.Equal(1,(await Json(await own.PutAsJsonAsync(practice,Body(doc))))["revision"]!.GetValue<int>());
        Assert.Equal(1,(await Json(await own.PutAsJsonAsync(practice,Body(doc))))["revision"]!.GetValue<int>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PutAsJsonAsync(practice,Body(doc with{Selections=[]}))).StatusCode);
        var saved=await Json(await own.GetAsync(practice));
        Assert.Equal("Manual note",saved["document"]!["selections"]![0]!["note"]!.GetValue<string>());
        Assert.Equal("m2",saved["document"]!["outline"]![0]!["references"]![0]!["materialGid"]!.GetValue<string>());
        Assert.Equal("m1",saved["document"]!["outline"]![0]!["references"]![1]!["materialGid"]!.GetValue<string>());
        var preview=await Json(await own.PostAsJsonAsync(practice+"/ai-preview",Preview()));
        Assert.True(preview["requiresExplicitConsent"]!.GetValue<bool>());Assert.False(preview["dispatchEnabled"]!.GetValue<bool>());
        Assert.Equal("https://example.invalid",preview["targetService"]!.GetValue<string>());Assert.DoesNotContain("secret",preview.ToJsonString());
        var fingerprint=preview["fingerprint"]!.GetValue<string>();
        app.Configuration["QBANK_AI_MODEL"]="another-model";
        Assert.NotEqual(fingerprint,(await Json(await own.PostAsJsonAsync(practice+"/ai-preview",Preview())))["fingerprint"]!.GetValue<string>());
        // Actual dispatch remains feature-gated; synthetic transport intercepts every request.
        object Dispatch(string token,bool confirmed=true,string action="outline_review",int rev=1)=>new{schemaVersion=1,configRevision=1,baseRev=rev,action,previewToken=token,confirmed};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch("x"))).StatusCode);
        app.Configuration["Training:EnableEssayStudyAiDispatch"]="true";
        app.Configuration["AI:Grading:Local:BaseUrl"]="https://synthetic-study.invalid/v1";
        app.Configuration["AI:Grading:Local:ApiKey"]="test-only";
        app.Configuration["AI:Grading:Local:Model"]="synthetic-study";
        var consent=await Json(await own.PostAsJsonAsync(practice+"/ai-preview",Preview()));
        var token=consent["previewToken"]!.GetValue<string>();Assert.True(consent["dispatchEnabled"]!.GetValue<bool>());
        Assert.Empty(fake.Bodies);
        Assert.Equal(HttpStatusCode.BadRequest,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token,false))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token,action:"material_analysis"))).StatusCode);
        app.Configuration["AI:Grading:Local:Model"]="changed";
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token))).StatusCode);
        app.Configuration["AI:Grading:Local:Model"]="synthetic-study";
        Assert.Empty(fake.Bodies);
        var ai=await Json(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token)));Assert.True(ai["advisoryOnly"]!.GetValue<bool>());
        Assert.False(ai["stored"]!.GetValue<bool>());Assert.Equal("Synthetic suggestion",ai["suggestions"]![0]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token))).StatusCode);
        var sent=Assert.Single(fake.Bodies);Assert.Contains("Public paragraph two",sent);Assert.Contains("Public paragraph one",sent);
        Assert.DoesNotContain(secretReference,sent);Assert.DoesNotContain(secretRubric,sent);
        Assert.Equal("Manual note",(await Json(await own.GetAsync(practice)))["document"]!["selections"]![0]!["note"]!.GetValue<string>());
        // One-time approved suggestion can arrive after another client changes the note;
        // no advice is returned for the new revision, and neither note nor score is overwritten.
        fake.PauseNext=true;
        var consent2=await Json(await own.PostAsJsonAsync(practice+"/ai-preview",Preview()));
        var token2=consent2["previewToken"]!.GetValue<string>();
        var inflight=own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token2));
        try{
            await fake.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var revised=doc with{Selections=[new(new("m2","p2"),"evidence","Other device note")]};
            Assert.Equal(2,(await Json(await own.PutAsJsonAsync(practice,Body(revised,1))))["revision"]!.GetValue<int>());
        }finally{fake.Release.TrySetResult();}
        using var stale=await inflight;
        Assert.Equal(HttpStatusCode.Conflict,stale.StatusCode);
        Assert.Contains("ESSAY_STUDY_STALE_RESULT",await stale.Content.ReadAsStringAsync());
        Assert.Equal("Other device note",(await Json(await own.GetAsync(practice)))["document"]!["selections"]![0]!["note"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(practice+"/ai-dispatch",Dispatch(token2))).StatusCode);
        var review=Path("review","q2");
        Assert.Equal(2,(await Json(await own.GetAsync(review)))["suggestedMaterialGids"]!.AsArray().Count);
        Assert.Equal(1,(await Json(await own.PutAsJsonAsync(review,Body(doc))))["revision"]!.GetValue<int>());
        var a=own.PutAsJsonAsync(review,Body(doc with{Outline=[]},1));
        var c=own.PutAsJsonAsync(review,Body(doc with{Selections=[]},1));
        using var ar=await a;using var cr=await c;
        Assert.Equal(new[]{HttpStatusCode.OK,HttpStatusCode.Conflict},new[]{ar.StatusCode,cr.StatusCode}.OrderBy(s=>(int)s));
        await using var finalDb=new QBankDbContext(options.Options);
        Assert.Equal(2,await finalDb.EssayStudyDrafts.CountAsync());
        Assert.Equal(7,(await finalDb.Records.SingleAsync(r=>r.Gid=="review")).Score);
        Assert.Empty(await finalDb.RecordAnswers.ToListAsync());Assert.Empty(await finalDb.Changes.ToListAsync());
    }
    private sealed class FakeStudyHandler:HttpMessageHandler
    {
        public List<string> Bodies {get;}=[];
        public bool PauseNext {get;set;}
        public TaskCompletionSource Started {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            Assert.Equal("https://synthetic-study.invalid/v1/chat/completions",request.RequestUri!.AbsoluteUri);
            Bodies.Add(await request.Content!.ReadAsStringAsync(ct));
            if(PauseNext){PauseNext=false;Started.TrySetResult();await Release.Task.WaitAsync(ct);}
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new{choices=new[]{new{message=new{content=JsonSerializer.Serialize(new{suggestions=new[]{"Synthetic suggestion"}})}}}})};
        }
    }
}