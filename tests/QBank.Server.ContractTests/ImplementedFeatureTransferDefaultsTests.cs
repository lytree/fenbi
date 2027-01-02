using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ImplementedFeatureTransferDefaultsTests
{
    [Fact]
    public async Task Sqlite_default_personal_learning_package_still_requires_owner_and_explicit_apply()
    {
        await using var sql = new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await sql.OpenAsync();
        await Scenario(o => o.UseSqlite(sql), false);
    }

    [StudyPostgresFact]
    public async Task Postgres_default_personal_learning_package_same_owner_contract()
    {
        var cs = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        { Pooling = false, SearchPath = "feature_transfer_" + Guid.NewGuid().ToString("N") };
        await using var pg = new NpgsqlConnection(cs.ConnectionString);
        await pg.OpenAsync();
        await using (var create = new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}", pg)) await create.ExecuteNonQueryAsync();
        try { await Scenario(o => o.UseNpgsql(cs.ConnectionString), true); }
        finally
        {
            // Only the uniquely created, synthetic test schema is dropped.
            await using var drop = new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE", pg);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> configure, bool pg)
    {
        const string ownGid = "qa-personal-owner-record", otherGid = "qa-personal-other-record";
        const string route = "/v1/learning-package";
        var builder = WebApplication.CreateBuilder();
        ImplementedFeatureDefaults.Apply(builder.Configuration);
        builder.Logging.ClearProviders();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app = builder.Build();
        app.MapLearningTransfer();
        await app.StartAsync();
        string token, foreign;
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            if (pg) await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account { Id = "owner", Identifier = "personal-owner" }, new Account { Id = "other", Identifier = "personal-other" });
            db.Records.AddRange(new RecordRow { AccountId = "owner", Gid = ownGid, PaperGid = "p", Status = "done", ClientSessionId = ownGid, SubmissionId = ownGid },
                new RecordRow { AccountId = "other", Gid = otherGid, PaperGid = "p", Status = "done", ClientSessionId = otherGid, SubmissionId = otherGid });
            db.RecordAnswers.AddRange(new RecordAnswerRow { RecordGid = ownGid, QuestionGid = "q", UserAnswer = "A" },
                new RecordAnswerRow { RecordGid = otherGid, QuestionGid = "q", UserAnswer = "B" });
            await db.SaveChangesAsync();
            token = (await Accounts.IssueTokenAsync(db, "owner", Api.Now())).AccessToken;
            foreign = (await Accounts.IssueTokenAsync(db, "other", Api.Now())).AccessToken;
        }
        using var owner = app.GetTestClient();
        using var other = app.GetTestClient();
        using var anon = app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        other.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", foreign);
        async Task<JsonElement> Read(HttpResponseMessage response)
        {
            using (response) { response.EnsureSuccessStatusCode(); return await response.Content.ReadFromJsonAsync<JsonElement>(); }
        }
        async Task CheckUnchanged()
        {
            using var scope = app.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(2, await db.Records.CountAsync());
            Assert.Equal(2, await db.RecordAnswers.CountAsync());
            Assert.Equal("owner", (await db.Records.SingleAsync(r => r.Gid == ownGid)).AccountId);
            Assert.Equal("other", (await db.Records.SingleAsync(r => r.Gid == otherGid)).AccountId);
        }
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync(route)).StatusCode);
        var ownPackage = await Read(await owner.GetAsync(route));
        Assert.Equal(1, ownPackage.GetProperty("study").GetProperty("schemaVersion").GetInt32());
        Assert.Contains(ownGid, ownPackage.GetRawText());
        Assert.DoesNotContain(otherGid, ownPackage.GetRawText());
        var foreignPackage = await Read(await other.GetAsync(route));
        Assert.Contains(otherGid, foreignPackage.GetRawText());
        Assert.DoesNotContain(ownGid, foreignPackage.GetRawText());
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsJsonAsync(route + "?apply=true", ownPackage)).StatusCode);
        var preview = await Read(await owner.PostAsJsonAsync(route + "?apply=false", ownPackage));
        Assert.False(preview.GetProperty("committed").GetBoolean());
        Assert.Equal(0, preview.GetProperty("added").GetInt32());
        await CheckUnchanged();
        var foreignPreview = await Read(await other.PostAsJsonAsync(route + "?apply=false", ownPackage));
        Assert.False(foreignPreview.GetProperty("committed").GetBoolean());
        Assert.Contains(foreignPreview.GetProperty("conflicts").EnumerateArray(), x => x.GetProperty("reason").GetString() == "TARGET_RECORD_CONFLICT");
        Assert.Equal(0, foreignPreview.GetProperty("addedRecords").GetInt32());
        await CheckUnchanged();
        var tampered = JsonNode.Parse(ownPackage.GetRawText())!.AsObject();
        var parent = tampered["items"]!.AsArray().Single(x => x!["entity"]!.GetValue<string>() == "record")!;
        parent["payload"]!["settingsJson"] = "{\"token\":\"synthetic-only\"}";
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.PostAsJsonAsync(route + "?apply=true", tampered)).StatusCode);
        var applied = await Read(await owner.PostAsJsonAsync(route + "?apply=true", ownPackage));
        Assert.True(applied.GetProperty("committed").GetBoolean());
        Assert.Equal(0, applied.GetProperty("added").GetInt32());
        Assert.Empty(applied.GetProperty("conflicts").EnumerateArray());
        await CheckUnchanged();
        app.Configuration["Study:EnableStudyTransfer"] = "false";
        Assert.False((await Read(await owner.GetAsync(route))).TryGetProperty("study", out _));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await owner.PostAsJsonAsync(route + "?apply=false", ownPackage)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await owner.PostAsJsonAsync(route + "?apply=true", ownPackage)).StatusCode);
        await CheckUnchanged();
    }
}
