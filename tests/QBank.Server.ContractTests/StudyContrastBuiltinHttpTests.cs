using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Rendering;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Storage;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyContrastBuiltinHttpTests
{
    [Fact]
    public async Task Builtin_catalog_survives_repeated_reads_owner_switch_concurrent_reads_and_fold_preflight()
    {
        // Built-in repository asset + synthetic account-only file SQLite. Never reads real user data.
        var temp=Path.Combine(Path.GetTempPath(),"Fenbi-M5-Builtin-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();
        builder.WebHost.UseTestServer();
        builder.Configuration["Study:EnableContrast"]="true";
        builder.Configuration["Study:EnableStudyExports"]="true";
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite("Data Source="+Path.Combine(temp,"qa.db")+";Foreign Keys=True"));
        builder.Services.AddSingleton(new MediaStore(Path.Combine(temp,"media")));
        var app=builder.Build();
        await using(app)
        {
            app.MapStudyContrastLearningReads(StudyContrastKeyStore.LoadAsync);
            app.MapStudyExportEndpoints();
            string a,b;
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                await db.Database.EnsureCreatedAsync();
                await db.Database.ExecuteSqlRawAsync("CREATE TABLE IF NOT EXISTS study_contrast_proof_key(id INTEGER PRIMARY KEY,secret TEXT NOT NULL)");
                db.Accounts.AddRange(new Account{Id="a",Identifier="a"},new Account{Id="b",Identifier="b"});
                await db.SaveChangesAsync();
                a=(await Accounts.IssueTokenAsync(db,"a",Api.Now())).AccessToken;
                b=(await Accounts.IssueTokenAsync(db,"b",Api.Now())).AccessToken;
            }
            await app.StartAsync();
            using var clientA=app.GetTestClient();using var clientB=app.GetTestClient();
            clientA.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",a);
            clientB.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",b);
            const string route="/v1/study/contrast/groups";
            async Task<JsonNode> Read(HttpClient client)
            {
                var response=await client.GetAsync(route);
                Assert.Equal(HttpStatusCode.OK,response.StatusCode);
                return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
            }
            var first=await Read(clientA);
            var second=await Read(clientA);
            Assert.Equal(first.ToJsonString(),second.ToJsonString());
            var another=await Read(clientB);
            Assert.Equal("legacy",first["source"]!.GetValue<string>());
            Assert.Equal(0,first["contentRev"]!.GetValue<int>());
            var groups=first["groups"]!.AsArray();
            Assert.NotEmpty(groups);Assert.Equal(groups.Count,another["groups"]!.AsArray().Count);
            var group=groups[0]!["group"]!;
            var word=group["members"]![0]!;
            var proof=groups[0]!["memberProofs"]![word["wordId"]!.GetValue<string>()]!.GetValue<string>();
            Assert.Equal(64,proof.Length);
            Assert.NotEqual(group["groupGid"]!.GetValue<string>(),another["groups"]![0]!["group"]!["groupGid"]!.GetValue<string>());
            // Editable default clones do not mutate or reparent the cached read-only root.
            var editable=ReciteContent.Default("words");
            editable["words"]!.AsArray().Clear();
            Assert.NotEmpty(ReciteContent.ReadOnlyDefault("words")["words"]!.AsArray());
            var concurrent=await Task.WhenAll(Read(clientA),Read(clientB),Read(clientA),Read(clientB));
            Assert.Equal(first.ToJsonString(),concurrent[0].ToJsonString());
            Assert.Equal(another.ToJsonString(),concurrent[1].ToJsonString());
            var body=new{template="fold-memorization",templateVersion="study-fold-v1",refs=new[]{
                new StudyFoldReference("legacy",group["groupGid"]!.GetValue<string>(),0,
                    group["contentHash"]!.GetValue<string>(),word["wordId"]!.GetValue<string>())},options=new{includePersonalNotes=false}};
            var preflight=await clientA.PostAsJsonAsync("/v1/study/exports/preflight",body);
            Assert.Equal(HttpStatusCode.OK,preflight.StatusCode);
            Assert.True(JsonNode.Parse(await preflight.Content.ReadAsStringAsync())!["ready"]!.GetValue<bool>());
            var foreign=await clientB.PostAsJsonAsync("/v1/study/exports/preflight",body);
            Assert.False(JsonNode.Parse(await foreign.Content.ReadAsStringAsync())!["ready"]!.GetValue<bool>());
            Assert.False(Directory.Exists(Path.Combine(temp,"cache","study-export-jobs-v1")));
            await app.StopAsync();
        }
    }
}
