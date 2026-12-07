using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Endpoints.Content;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>Task 12 本地验证用；验证完成后删除，不把临时宿主耦合进正式测试。</summary>
public sealed class AnnotationTemporaryHttpTests : IClassFixture<AnnotationTemporaryHttpTests.Factory>
{
    private readonly Factory _factory;
    public AnnotationTemporaryHttpTests(Factory factory) => _factory = factory;

    [Fact]
    public async Task Account_scope_revision_and_validation_work_over_http()
    {
        var (tokenA, tokenB) = await _factory.CreateAccountsAsync();
        using var client = _factory.CreateClient();
        var scope = "paperGid=paper-a&questionGid=q-a&pageKey=q-a%3ASTEM&lessonStep=0&contentFingerprint=fp-a";

        var unauth = await client.GetAsync($"/v1/editor/annotations?{scope}");
        Assert.Equal(HttpStatusCode.Unauthorized, unauth.StatusCode);

        client.DefaultRequestHeaders.Authorization = new("Bearer", tokenB);
        var foreign = await client.PutAsJsonAsync("/v1/editor/annotations", Body(0, 0.2));
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);

        client.DefaultRequestHeaders.Authorization = new("Bearer", tokenA);
        var empty = await client.GetAsync($"/v1/editor/annotations?{scope}");
        Assert.Equal(HttpStatusCode.OK, empty.StatusCode);
        using var emptyDoc = JsonDocument.Parse(await empty.Content.ReadAsStringAsync());
        Assert.Equal(0, emptyDoc.RootElement.GetProperty("rev").GetInt32());

        var first = await client.PutAsJsonAsync("/v1/editor/annotations", Body(0, 0.2));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var firstDoc = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        Assert.Equal(1, firstDoc.RootElement.GetProperty("rev").GetInt32());

        var second = await client.PutAsJsonAsync("/v1/editor/annotations", Body(1, 0.3));
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        var stale = await client.PutAsJsonAsync("/v1/editor/annotations", Body(1, 0.4));
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        using var conflictDoc = JsonDocument.Parse(await stale.Content.ReadAsStringAsync());
        Assert.Equal("REV_CONFLICT", conflictDoc.RootElement.GetProperty("error").GetProperty("code").GetString());
        Assert.Equal(2, conflictDoc.RootElement.GetProperty("error").GetProperty("details").GetProperty("currentRev").GetInt32());

        var retry = await client.PutAsJsonAsync("/v1/editor/annotations", Body(1, 0.3));
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        using var retryDoc = JsonDocument.Parse(await retry.Content.ReadAsStringAsync());
        Assert.True(retryDoc.RootElement.GetProperty("idempotent").GetBoolean());

        var invalid = await client.PutAsJsonAsync("/v1/editor/annotations", new
        {
            scope = Scope(),
            baseRev = 2,
            payload = new { strokes = new[] { new { tool = "pen", color = "#fff", width = 3, points = new[] { new[] { 1.5, 0.2 } } } } },
        });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

        var huge = await client.PutAsync("/v1/editor/annotations",
            new StringContent(new string('x', 1024 * 1024 + 1), System.Text.Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, huge.StatusCode);

        var deleteStale = await client.DeleteAsync($"/v1/editor/annotations?{scope}&rev=1");
        Assert.Equal(HttpStatusCode.Conflict, deleteStale.StatusCode);
        var delete = await client.DeleteAsync($"/v1/editor/annotations?{scope}&rev=2");
        Assert.Equal(HttpStatusCode.OK, delete.StatusCode);

        var clientAlias = await client.GetAsync($"/v1/client/annotations?{scope}");
        Assert.Equal(HttpStatusCode.NotFound, clientAlias.StatusCode);
        var bareAlias = await client.GetAsync($"/v1/annotations?{scope}");
        Assert.Equal(HttpStatusCode.NotFound, bareAlias.StatusCode);
    }

    private static object Body(int rev, double x) => new
    {
        scope = Scope(),
        baseRev = rev,
        payload = new
        {
            canvas = new { version = 1, width = 1000, height = 1400, transform = "normalized-v1" },
            strokes = new[]
            {
                new { id = "s1", tool = "pen", color = "#7C3AED", width = 3, points = new[] { new[] { x, 0.2 }, new[] { x + 0.01, 0.3 } } },
            },
            textNotes = Array.Empty<object>(),
        },
    };

    private static object Scope() => new
    {
        paperGid = "paper-a",
        recordGid = "",
        questionGid = "q-a",
        pageKey = "q-a:STEM",
        lessonStep = 0,
        contentFingerprint = "fp-a",
    };

    public sealed class Factory : WebApplicationFactory<Program>
    {
        private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"qb-ann-{Guid.NewGuid():N}.sqlite");
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Testing");
            builder.UseSetting("Db:Path", _dbPath);
            builder.ConfigureServices(services =>
            {
                services.AddRouting();
                var sp = services.BuildServiceProvider();
                using var scope = sp.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                db.Database.EnsureCreated();
                db.EnsureExtraSchema();
            });
            builder.Configure(app =>
            {
                app.UseRouting();
                app.UseEndpoints(endpoints => endpoints.MapAnnotationEndpoints());
            });
        }

        public async Task<(string A, string B)> CreateAccountsAsync()
        {
            using var scope = Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var a = await Accounts.CreateAsync(db, "ann-a", "password", Api.Now());
            var b = await Accounts.CreateAsync(db, "ann-b", "password", Api.Now());
            db.Libraries.Add(new Library { Gid = "lib-a", AccountId = a.Id, Name = "A", Rev = 1 });
            db.PaperSets.Add(new PaperSet { Gid = "set-a", LibraryGid = "lib-a", Title = "A", Rev = 1 });
            db.Papers.Add(new Paper { Gid = "paper-a", SetGid = "set-a", Name = "A", Rev = 1 });
            db.Questions.Add(new Question
            {
                Gid = "q-a", PaperGid = "paper-a", Position = 0, Type = "single", Stem = "问题",
                OptionsJson = "[]", Answer = "A", Rev = 1,
            });
            await db.SaveChangesAsync();
            var ta = await Accounts.IssueTokenAsync(db, a.Id, Api.Now());
            var tb = await Accounts.IssueTokenAsync(db, b.Id, Api.Now());
            return (ta.AccessToken, tb.AccessToken);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            try { File.Delete(_dbPath); } catch { /* temp */ }
        }
    }
}
