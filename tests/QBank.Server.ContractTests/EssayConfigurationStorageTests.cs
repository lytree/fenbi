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

public sealed class EssayConfigurationStorageTests
{
    [Fact]
    public async Task Private_editor_draft_persists_and_publication_freezes_exact_version_without_enabling_ordinary_training()
    {
        var temp = Directory.CreateTempSubdirectory("qbank-essay-config-");
        var dbPath = Path.Combine(temp.FullName, "isolated.sqlite");
        try { await Scenario(o => o.UseSqlite($"Data Source={dbPath};Foreign Keys=True;Pooling=False"), false); }
        finally { temp.Delete(true); }
    }

    [StudyPostgresFact]
    public async Task Postgres_private_configuration_migration_and_publication()
    {
        var connection = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        { Pooling = false, SearchPath = "essay_s1_test_" + Guid.NewGuid().ToString("N") };
        var schema = connection.SearchPath;
        await using var pg = new NpgsqlConnection(connection.ConnectionString);
        await pg.OpenAsync();
        await using (var create = new NpgsqlCommand($"CREATE SCHEMA {schema}", pg)) await create.ExecuteNonQueryAsync();
        try { await Scenario(o => o.UseNpgsql(connection.ConnectionString), true); }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE", pg);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> configure, bool pg)
    {
        var builderOptions = new DbContextOptionsBuilder<QBankDbContext>();
        configure(builderOptions);
        var options = builderOptions.Options;
            string token, otherToken; int rev, contentRev, questionRev;
            await using (var db = new QBankDbContext(options))
            {
                if (pg) await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
                else await db.Database.EnsureCreatedAsync();
                // Test additive migration from a database with the original schema and existing content.
                await db.Database.ExecuteSqlRawAsync("DROP TABLE essay_configuration_versions; DROP TABLE essay_configuration_drafts;");
                db.Accounts.AddRange(new Account { Id = "owner", Identifier = "essay_s1" }, new Account { Id = "other", Identifier = "essay_s1_other" });
                db.Libraries.Add(new Library { Gid = "lib", AccountId = "owner", Name = "Synthetic" });
                db.PaperSets.Add(new PaperSet { Gid = "set", LibraryGid = "lib" });
                db.Papers.Add(new Paper { Gid = "paper", SetGid = "set", Name = "Synthetic", DurationMin = 120, TotalScore = 20, ContentRev = 1, Published = false });
                db.Questions.Add(new Question { Gid = "q1", PaperGid = "paper", Position = 0, Type = "subjective", Stem = "Frozen original stem", Score = 20 });
                await db.SaveChangesAsync();
                db.ChangeTracker.Clear();
                DatabaseSetup.Initialize(db);
                db.ChangeTracker.Clear();
                DatabaseSetup.Initialize(db);
                var paper = await db.Papers.SingleAsync();
                (rev, contentRev, questionRev) = (paper.Rev, paper.ContentRev, (await db.Questions.SingleAsync()).Rev);
                Assert.True(contentRev > 0);
                token = (await Accounts.IssueTokenAsync(db, "owner", Api.Now())).AccessToken;
                otherToken = (await Accounts.IssueTokenAsync(db, "other", Api.Now())).AccessToken;
            }

            var builder = WebApplication.CreateBuilder();
            builder.Logging.ClearProviders(); builder.WebHost.UseTestServer();
            builder.Services.AddDbContext<QBankDbContext>(configure);
            await using var app = builder.Build();
            app.MapEssayConfigurationEndpoints();
            app.MapEssayConfigurationStorageEndpoints();
            app.MapRoleAliases();
            await app.StartAsync();
            using var client = app.GetTestClient();
            using var other = app.GetTestClient();
            using var anonymous = app.GetTestClient();
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            other.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", otherToken);
            const string root = "/v1/editor/papers/paper/essay";
            var spec = new C.Paper("paper", contentRev, 120,
                [new("m1", 1, "Material", ["p1", "p2"], [new("p1", "First"), new("p2", "Second")])],
                [new("q1", questionRev, "summary", ["m1"], 0, 300, 2000)]);
            object Body(C.Paper config, int draftRev, int? paperRev = null) => new
                { schemaVersion = 1, baseRev = paperRev ?? rev, baseDraftRev = draftRev, configuration = config };
            object Publish(int draftRev, int? paperRev = null) => new { schemaVersion = 1, baseRev = paperRev ?? rev, baseDraftRev = draftRev };
            async Task<JsonNode> Json(HttpResponseMessage response)
            {
                using (response)
                {
                    var raw = await response.Content.ReadAsStringAsync();
                    Assert.True(response.IsSuccessStatusCode, raw);
                    Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
                    return JsonNode.Parse(raw)!;
                }
            }

            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.GetAsync(root + "/configuration")).StatusCode);
            app.Configuration["Training:EnableEssayConfigurationStorage"] = "true";
            app.Configuration["Training:EnableEssayConfigurationPreview"] = "true";
            Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(root + "/configuration")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync(root + "/configuration")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await other.PutAsJsonAsync(root + "/configuration", Body(spec, 0))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/v1/client/papers/paper/essay/configuration")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/v1/papers/paper/essay/configuration")).StatusCode);

            var empty = await Json(await client.GetAsync(root + "/configuration"));
            Assert.Equal(0, empty["draftRev"]!.GetValue<int>());
            Assert.True((await Json(await client.PostAsJsonAsync(root + "/validate", Body(spec, 0))))["valid"]!.GetValue<bool>());
            Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsJsonAsync(root + "/configuration", Body(spec, 0, rev + 1))).StatusCode);
            var incomplete = spec with { Materials = [spec.Materials[0] with { Paragraphs = null }] };
            var saved = await Json(await client.PutAsJsonAsync(root + "/configuration", Body(incomplete, 0)));
            Assert.Equal(1, saved["draftRev"]!.GetValue<int>());
            Assert.False(saved["readyToPublish"]!.GetValue<bool>());
            Assert.Equal(HttpStatusCode.UnprocessableEntity, (await client.PostAsJsonAsync(root + "/publish", Publish(1))).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsJsonAsync(root + "/configuration", Body(spec, 0))).StatusCode);
            var updated = await Json(await client.PutAsJsonAsync(root + "/configuration", Body(spec, 1)));
            Assert.Equal(2, updated["draftRev"]!.GetValue<int>());
            Assert.True(updated["readyToPublish"]!.GetValue<bool>());
            Assert.Equal(2, (await Json(await client.PutAsJsonAsync(root + "/configuration", Body(spec, 1))))["draftRev"]!.GetValue<int>());
            var publication = await Json(await client.PostAsJsonAsync(root + "/publish", Publish(2)));
            Assert.Equal(2, publication["publishedRevision"]!.GetValue<int>());
            Assert.False(publication["learningEnabled"]!.GetValue<bool>());
            var hash = publication["snapshotHash"]!.GetValue<string>();
            Assert.Equal(hash, (await Json(await client.PostAsJsonAsync(root + "/publish", Publish(2))))["snapshotHash"]!.GetValue<string>());
            var snapshot = await Json(await client.GetAsync(root + "/versions/2"));
            Assert.Equal("Frozen original stem", snapshot["snapshot"]!["questions"]![0]!["stem"]!.GetValue<string>());
            Assert.Equal("Second", snapshot["snapshot"]!["configuration"]!["materials"]![0]!["paragraphs"]![1]!["text"]!.GetValue<string>());
            Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync(root + "/versions/2")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/v1/client/papers/paper/essay/versions/2")).StatusCode);

            // Fresh process-equivalent DbContext and old content cannot see private configuration or new official scores.
            await using (var db = new QBankDbContext(options))
            {
                var paper = await db.Papers.SingleAsync();
                Assert.Equal("", paper.ConfigJson);
                Assert.False(paper.Published);
                Assert.Empty(await db.Records.ToListAsync());
                Assert.Equal(2, (await db.EssayConfigurationDrafts.SingleAsync()).Revision);
                var published = await db.EssayConfigurationVersions.SingleAsync();
                Assert.Equal(hash, ContentVersioning.Sha256(published.SnapshotJson));
                var q = await db.Questions.SingleAsync();
                q.Stem = "Edited later"; q.Rev++;
                await db.SaveChangesAsync();
            }
            Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(root + "/publish", Publish(2))).StatusCode);
            var stale = await Json(await client.GetAsync(root + "/configuration"));
            Assert.True(stale["stale"]!.GetValue<bool>());
            Assert.True(stale["publishedStale"]!.GetValue<bool>());
            Assert.False(stale["readyToPublish"]!.GetValue<bool>());
            Assert.Equal(hash, (await Json(await client.GetAsync(root + "/versions/2")))["snapshotHash"]!.GetValue<string>());
            var currentContent = stale["paperContentRev"]!.GetValue<int>();
            var currentRev = stale["paperRev"]!.GetValue<int>();
            var rebased = spec with { Revision = currentContent, Questions = [spec.Questions[0] with { Revision = questionRev + 1, ReferenceAnswers = ["optional"] }] };
            Assert.Equal(3, (await Json(await client.PutAsJsonAsync(root + "/configuration", Body(rebased, 2, currentRev))))["draftRev"]!.GetValue<int>());
            var next = await Json(await client.PostAsJsonAsync(root + "/publish", Publish(3, currentRev)));
            Assert.NotEqual(hash, next["snapshotHash"]!.GetValue<string>());
            Assert.Equal(hash, (await Json(await client.GetAsync(root + "/versions/2")))["snapshotHash"]!.GetValue<string>());
            // Two independent requests choose different local drafts at the same revision.
            var a = client.PutAsJsonAsync(root + "/configuration", Body(rebased with { DurationMinutes = 130 }, 3, currentRev));
            var b = client.PutAsJsonAsync(root + "/configuration", Body(rebased with { DurationMinutes = 140 }, 3, currentRev));
            using var ar = await a;
            using var br = await b;
            Assert.Equal(new[] { HttpStatusCode.OK, HttpStatusCode.Conflict },
                new[] { ar.StatusCode, br.StatusCode }.OrderBy(code => (int)code));
            await using var finalDb = new QBankDbContext(options);
            Assert.Equal(4, (await finalDb.EssayConfigurationDrafts.SingleAsync()).Revision);
            Assert.Equal(2, await finalDb.EssayConfigurationVersions.CountAsync());
    }
}