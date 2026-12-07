using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AnnotationHttpTests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("DataSource=:memory:");
    private IHost _host = null!;
    private HttpClient _client = null!;
    private string _token = "";
    private string _otherToken = "";

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var builder = new HostBuilder().ConfigureWebHost(web =>
        {
            web.UseTestServer();
            web.ConfigureServices(services =>
            {
                services.AddDbContext<QBankDbContext>(o => o.UseSqlite(_connection));
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-annotation-tests")));
                services.AddRouting();
                services.AddHttpClient("grading-ai");
            });
            web.Configure(app =>
            {
                app.UseRouting();
                app.UseEndpoints(e => e.MapEditorEndpoints());
            });
        });
        _host = await builder.StartAsync();
        _client = _host.GetTestClient();
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account { Id = "a1", Identifier = "one" }, new Account { Id = "a2", Identifier = "two" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组" });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "s1", Name = "卷" });
        await db.SaveChangesAsync();
        _token = (await Accounts.IssueTokenAsync(db, "a1", Api.Now())).AccessToken;
        _otherToken = (await Accounts.IssueTokenAsync(db, "a2", Api.Now())).AccessToken;
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _host.StopAsync();
        _host.Dispose();
        await _connection.DisposeAsync();
    }

    private HttpRequestMessage Request(HttpMethod method, string path, string? token = null, object? body = null)
    {
        var req = new HttpRequestMessage(method, path);
        req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token ?? _token);
        if (body is not null) req.Content = JsonContent.Create(body);
        return req;
    }

    private static object Scope(string paper = "p1", string page = "slide-1", string fingerprint = "fp1") => new
    {
        paperGid = paper, recordGid = "", questionGid = "", pageKey = page,
        lessonStep = 0, contentFingerprint = fingerprint,
    };

    [Fact]
    public async Task Annotation_is_private_revisioned_and_idempotent()
    {
        var payload = new
        {
            version = 1,
            strokes = new[] { new { id = "s1", tool = "pen", color = "#6d4aff", width = 3, points = new[] { new[] { 0.1, 0.2 }, new[] { 0.3, 0.4 } } } },
            textNotes = Array.Empty<object>(),
        };
        var first = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0, payload,
        }));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var firstDoc = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        Assert.Equal(1, firstDoc.RootElement.GetProperty("rev").GetInt32());

        var retry = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0, payload,
        }));
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        using var retryDoc = JsonDocument.Parse(await retry.Content.ReadAsStringAsync());
        Assert.True(retryDoc.RootElement.GetProperty("idempotent").GetBoolean());
        Assert.Equal(1, retryDoc.RootElement.GetProperty("rev").GetInt32());

        var otherRead = await _client.SendAsync(Request(HttpMethod.Get,
            "/v1/editor/annotations?paperGid=p1&pageKey=slide-1&lessonStep=0&contentFingerprint=fp1", _otherToken));
        Assert.Equal(HttpStatusCode.NotFound, otherRead.StatusCode);

        var conflict = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new { version = 1, strokes = Array.Empty<object>(), textNotes = Array.Empty<object>() },
        }));
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        using var conflictDoc = JsonDocument.Parse(await conflict.Content.ReadAsStringAsync());
        Assert.Equal(1, conflictDoc.RootElement.GetProperty("error").GetProperty("details").GetProperty("currentRev").GetInt32());
    }

    [Fact]
    public async Task Invalid_points_and_cross_account_paper_are_rejected()
    {
        var bad = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new
            {
                version = 1,
                strokes = new[] { new { id = "s", tool = "pen", color = "#ffffff", width = 3, points = new[] { new[] { 2.0, 0.0 } } } },
                textNotes = Array.Empty<object>(),
            },
        }));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);

        var foreign = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", _otherToken, body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new { version = 1, strokes = Array.Empty<object>(), textNotes = Array.Empty<object>() },
        }));
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
    }
}
