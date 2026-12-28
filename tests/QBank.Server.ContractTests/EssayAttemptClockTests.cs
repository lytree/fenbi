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
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssayAttemptClockTests
{
    private sealed class ControlledClock(long t) : TimeProvider
    {
        public long Millis { get; set; } = t;
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.FromUnixTimeMilliseconds(Millis);
    }

    [Fact]
    public async Task Sqlite_authoritative_clock_start_deadline_expiry_refresh_concurrent_replay()
    {
        var temp = Directory.CreateTempSubdirectory("qbank-essay-clock-");
        try { await Scenario(o => o.UseSqlite($"Data Source={Path.Combine(temp.FullName, "qa.sqlite")};Foreign Keys=True;Pooling=False"), false); }
        finally { temp.Delete(true); }
    }

    [StudyPostgresFact]
    public async Task Postgres_authoritative_clock_same_http_scenario()
    {
        var c = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
            { Pooling = false, SearchPath = "essay_clock_test_" + Guid.NewGuid().ToString("N") };
        await using var con = new NpgsqlConnection(c.ConnectionString);
        await con.OpenAsync();
        var schema = c.SearchPath;
        await using(var create = new NpgsqlCommand($"CREATE SCHEMA {schema}", con)) await create.ExecuteNonQueryAsync();
        try { await Scenario(o => o.UseNpgsql(c.ConnectionString), true); }
        finally { await using var drop = new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE", con); await drop.ExecuteNonQueryAsync(); }
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> configure, bool pg)
    {
        var options = new DbContextOptionsBuilder<QBankDbContext>(); configure(options);
        var clock = new ControlledClock(1_800_000_000_000);
        const string route = "/v1/editor/essay-attempts";
        const string editor = "/v1/editor/papers/paper/essay";
        const string reference = "PRIVATE_REFERENCE_MARKER";
        const string rubric = "PRIVATE_RUBRIC_MARKER";
        string ownerToken, otherToken;
        int paperRev, contentRev, q1Rev, q2Rev;
        await using (var db = new QBankDbContext(options.Options))
        {
            if(pg) await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE essay_attempts;");
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account { Id = "owner", Identifier = "clock-owner" }, new Account { Id = "other", Identifier = "clock-other" });
            db.Libraries.Add(new Library { Gid = "lib", AccountId = "owner", Name = "Synthetic" });
            db.PaperSets.Add(new PaperSet { Gid = "set", LibraryGid = "lib" });
            db.Papers.Add(new Paper { Gid = "paper", SetGid = "set", Name = "Synthetic", DurationMin = 2, TotalScore = 40, ContentRev = 1, Published = false });
            db.Questions.AddRange(new Question { Gid = "q1", PaperGid = "paper", Position = 0, Type = "subjective", Score = 20, Stem = "Frozen q1", Answer = "ordinary reference", GradingJson = "{}" },
                new Question { Gid = "q2", PaperGid = "paper", Position = 1, Type = "subjective", Score = 20, Stem = "Frozen q2" });
            await db.SaveChangesAsync();
            var p = await db.Papers.SingleAsync();
            (paperRev, contentRev)=(p.Rev,p.ContentRev);
            q1Rev=(await db.Questions.SingleAsync(q=>q.Gid=="q1")).Rev;
            q2Rev=(await db.Questions.SingleAsync(q=>q.Gid=="q2")).Rev;
            ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        async Task<WebApplication> App(bool enabled)
        {
            var b = WebApplication.CreateBuilder();
            b.WebHost.UseTestServer(); b.Logging.ClearProviders();
            b.Services.AddDbContext<QBankDbContext>(configure);
            b.Services.AddSingleton<TimeProvider>(clock);
            b.Configuration["Training:EnableEssayConfigurationStorage"] = "true";
            if(enabled)b.Configuration["Training:EnableEssayAttemptClock"]="true";
            var a=b.Build();a.MapEssayConfigurationStorageEndpoints();a.MapEssayAttemptClockEndpoints();a.MapRoleAliases();
            await a.StartAsync();return a;
        }
        HttpClient Client(WebApplication a,string token)
        {
            var c=a.GetTestClient();c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);return c;
        }
        object Start(string key,string mode,string[] selection,int rev=1) =>
            new { paperGid="paper",publishedRevision=rev,clientStartId=key,mode,questionGids=selection,startedAt=1,deadlineAt=2 };
        async Task<JsonNode> Json(HttpResponseMessage r)
        {
            using(r)
            {
                var raw=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,raw);
                Assert.Equal("no-store",r.Headers.CacheControl?.ToString()); return JsonNode.Parse(raw)!;
            }
        }
        var key=Guid.NewGuid().ToString("D");
        string simId, practiceId;
        long start=clock.Millis, deadline=start+120_000;
        await using(var app=await App(false))
        {
            using var owner=Client(app,ownerToken);using var other=Client(app,otherToken);
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route,Start(key,C.Simulation,[]))).StatusCode);
            app.Configuration["Training:EnableEssayAttemptClock"]="true";
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,Start(key,C.Simulation,[]))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(route,Start(key,C.Simulation,[]))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/client/essay-attempts",Start(key,C.Simulation,[]))).StatusCode);
            var spec=new C.Paper("paper",contentRev,2,
                [new("m1",1,"Material",["p1"],[new("p1","Public material")])],
                [new("q1",q1Rev,"summary",["m1"],0,300,2000,[new("point",rubric,1000)],[reference]),
                 new("q2",q2Rev,"essay",["m1"],800,1200,2000)]);
            await Json(await owner.PutAsJsonAsync(editor+"/configuration",new{schemaVersion=1,baseRev=paperRev,baseDraftRev=0,configuration=spec}));
            await Json(await owner.PostAsJsonAsync(editor+"/publish",new{schemaVersion=1,baseRev=paperRev,baseDraftRev=1}));
            Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route,Start(Guid.NewGuid().ToString("D"),C.Simulation,["q1"]))).StatusCode);
            var sim=await Json(await owner.PostAsJsonAsync(route,Start(key,C.Simulation,[])));
            simId=sim["recordGid"]!.GetValue<string>();
            Assert.Equal(start,sim["startedAt"]!.GetValue<long>());
            Assert.Equal(deadline,sim["deadlineAt"]!.GetValue<long>());
            Assert.True(sim["canReceive"]!.GetValue<bool>());
            Assert.False(sim["submissionEnabled"]!.GetValue<bool>());
            Assert.False(sim["learningEnabled"]!.GetValue<bool>());
            Assert.DoesNotContain(reference,sim.ToJsonString());Assert.DoesNotContain(rubric,sim.ToJsonString());
            Assert.Equal(simId,(await Json(await owner.PostAsJsonAsync(route,Start(key,C.Simulation,[]))))["recordGid"]!.GetValue<string>());
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,Start(key,C.Practice,["q1"]))).StatusCode);
            var practice=await Json(await owner.PostAsJsonAsync(route,Start(Guid.NewGuid().ToString("D"),C.Practice,["q2"])));
            practiceId=practice["recordGid"]!.GetValue<string>();Assert.Equal(0,practice["deadlineAt"]!.GetValue<long>());
            Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(route+"/"+simId)).StatusCode);
            var raceKey=Guid.NewGuid().ToString("D");
            var first=owner.PostAsJsonAsync(route,Start(raceKey,C.Practice,["q1"]));
            var second=owner.PostAsJsonAsync(route,Start(raceKey,C.Practice,["q1"]));
            using var r1=await first;using var r2=await second;
            Assert.Contains(HttpStatusCode.OK,new[]{r1.StatusCode,r2.StatusCode});
            Assert.All(new[]{r1.StatusCode,r2.StatusCode},code=>Assert.True(code is HttpStatusCode.OK or HttpStatusCode.Conflict));
            var race=await Json(await owner.PostAsJsonAsync(route,Start(raceKey,C.Practice,["q1"])));
            Assert.NotEqual(simId,race["recordGid"]!.GetValue<string>());
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync(route+"/catalog")).StatusCode);
            app.Configuration["Training:EnableEssaySubmissionPreview"]="true";
            app.Configuration["Training:EnableEssayCatalogPreview"]="true";
            var catalog=await Json(await owner.GetAsync(route+"/catalog"));
            Assert.Single(catalog["papers"]!.AsArray());
            Assert.Equal(2,catalog["papers"]![0]!["questions"]!.AsArray().Count);
            Assert.Equal(3,catalog["attempts"]!.AsArray().Count);
            Assert.DoesNotContain(reference,catalog.ToJsonString());Assert.DoesNotContain(rubric,catalog.ToJsonString());
            Assert.DoesNotContain("Frozen q1",catalog.ToJsonString());Assert.DoesNotContain("Public material",catalog.ToJsonString());
            var foreign=await Json(await other.GetAsync(route+"/catalog"));
            Assert.Empty(foreign["papers"]!.AsArray());Assert.Empty(foreign["attempts"]!.AsArray());
            Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v1/client/essay-attempts/catalog")).StatusCode);
            app.Configuration["Training:EnableEssaySubmissionPreview"]="false";
            clock.Millis=deadline-1;
            Assert.True((await Json(await owner.GetAsync(route+"/"+simId)))["canReceive"]!.GetValue<bool>());
            await using(var db = new QBankDbContext(options.Options))
            {
                Assert.True(await EssayAttemptClock.CanReceiveAsync(db,"owner",simId,deadline-1));
                Assert.False(await EssayAttemptClock.CanReceiveAsync(db,"owner",simId,deadline));
                Assert.Null(await EssayAttemptClock.CanReceiveAsync(db,"owner","legacy",deadline));
                Assert.Null(await EssayAttemptClock.CanReceiveAsync(db,"other",simId,deadline));
                Assert.Equal(3,await db.EssayAttempts.CountAsync());
                Assert.Equal(1,await db.EssayAttempts.CountAsync(a=>a.ClientStartId==raceKey));
                var rows=await db.RecordQuestionSnapshots.Where(r=>r.RecordGid==simId).OrderBy(r=>r.Position).ToListAsync();
                Assert.Equal(2,rows.Count);
                Assert.Contains("Frozen q1",rows[0].ContentJson);Assert.Contains("Public material",rows[0].ContentJson);
                Assert.DoesNotContain(reference,rows[0].ContentJson);Assert.DoesNotContain(rubric,rows[0].ContentJson);
                Assert.DoesNotContain("ordinary reference",rows[0].ContentJson);
                Assert.Empty(await db.RecordAnswers.ToListAsync());
                Assert.False((await db.Papers.SingleAsync()).Published);
            }
            clock.Millis=deadline;
            var expired=await Json(await owner.GetAsync(route+"/"+simId));
            Assert.Equal("locked",expired["state"]!.GetValue<string>());
            Assert.Equal(deadline,expired["lockedAt"]!.GetValue<long>());
            Assert.Equal("deadline",expired["lockReason"]!.GetValue<string>());
            Assert.Equal(2,expired["revision"]!.GetValue<int>());
            Assert.False(expired["canReceive"]!.GetValue<bool>());
        }
        // A fresh web host and database context must preserve the immutable deadline, lock and idempotency key.
        clock.Millis=deadline+1000;
        await using(var app=await App(true))
        {
            using var owner=Client(app,ownerToken);
            var resumed=await Json(await owner.PostAsJsonAsync(route,Start(key,C.Simulation,[])));
            Assert.Equal(simId,resumed["recordGid"]!.GetValue<string>());
            Assert.Equal(deadline,resumed["lockedAt"]!.GetValue<long>());
            Assert.Equal(2,resumed["revision"]!.GetValue<int>());
            var practice=await Json(await owner.GetAsync(route+"/"+practiceId));
            Assert.True(practice["canReceive"]!.GetValue<bool>());
            var locked=await Json(await owner.PostAsync(route+"/"+practiceId+"/lock",null));
            Assert.Equal("manual",locked["lockReason"]!.GetValue<string>());
            Assert.Equal(clock.Millis,locked["lockedAt"]!.GetValue<long>());
            Assert.False(locked["canReceive"]!.GetValue<bool>());
            Assert.Equal(2,(await Json(await owner.PostAsync(route+"/"+practiceId+"/lock",null)))["revision"]!.GetValue<int>());
            await using(var db=new QBankDbContext(options.Options))
            {
                var q=await db.Questions.SingleAsync(q=>q.Gid=="q1");q.Stem="Edited";q.Rev++;
                await db.SaveChangesAsync();
                Assert.False(await EssayAttemptClock.CanReceiveAsync(db,"owner",practiceId,clock.Millis));
            }
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,Start(Guid.NewGuid().ToString("D"),C.Simulation,[]))).StatusCode);
            Assert.Equal(simId,(await Json(await owner.GetAsync(route+"/"+simId)))["recordGid"]!.GetValue<string>());
        }
    }
}