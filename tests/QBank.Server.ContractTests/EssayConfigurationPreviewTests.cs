using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssayConfigurationPreviewTests
{
    [Fact]
    public async Task Editor_preview_manual_config_checks_actual_question_revision_and_owner_without_publishing()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await sql.OpenAsync();
        var builder=WebApplication.CreateBuilder();
        builder.Logging.ClearProviders(); builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        var app=builder.Build();
        await using(app)
        {
            app.MapEssayConfigurationEndpoints(); app.MapRoleAliases(); await app.StartAsync();
            string ownerToken,otherToken; int baseRev, contentRev, qRev1, qRev2;
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                await db.Database.EnsureCreatedAsync();
                db.Accounts.AddRange(new Account{Id="owner",Identifier="essay-owner"},new Account{Id="other",Identifier="essay-other"});
                db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="合成题库"});
                db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib",Title="合成套卷"});
                db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="合成申论",DurationMin=150,TotalScore=40,Published=false});
                db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Stem="原创题1",Score=20},
                    new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Stem="原创题2",Score=20});
                await db.SaveChangesAsync();
                var paper=await db.Papers.AsNoTracking().SingleAsync();
                baseRev=paper.Rev;contentRev=paper.ContentRev;
                qRev1=(await db.Questions.AsNoTracking().SingleAsync(x=>x.Gid=="q1")).Rev;
                qRev2=(await db.Questions.AsNoTracking().SingleAsync(x=>x.Gid=="q2")).Rev;
                ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
                otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
            }
            var spec=new C.Paper("paper",contentRev,150,[new("m1",1,"合成材料",["p1"])],
                [new("q1",qRev1,"summary",["m1"],0,300,2000,[new("a","要点",2000)],["原创参考"]),
                 new("q2",qRev2,"essay",["m1"],800,1200,2000,[new("a","要点",2000)],["原创参考"])]);
            object Body(C.Paper p,int? rev=null)=>new{schemaVersion=1,baseRev=rev??baseRev,configuration=p};
            const string route="/v1/editor/papers/paper/essay/validate";
            using var owner=app.GetTestClient(); using var other=app.GetTestClient(); using var anonymous=app.GetTestClient();
            owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
            other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
            Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsJsonAsync(route,Body(spec))).StatusCode);
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route,Body(spec))).StatusCode);
            app.Configuration["Training:EnableEssayConfigurationPreview"]="true";
            Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(route,Body(spec))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/client/papers/paper/essay/validate",Body(spec))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/papers/paper/essay/validate",Body(spec))).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,Body(spec,baseRev+1))).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,Body(spec with{Revision=contentRev+1}))).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route,new{schemaVersion=2,baseRev,configuration=spec})).StatusCode);

            async Task<JsonNode> Validate(C.Paper p)
            {
                using var response=await owner.PostAsJsonAsync(route,Body(p));
                response.EnsureSuccessStatusCode();
                return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
            }
            var valid=await Validate(spec);
            Assert.True(valid["valid"]!.GetValue<bool>(),valid.ToJsonString());
            Assert.True(valid["previewOnly"]!.GetValue<bool>());
            Assert.False(valid["readyToPublish"]!.GetValue<bool>());
            var missing=await Validate(spec with{Questions=[spec.Questions[0] with{Kind="",Revision=qRev1+1,MaterialGids=["absent"]}]});
            Assert.False(missing["valid"]!.GetValue<bool>());
            var items=missing["issues"]!.AsArray();
            Assert.Contains(items,i=>i!["questionGid"]!.GetValue<string>()=="q1" && i["code"]!.GetValue<string>()=="MISSING_KIND");
            Assert.Contains(items,i=>i!["questionGid"]!.GetValue<string>()=="q1" && i["code"]!.GetValue<string>()=="QUESTION_VERSION_CHANGED");
            Assert.Contains(items,i=>i!["questionGid"]!.GetValue<string>()=="q2" && i["code"]!.GetValue<string>()=="MISSING_QUESTION_CONFIGURATION" && i["position"]!.GetValue<int>()==1);
            var wrong=await Validate(spec with{Questions=[..spec.Questions,new C.Question("foreign",1,"summary",["m1"],0,300,1000,[new("a","要点",1000)],["参考"])]});
            Assert.Contains(wrong["issues"]!.AsArray(),i=>i!["questionGid"]!.GetValue<string>()=="foreign"&&i["code"]!.GetValue<string>()=="QUESTION_NOT_IN_PAPER");
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var paper=await db.Papers.AsNoTracking().SingleAsync();
                Assert.False(paper.Published);
                Assert.Equal(baseRev,paper.Rev);
                Assert.Equal(contentRev,paper.ContentRev);
                Assert.Equal("",paper.ConfigJson);
                Assert.Empty(await db.Records.ToListAsync());
            }
        }
    }
}
