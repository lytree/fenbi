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
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Endpoints.Auth;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public class LearningClientMigrationTests
{
    [Fact]
    public async Task NamedClients_SyncAttribution_AndNonDestructiveMigration()
    {
        await using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o => o.UseSqlite(connection));
        await using var app = builder.Build();
        app.MapLearningClientEndpoints();
        app.MapRecordBackupEndpoints();
        app.MapSyncEndpoints();
        app.MapRecordEndpoints();
        await app.StartAsync();
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account { Id = "a", Identifier = "one" }, new Account { Id = "b", Identifier = "two" });
        await db.SaveChangesAsync();
        using var client = app.GetTestClient();
        var one = (await Accounts.IssueTokenAsync(db, "a", Api.Now())).AccessToken;
        var two = (await Accounts.IssueTokenAsync(db, "b", Api.Now())).AccessToken;
        var source = Guid.NewGuid().ToString();
        var target = Guid.NewGuid().ToString();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", one);
        Task<HttpResponseMessage> Name(string id, string name, string platform) =>
            client.PutAsJsonAsync("/v1/learning-clients/" + id, new { name, platform });
        Assert.Equal(HttpStatusCode.OK, (await Name(source, "Mobile", "android")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await Name(target, " mobile ", "web")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Name(target, "Browser", "web")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Name(source, "Phone", "android")).StatusCode);
        Assert.Equal(2, (await client.GetFromJsonAsync<JsonElement>("/v1/learning-clients")).GetProperty("clients").GetArrayLength());
        client.DefaultRequestHeaders.Add("x-qbank-device", source);
        var push = await client.PostAsJsonAsync("/v1/sync/push", new { items = new[] {
            new { entity = "record", gid = "r-client", op = "upsert", baseRev = 0, payload = new {
                clientSessionId = "cs-client", name = "Test", status = "done", mode = "practice", submittedAt = 1000
            } }
        } });
        Assert.Equal(HttpStatusCode.OK, push.StatusCode);
        Assert.Equal("applied", (await push.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("status").GetString());
        var rows = await client.GetFromJsonAsync<JsonElement>("/v1/records?deviceId=" + source);
        Assert.Equal(1, rows.GetProperty("total").GetInt32());
        Assert.Equal(source, rows.GetProperty("records")[0].GetProperty("sourceDeviceId").GetString());
        Assert.Equal(0, (await client.GetFromJsonAsync<JsonElement>("/v1/records?deviceId=" + target)).GetProperty("total").GetInt32());

        const string path = "/v1/record-backups";
        var backup = await client.PostAsJsonAsync(path, new { schemaVersion = 2, source = "android", records = new[] {
            new { gid = "r-client", answers = new[] { new { questionGid = "q", userAnswer = "B" } } }
        } });
        Assert.Equal(HttpStatusCode.Created, backup.StatusCode);
        var backupId = (await backup.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var originalBytes = await client.GetByteArrayAsync(path + "/" + backupId);
        var migration = await client.PostAsJsonAsync(path + "/" + backupId + "/migrate", new { targetClientId = target });
        Assert.Equal(HttpStatusCode.Created, migration.StatusCode);
        var migratedId = (await migration.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        Assert.Equal(originalBytes, await client.GetByteArrayAsync(path + "/" + migratedId));
        var retry = await client.PostAsJsonAsync(path + "/" + backupId + "/migrate", new { targetClientId = target });
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.Equal(migratedId, (await retry.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString());
        var versions = (await client.GetFromJsonAsync<JsonElement>(path)).GetProperty("versions");
        Assert.Equal(2, versions.GetArrayLength());
        var copy = versions.EnumerateArray().Single(v=>v.GetProperty("id").GetString() == migratedId).GetProperty("manifest");
        Assert.Equal("Phone", copy.GetProperty("clientName").GetString());
        Assert.Equal(target, copy.GetProperty("targetClientId").GetString());
        Assert.Equal(backupId, copy.GetProperty("migrationFrom").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(path + "/" + backupId + "/migrate", new { targetClientId = source })).StatusCode);

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", two);
        Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync(path + "/" + migratedId)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await client.PostAsJsonAsync(path + "/" + backupId + "/migrate",new {targetClientId = target})).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await Name(Guid.NewGuid().ToString(),"Phone","web")).StatusCode);
    }
}