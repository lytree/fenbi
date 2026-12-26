using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyPostgresFactAttribute : FactAttribute
{
    public StudyPostgresFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")))
            Skip = "需要显式独立测试 PostgreSQL（QBANK_STUDY_TEST_POSTGRES），不连接任何正式库";
    }
}

public sealed class StudySyncTests
{
    private static JsonObject Fixture()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "tools", "contracts", "study-vectors.json");
            if (File.Exists(path)) return JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        }
        throw new FileNotFoundException("study-vectors.json");
    }

    private static JsonObject Payload() => Fixture()["sessions"]!.AsArray()[0]!["payload"]!.DeepClone().AsObject();
    private static JsonElement Element(JsonNode node) => JsonSerializer.SerializeToElement(node);
    private static JsonObject Tombstone() => new() { ["schemaVersion"] = 1, ["deletedAt"] = 1798301101000L };

    [Fact]
    public void Shared_vectors_and_extra_validation()
    {
        var fixture = Fixture();
        foreach (var example in fixture["sessions"]!.AsArray())
        {
            var invalid = StudySessionContract.Validate(Element(example!["payload"]!));
            Assert.True((invalid is null) == example["valid"]!.GetValue<bool>(),
                $"{example["id"]}: {invalid ?? "valid"}");
            Assert.True(StudySessionContract.IsGid(example["gid"]!.GetValue<string>()));
        }
        var timeout = fixture["rules"]!["timeout"]!.AsArray();
        foreach (var example in timeout)
        {
            var duration = example!["durationMs"]?.GetValue<long>();
            var target = example["targetMs"]?.GetValue<long>();
            Assert.Equal(example["over"]!.GetValue<bool>(), target > 0 && duration > target);
        }
        var day = fixture["rules"]!["day"]!.AsArray();
        foreach (var example in day)
        {
            var zone = TimeZoneInfo.FindSystemTimeZoneById(example!["zoneId"]!.GetValue<string>());
            var timestamp = DateTimeOffset.FromUnixTimeMilliseconds(example["finishedAt"]!.GetValue<long>());
            Assert.Equal(example["day"]!.GetValue<string>(), TimeZoneInfo.ConvertTime(timestamp, zone).ToString("yyyy-MM-dd"));
        }
        var p = Payload();
        p["items"]![0]!["parameters"]!["targets"]!["pass"] = 2.8;
        Assert.Null(StudySessionContract.Validate(Element(p)));
        p["items"]![1]!["itemId"] = p["items"]![0]!["itemId"]!.DeepClone();
        Assert.Equal("items.itemId", StudySessionContract.Validate(Element(p)));
        p["extension"] = new string('x', 1024 * 1024);
        Assert.Equal("payload", StudySessionContract.Validate(Element(p)));
        p = Payload();
        p["kind"] = " ";
        Assert.Equal("kind", StudySessionContract.Validate(Element(p)));
        Assert.False(StudySessionContract.IsGid(Guid.Empty.ToString()));
        using var duplicate = JsonDocument.Parse("""{"schemaVersion":1,"schemaVersion":1,"deletedAt":123}""");
        Assert.Equal("payload", StudySessionContract.Validate(duplicate.RootElement));
    }

    [Fact]
    public void Postgres_model_has_native_tables_and_indexes()
    {
        using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseNpgsql("Host=localhost;Database=never-connected").Options);
        var ddl = db.Database.GenerateCreateScript();
        Assert.Contains("CREATE TABLE calc_sessions", ddl);
        Assert.Contains("CREATE TABLE study_push_receipts", ddl);
        Assert.Contains("idx_calc_sessions_finished", ddl);
        Assert.Contains("ON DELETE CASCADE", ddl);
    }

    [Fact]
    public async Task Sqlite_upgrade_and_full_http_roundtrip_and_backup()
    {
        var temp = Directory.CreateTempSubdirectory("fenbi-study-qa-");
        try
        {
            var connection = new SqliteConnectionStringBuilder {
                DataSource = Path.Combine(temp.FullName, "test.sqlite"), Pooling = false
            }.ToString();
            void Configure(DbContextOptionsBuilder options) => options.UseSqlite(connection);
            await Scenario(Configure, false);
            await using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options);
            var archive = Path.Combine(temp.FullName, "backup.zip");
            var restore = Path.Combine(temp.FullName, "restored");
            await FullBackup.CreateAsync(db, temp.FullName, archive, "");
            await FullBackup.RestoreAsync(archive, restore, "sqlite");
            await using var copy = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
                .UseSqlite($"Data Source={Path.Combine(restore, "qbank.sqlite")};Pooling=False").Options);
            Assert.Equal(await db.CalcSessions.CountAsync(), await copy.CalcSessions.CountAsync());
            Assert.Equal(await db.StudyPushReceipts.CountAsync(), await copy.StudyPushReceipts.CountAsync());
            Assert.Equal(await db.CalcSessions.CountAsync(s => s.DeletedAt > 0),
                await copy.CalcSessions.CountAsync(s => s.DeletedAt > 0));
        }
        finally
        {
            temp.Delete(true); // 唯一、由此测试创建的合成目录。
        }
    }

    [Fact]
    public async Task Legacy_sqlite_backup_restores_then_upgrades_without_touching_records()
    {
        var temp = Directory.CreateTempSubdirectory("fenbi-study-old-backup-");
        try
        {
            QBankDbContext Open(string name) => new(new DbContextOptionsBuilder<QBankDbContext>()
                .UseSqlite($"Data Source={Path.Combine(temp.FullName, name)};Pooling=False").Options);
            var archive = Path.Combine(temp.FullName, "legacy.zip");
            await using (var old = Open("old.sqlite"))
            {
                await old.Database.EnsureCreatedAsync();
                await old.Database.ExecuteSqlRawAsync("DROP TABLE calc_sessions; DROP TABLE study_push_receipts;");
                old.Accounts.Add(new Account { Id = "legacy", Identifier = "legacy" });
                old.Records.Add(new RecordRow { Gid = "old-record", AccountId = "legacy", Name = "保留",
                    Score = 7, FullScore = 10, Status = "done", SubmittedAt = 1000 });
                await old.SaveChangesAsync();
                await FullBackup.CreateAsync(old, temp.FullName, archive, "");
            }
            await FullBackup.RestoreAsync(archive, Path.Combine(temp.FullName, "restored"), "sqlite");
            await using var upgraded = Open("restored/qbank.sqlite");
            DatabaseSetup.Initialize(upgraded);
            DatabaseSetup.Initialize(upgraded);
            Assert.Empty(await upgraded.CalcSessions.ToListAsync());
            Assert.Empty(await upgraded.StudyPushReceipts.ToListAsync());
            var record = await upgraded.Records.SingleAsync();
            Assert.Equal("old-record", record.Gid);
            Assert.Equal("保留", record.Name);
            Assert.Equal(7, record.Score);
            Assert.Equal(10, record.FullScore);
            Assert.Equal("done", record.Status);
        }
        finally
        {
            temp.Delete(true);
        }
    }

    [StudyPostgresFact]
    public async Task Postgres_upgrade_and_full_http_roundtrip()
    {
        var connection = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {
            Pooling = false,
            SearchPath = "study_test_" + Guid.NewGuid().ToString("N"),
        };
        // 独立测试连接上新建随机 schema。不会读取或删除现有表。
        await using var pg = new NpgsqlConnection(connection.ConnectionString);
        await pg.OpenAsync();
        var schema = connection.SearchPath;
        await using (var create = new NpgsqlCommand($"CREATE SCHEMA {schema}", pg)) await create.ExecuteNonQueryAsync();
        try
        {
            await Scenario(options => options.UseNpgsql(connection.ConnectionString), true);
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE", pg);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> configure, bool pg)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app = builder.Build();
        app.MapSyncEndpoints();
        await app.StartAsync();
        string tokenA, tokenB;
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            // 生成空库基线，模拟旧版仅缺两张新增表的 schema。PG 用随机 schema 的 DDL 避免碰其它库。
            if (pg) await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE calc_sessions; DROP TABLE study_push_receipts;");
            db.Accounts.AddRange(new Account { Id = "a", Identifier = "one" }, new Account { Id = "b", Identifier = "two" });
            await db.SaveChangesAsync();
            DatabaseSetup.Initialize(db);
            DatabaseSetup.Initialize(db);
            Assert.Equal(0, await db.CalcSessions.CountAsync());
            tokenA = (await Accounts.IssueTokenAsync(db, "a", 1000, 253402300799999L - 1000)).AccessToken;
            tokenB = (await Accounts.IssueTokenAsync(db, "b", 1000, 253402300799999L - 1000)).AccessToken;
        }
        using var a = app.GetTestClient();
        using var b = app.GetTestClient();
        using var aOther = app.GetTestClient();
        a.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenA);
        aOther.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenA);
        b.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenB);
        a.DefaultRequestHeaders.Add("x-qbank-device", "android");
        aOther.DefaultRequestHeaders.Add("x-qbank-device", "desktop");
        b.DefaultRequestHeaders.Add("x-qbank-device", "web");
        static JsonObject Item(string gid, JsonObject payload, int rev = 0) => new()
        { ["entity"] = "calc_session", ["gid"] = gid, ["op"] = "upsert", ["baseRev"] = rev, ["payload"] = payload };
        static async Task<(HttpStatusCode Status, string Text)> Push(HttpClient client, string key, params JsonObject[] items)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/v1/sync/push");
            request.Headers.Add("Idempotency-Key", key);
            request.Content = new StringContent(new JsonObject { ["items"] = new JsonArray(items.Select(i => i.DeepClone()).ToArray()) }
                .ToJsonString(), Encoding.UTF8, "application/json");
            using var response = await client.SendAsync(request);
            return (response.StatusCode, await response.Content.ReadAsStringAsync());
        }
        static JsonElement ResultsOf((HttpStatusCode Status, string Text) response)
        {
            Assert.True(response.Status == HttpStatusCode.OK, $"status {response.Status}: {response.Text}");
            using var doc = JsonDocument.Parse(response.Text);
            return doc.RootElement.GetProperty("results").Clone();
        }
        static string Status(JsonElement row) => row.GetProperty("status").GetString()!;
        static string Error(JsonElement row) => row.GetProperty("error").GetProperty("code").GetString()!;
        static Task<JsonElement> Pull(HttpClient client, string cursor = "0", bool study = true) =>
            client.GetFromJsonAsync<JsonElement>($"/v1/sync/changes?cursor={cursor}&limit=200&expand=true" +
                (study ? "&scope=study-v1" : ""));
        var status = await a.GetFromJsonAsync<JsonElement>("/v1/sync/status");
        Assert.Equal("study-v1", status.GetProperty("studyFeatures").GetProperty("scope").GetString());
        Assert.Equal(1, status.GetProperty("studyFeatures").GetProperty("schemaVersions")[0].GetInt32());
        Assert.Equal("calc_session", status.GetProperty("studyFeatures").GetProperty("entities")[0].GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await a.GetAsync("/v1/sync/changes?scope=unknown")).StatusCode);
        // 旧记录先上传，验证已有通道未被新实体污染。
        var legacy = await Push(a, "legacy", new JsonObject {
            ["entity"] = "record", ["gid"] = "paper-record", ["op"] = "upsert", ["baseRev"] = 0,
            ["payload"] = new JsonObject { ["paperGid"] = "p", ["name"] = "legacy",
                ["mode"] = "practice", ["status"] = "done", ["submittedAt"] = 1000 }
        });
        Assert.Equal("applied", Status(ResultsOf(legacy)[0]));
        var gids = Enumerable.Range(0, 201).Select(_ => Guid.NewGuid().ToString()).ToArray();
        var first = Item(gids[0], Payload());
        // 模拟服务已提交而客户端丢响应：同键精确重放，不产生新修订。
        var one = await Push(a, "fixed", first);
        Assert.Equal("applied", Status(ResultsOf(one)[0]));
        Assert.Equal(one, await Push(a, "fixed", first));
        var replay = ResultsOf(await Push(aOther, "new-key", first))[0];
        Assert.Equal("applied", Status(replay));
        Assert.Equal(ResultsOf(one)[0].GetProperty("seq").GetInt64(), replay.GetProperty("seq").GetInt64());
        Assert.Equal(HttpStatusCode.Conflict, (await Push(a, "fixed", Item(Guid.NewGuid().ToString(), Payload()))).Status);
        // 并发同 gid / 不同批次：必须收敛同一 rev、seq。
        var concurrent = Item(gids[1], Payload());
        var same = await Task.WhenAll(Push(a, "concurrent-1", concurrent), Push(aOther, "concurrent-2", concurrent));
        var sameRows = same.Select(r => ResultsOf(r)[0]).ToArray();
        Assert.All(sameRows, r => Assert.Equal("applied", Status(r)));
        Assert.Equal(sameRows[0].GetProperty("seq").GetInt64(), sameRows[1].GetProperty("seq").GetInt64());
        // 同批混合成功与拒绝按 index 返回，200 不是全成功。
        var changed = Payload(); changed["mode"] = "custom";
        var invalid = Payload(); invalid["schemaVersion"] = 2;
        var appended = gids.Skip(2).Select(g => Item(g, Payload())).ToList();
        appended.Insert(0, Item(gids[0], changed));
        appended.Insert(1, Item(Guid.NewGuid().ToString(), invalid));
        var mixed = ResultsOf(await Push(a, "remaining", appended.ToArray()));
        Assert.Equal("IMMUTABLE_SESSION", Error(mixed[0]));
        Assert.Equal("VALIDATION_FAILED", Error(mixed[1]));
        Assert.Equal(201, mixed.GetArrayLength());
        for (var i = 2; i < mixed.GetArrayLength(); i++)
        {
            Assert.Equal(i, mixed[i].GetProperty("index").GetInt32());
            Assert.Equal("applied", Status(mixed[i]));
        }
        var firstPage = await Pull(aOther);
        var pageItems = firstPage.GetProperty("changes");
        Assert.Equal(200, pageItems.GetArrayLength());
        Assert.True(firstPage.GetProperty("hasMore").GetBoolean());
        var next = firstPage.GetProperty("nextCursor").GetString()!;
        Assert.True(JsonElement.DeepEquals(firstPage, await Pull(aOther))); // 崩溃、重复取页
        var second = await Pull(aOther, next);
        Assert.Equal(1, second.GetProperty("changes").GetArrayLength());
        Assert.False(second.GetProperty("hasMore").GetBoolean());
        Assert.Equal(gids.Order(), pageItems.EnumerateArray().Concat(second.GetProperty("changes").EnumerateArray())
            .Select(c => c.GetProperty("gid").GetString()!).Order());
        var last = second.GetProperty("nextCursor").GetString()!;
        var old = await Pull(aOther, study: false);
        Assert.NotEmpty(old.GetProperty("changes").EnumerateArray());
        Assert.All(old.GetProperty("changes").EnumerateArray(), row => Assert.NotEqual("calc_session", row.GetProperty("entity").GetString()));
        Assert.False(old.GetProperty("hasMore").GetBoolean());
        var legacyLatest = (await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("latestSeq").GetInt64();
        Assert.Equal(long.Parse(old.GetProperty("nextCursor").GetString()!), legacyLatest);
        Assert.Empty((await Pull(b)).GetProperty("changes").EnumerateArray());
        Assert.Equal("NOT_FOUND", Error(ResultsOf(await Push(b, "other-delete", Item(gids[0], Tombstone(), 1)))[0]));
        var source = Payload(); source["sourceGid"] = gids[0];
        Assert.Equal("NOT_FOUND", Error(ResultsOf(await Push(b, "other-source", Item(Guid.NewGuid().ToString(), source)))[0]));
        Assert.Equal("conflict", Status(ResultsOf(await Push(a, "stale-del", Item(gids[0], Tombstone(), 0)))[0]));
        var deleted = ResultsOf(await Push(a, "delete", Item(gids[0], Tombstone(), 1)))[0];
        Assert.Equal("applied", Status(deleted));
        Assert.Equal(2, deleted.GetProperty("rev").GetInt32());
        Assert.Equal("STUDY_SESSION_DELETED", Error(ResultsOf(await Push(aOther, "stale-create", first))[0]));
        // 已删除对象的 rev1 与 rev2 均按历史版本展开，客户端以 rev 防止乱序回写。
        var fromBeginning = await Pull(aOther);
        var original = fromBeginning.GetProperty("changes").EnumerateArray().Single(c => c.GetProperty("gid").GetString() == gids[0]);
        Assert.Equal(1, original.GetProperty("rev").GetInt32());
        Assert.True(JsonElement.DeepEquals(Element(Payload()), original.GetProperty("payload")));
        var afterDelete = await Pull(aOther, last);
        var marker = Assert.Single(afterDelete.GetProperty("changes").EnumerateArray());
        Assert.Equal("upsert", marker.GetProperty("op").GetString());
        Assert.Equal(2, marker.GetProperty("rev").GetInt32());
        Assert.True(JsonElement.DeepEquals(Element(Tombstone()), marker.GetProperty("payload")));
        using var end = app.Services.CreateScope();
        var resultDb = end.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.Equal(201, await resultDb.CalcSessions.CountAsync());
        Assert.Equal(1, await resultDb.CalcSessions.CountAsync(s => s.DeletedAt > 0));
        Assert.Equal(202, await resultDb.Changes.CountAsync(c => c.Entity == StudySessionContract.Entity));
        Assert.Equal(202, await resultDb.Revisions.CountAsync(c => c.Entity == StudySessionContract.Entity));
        Assert.Equal("android", (await resultDb.CalcSessions.SingleAsync(s => s.Gid == gids[0])).SourceDeviceId);
        // 相同 gid 在不同账号是独立对象；清理账号 B 不影响 A，也不保留 B 的学习快照。
        Assert.Equal("applied", Status(ResultsOf(await Push(b, "own-gid", first))[0]));
        Assert.Equal(1, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "b"));
        await resultDb.Database.ExecuteSqlRawAsync("DELETE FROM accounts WHERE id = 'b'");
        Assert.Equal(0, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "b"));
        Assert.Equal(0, await resultDb.StudyPushReceipts.CountAsync(s => s.AccountId == "b"));
        Assert.Equal(0, await resultDb.Changes.CountAsync(s => s.AccountId == "b" && s.Entity == StudySessionContract.Entity));
        Assert.Equal(0, await resultDb.Revisions.CountAsync(s => s.AccountId == "b" && s.Entity == StudySessionContract.Entity));
        Assert.Equal(0, await resultDb.AuditLogs.CountAsync(s => s.AccountId == "b" && s.Entity == StudySessionContract.Entity));
        Assert.Equal(201, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "a"));
    }
}