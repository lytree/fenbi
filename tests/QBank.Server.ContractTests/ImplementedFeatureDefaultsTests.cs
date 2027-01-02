using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ImplementedFeatureDefaultsTests
{
    private static readonly string[] Open =
    [
        "Study:EnableContrast", "Study:EnableControlledRecovery", "Study:EnablePaceControl", "Study:EnableStudyExports",
        "Training:EnableEssayLearning", "Training:EnableEssayConfigurationStorage", "Training:EnableEssayConfigurationPreview",
        "Training:EnableEssayAttemptClock", "Training:EnableEssaySubmissionPreview", "Training:EnableEssayCatalogPreview",
        "Training:EnableEssayStudyPreview", "Training:EnableEssayGradingPreview", "Training:EnableEssayRecitationPreview",
        "Training:EnablePrivateAnswerPages", "Training:EnableMathTimedReceipt", "Training:EnablePrivateAnswerPackages",
        "Training:EnableVisualScenePreview", "Training:EnableVisualSceneStorage", "Training:EnableVisualMeshSceneStorage",
        "Training:EnableVisualSceneReview", "Training:EnableVisualMeshSceneReview"
    ];
    private static readonly string[] NotOpened =
    [
        "Study:EnableDailyPlan", "Study:EnableStudyTransfer", "Training:EnableEssayStudyAiDispatch",
        "Training:EnableVisualModelCandidates", "Training:EnablePrivateAnswerTransfers",
        "Training:EnablePrivateRecordTransfers", "Training:EnablePrivateMixedRecordTransfers",
        "Training:EnablePrivateAndroidAuthoritativeRecordTransfers"
    ];

    [Fact]
    public void Lowest_priority_defaults_open_only_the_intended_missing_keys()
    {
        using var config = new ConfigurationManager();
        ImplementedFeatureDefaults.Apply(config);
        Assert.All(Open, key => Assert.True(config.GetValue<bool>(key), key));
        Assert.All(NotOpened, key => Assert.Null(config[key]));
        Assert.Null(config["Study:EnableCalcReplay"]); // existing default-on behaviour is unchanged
        Assert.True(EssayLearningEndpoints.Enabled(config));
        Assert.True(MathTimedReceipt.Enabled(config));
    }

    [Fact]
    public void Explicit_host_environment_or_later_overrides_win_including_disabled_dependencies()
    {
        using var config = new ConfigurationManager();
        config.AddInMemoryCollection(Open.ToDictionary(key => key, _ => (string?)"false"));
        ImplementedFeatureDefaults.Apply(config);
        Assert.All(Open, key => Assert.False(config.GetValue<bool>(key), key));
        Assert.False(EssayLearningEndpoints.Enabled(config));
        Assert.False(MathTimedReceipt.Enabled(config));
        config.AddInMemoryCollection(Open.ToDictionary(key => key, _ => (string?)"true"));
        Assert.True(EssayLearningEndpoints.Enabled(config));
        Assert.True(MathTimedReceipt.Enabled(config));
        config["Training:EnablePrivateAnswerPages"] = "false";
        Assert.False(EssayLearningEndpoints.Enabled(config));
        Assert.False(MathTimedReceipt.Enabled(config));
        Assert.All(NotOpened, key => Assert.Null(config[key]));
    }

    [Fact]
    public async Task Default_private_pages_and_personal_package_still_require_auth_owner_and_commitment()
    {
        await using var sql = new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await sql.OpenAsync();
        var builder = WebApplication.CreateBuilder();
        ImplementedFeatureDefaults.Apply(builder.Configuration);
        builder.Logging.ClearProviders();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o => o.UseSqlite(sql));
        await using var app = builder.Build();
        app.MapPrivateAnswerPageEndpoints();
        app.MapPrivateAnswerPackageEndpoints();
        await app.StartAsync();
        string token, foreign;
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account { Id = "owner", Identifier = "defaults-owner" }, new Account { Id = "other", Identifier = "defaults-other" });
            db.Libraries.Add(new() { Gid = "lib", AccountId = "owner", Name = "Synthetic" });
            db.PaperSets.Add(new() { Gid = "set", LibraryGid = "lib", Title = "Synthetic" });
            db.Papers.Add(new() { Gid = "paper", SetGid = "set", Name = "Synthetic", Published = true });
            db.Questions.Add(new() { Gid = "question", PaperGid = "paper", Type = "subjective", Stem = "Synthetic", Position = 0, Score = 20 });
            db.Records.Add(new RecordRow { Gid = "record", AccountId = "owner", PaperGid = "paper", SessionMode = "practice", Status = "ongoing", Rev = 1, SettingsJson = """{"timingEnabled":false}""" });
            await db.SaveChangesAsync();
            token = (await Accounts.IssueTokenAsync(db, "owner", Api.Now())).AccessToken;
            foreign = (await Accounts.IssueTokenAsync(db, "other", Api.Now())).AccessToken;
        }
        using var owner = app.GetTestClient();
        using var other = app.GetTestClient();
        using var anon = app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        other.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", foreign);
        const string pages = "/v1/private-answer-pages/status", packages = "/v1/private-answer-packages/status";
        const string export = "/v1/private-answer-packages/export/record/question";
        static async Task<bool> Enabled(HttpClient client, string path) =>
            (await client.GetFromJsonAsync<JsonElement>(path)).GetProperty("enabled").GetBoolean();
        Assert.True(await Enabled(owner, pages));
        Assert.True(await Enabled(owner, packages));
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync(pages)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsync(export, null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await other.PostAsync(export, null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostAsync(export, null)).StatusCode);
        app.Configuration["Training:EnablePrivateAnswerPackages"] = "false";
        Assert.False(await Enabled(owner, packages));
        Assert.True(await Enabled(owner, pages));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await owner.PostAsync(export, null)).StatusCode);
        app.Configuration["Training:EnablePrivateAnswerPackages"] = "true";
        app.Configuration["Training:EnablePrivateAnswerPages"] = "false";
        Assert.False(await Enabled(owner, pages));
        Assert.False(await Enabled(owner, packages));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await owner.PostAsync(export, null)).StatusCode);
    }
}
