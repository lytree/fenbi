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
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public class RecordBackupHttpTests
{
    [Fact]
    public async Task VersionsAreImmutableAndScopedToAccountAndBackupType()
    {
        await using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o => o.UseSqlite(connection));
        await using var app = builder.Build();
        app.MapRecordBackupEndpoints();
        app.MapBackupEndpoints();
        await app.StartAsync();
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account { Id = "a", Identifier = "one" }, new Account { Id = "b", Identifier = "two" });
        await db.SaveChangesAsync();
        using var client = app.GetTestClient();
        const string path = "/v1/record-backups";
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(path)).StatusCode);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer",
            (await Accounts.IssueTokenAsync(db, "a", Api.Now())).AccessToken);
        async Task<string> Upload(string source)
        {
            var response = await client.PostAsJsonAsync(path, new { schemaVersion = 1, source, records = new[] { new { gid = "r" } } });
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        }
        var first = await Upload("android");
        Assert.NotEqual(first, await Upload("web"));
        Assert.Equal(2, (await client.GetFromJsonAsync<JsonElement>(path)).GetProperty("versions").GetArrayLength());
        var url = path + "/" + first;
        Assert.Equal("android", (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("source").GetString());
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync("/v1/backups/" + first + "/restore", null)).StatusCode);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer",
            (await Accounts.IssueTokenAsync(db, "b", Api.Now())).AccessToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(url)).StatusCode);
        Assert.Equal(0, (await client.GetFromJsonAsync<JsonElement>(path)).GetProperty("versions").GetArrayLength());
    }
}
