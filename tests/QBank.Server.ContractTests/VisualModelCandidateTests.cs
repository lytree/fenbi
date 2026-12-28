using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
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

namespace QBank.Server.ContractTests;
public sealed class VisualModelCandidateTests
{
    [Fact]
    public async Task Sqlite_local_model_candidate_authorization()
    {
        var temp=Directory.CreateTempSubdirectory("visual-model-qa-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(temp.FullName,"qa.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{temp.Delete(true);}
    }
    [StudyPostgresFact]
    public async Task Postgres_local_model_candidate_authorization()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="visual_model_qa_"+Guid.NewGuid().ToString("N")};
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(connection.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }

    private sealed class FakeModel : HttpMessageHandler
    {
        public int Calls;
        public bool Invalid;
        public string LastBody="";
        public Uri? Target;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken ct)
        {
            Calls++;Target=req.RequestUri;LastBody=await req.Content!.ReadAsStringAsync(ct);
            // No socket; even the configured loopback must not be contacted in test.
            var content=Invalid?"""{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"triangles":[[0,1,2]],"script":"bad"}""":"""{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"triangles":[[0,1,2]]}""";
            var output=JsonSerializer.Serialize(new{model="synthetic-visual",choices=new[]{new{message=new{content}}}});
            return new(HttpStatusCode.OK){Content=new StringContent(output,Encoding.UTF8,"application/json")};
        }
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string token,other;int rev;const string stem="private synthetic question stem NEVER_SEND",answer="private synthetic answer NEVER_SEND";
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="visual-owner"},new Account{Id="other",Identifier="visual-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem=stem,Answer=answer,Material="private synthetic material NEVER_SEND",Score=2});
            await db.SaveChangesAsync();rev=(await db.Questions.SingleAsync()).Rev;
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            other=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var model=new FakeModel();
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        builder.Services.AddHttpClient(VisualModelCandidateEndpoints.HttpClientName).ConfigurePrimaryHttpMessageHandler(()=>model);
        await using var app=builder.Build();app.MapVisualModelCandidateEndpoints();await app.StartAsync();
        using var owner=app.GetTestClient();using var outsider=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);outsider.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",other);
        const string route="/v1/editor/questions/q1/scene/model";
        object Preview(string kind="tetrahedron",int scale=1,int? qrev=null)=>new{schemaVersion=1,questionRev=qrev??rev,solidKind=kind,scale};
        object Dispatch(string grant,int scale=1,bool authorized=true)=>new{schemaVersion=1,questionRev=rev,solidKind="tetrahedron",scale,authorized,authorizationToken=grant};
        async Task<JsonObject> Json(HttpResponseMessage response)
        {
            using(response){var raw=await response.Content.ReadAsStringAsync();Assert.True(response.IsSuccessStatusCode,raw);Assert.True(response.Headers.CacheControl!.NoStore);return JsonNode.Parse(raw)!.AsObject();}
        }
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route+"/preview",Preview())).StatusCode);
        app.Configuration["Training:EnableVisualModelCandidates"]="true";
        app.Configuration["Training:VisualModel:Model"]="synthetic-visual";
        app.Configuration["Training:VisualModel:Endpoint"]="http://example.invalid:18080/v1/chat/completions";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route+"/preview",Preview())).StatusCode);
        app.Configuration["Training:VisualModel:Endpoint"]="http://2130706433:18080/v1/chat/completions";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route+"/preview",Preview())).StatusCode);
        app.Configuration["Training:VisualModel:Endpoint"]="http://127.0.0.1:18080/v1/chat/completions";
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsJsonAsync(route+"/preview",Preview())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await outsider.PostAsJsonAsync(route+"/preview",Preview())).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route+"/preview",new{schemaVersion=1,questionRev=rev,solidKind="tetrahedron",scale=1,stem="secret"})).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/preview",Preview(qrev:rev+1))).StatusCode);
        var p=await Json(await owner.PostAsJsonAsync(route+"/preview",Preview()));
        var grant=p["authorizationToken"]!.GetValue<string>();
        Assert.True(p["candidateOnly"]!.GetValue<bool>());Assert.False(p["publishAllowed"]!.GetValue<bool>());Assert.False(p["questionContentIncluded"]!.GetValue<bool>());
        Assert.Equal(0,model.Calls); // preview, abandonment, cancel are not dispatch
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(grant,authorized:false))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(grant,scale:2))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await outsider.PostAsJsonAsync(route+"/dispatch",Dispatch(grant))).StatusCode);
        Assert.Equal(0,model.Calls);
        var candidate=await Json(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(grant)));
        Assert.Equal(1,model.Calls);Assert.Equal("http://127.0.0.1:18080/v1/chat/completions",model.Target!.AbsoluteUri);
        Assert.True(candidate["candidateOnly"]!.GetValue<bool>());Assert.False(candidate["publishAllowed"]!.GetValue<bool>());Assert.True(candidate["requiresHumanReview"]!.GetValue<bool>());
        Assert.DoesNotContain("NEVER_SEND",model.LastBody);Assert.DoesNotContain("q1",model.LastBody);
        var actual=JsonNode.Parse(model.LastBody)!;var sent=JsonNode.Parse(actual["messages"]![1]!["content"]!.GetValue<string>())!;
        Assert.Equal("tetrahedron",sent["solidKind"]!.GetValue<string>());Assert.Equal(1,sent["scale"]!.GetValue<int>());Assert.Equal(2,sent.AsObject().Count);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(grant))).StatusCode);Assert.Equal(1,model.Calls);
        var second=(await Json(await owner.PostAsJsonAsync(route+"/preview",Preview())))["authorizationToken"]!.GetValue<string>();
        app.Configuration["Training:VisualModel:Endpoint"]="http://127.0.0.1:18081/v1/chat/completions";
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(second))).StatusCode);
        Assert.Equal(1,model.Calls);
        app.Configuration["Training:VisualModel:Endpoint"]="http://127.0.0.1:18080/v1/chat/completions";model.Invalid=true;
        Assert.Equal(HttpStatusCode.BadGateway,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(second))).StatusCode);
        Assert.Equal(2,model.Calls);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/dispatch",Dispatch(second))).StatusCode);Assert.Equal(2,model.Calls);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/client/questions/q1/scene/model/preview",Preview())).StatusCode);
        await using(var db=new QBankDbContext(options.Options))
        {
            Assert.Empty(await db.VisualSceneDrafts.ToListAsync());Assert.Empty(await db.VisualSceneVersions.ToListAsync());
            Assert.Empty(await db.Records.ToListAsync());
            var q=await db.Questions.SingleAsync();Assert.Equal(stem,q.Stem);Assert.Equal(answer,q.Answer);Assert.Equal(rev,q.Rev);
            Assert.False((await db.Papers.SingleAsync()).Published);
        }
    }
}