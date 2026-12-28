using System.Net;
using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;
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
using QBank.Server.Endpoints.Support;
using QBank.Server.Storage;
using QBank.Server.Domain;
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
    // Pause a real PG repeatable-read page at its exact historical-revision query, then
    // commit an independent writer before the recovery page performs its fresh head check.
    sealed class RecoveryRevisionBarrier : DbCommandInterceptor
    {
        int armed;
        TaskCompletionSource reached=new(TaskCreationOptions.RunContinuationsAsynchronously);
        TaskCompletionSource release=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task Reached=>reached.Task;
        public void Arm(){reached=new(TaskCreationOptions.RunContinuationsAsynchronously);release=new(TaskCreationOptions.RunContinuationsAsynchronously);Volatile.Write(ref armed,1);}
        public void Release()=>release.TrySetResult();
        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,CommandEventData eventData,
            InterceptionResult<DbDataReader> result,CancellationToken cancellationToken=default)
        {
            if(command.CommandText.Contains("revisions",StringComparison.OrdinalIgnoreCase)&&
               command.CommandText.Contains("payload_json",StringComparison.OrdinalIgnoreCase)&&Interlocked.CompareExchange(ref armed,0,1)==1)
            {
                reached.TrySetResult();
                await release.Task.WaitAsync(TimeSpan.FromSeconds(30),cancellationToken);
            }
            return result;
        }
    }
    [Fact]
    public void Zone_switch_uses_old_midnight_including_short_day()
    {
        var old=JsonSerializer.SerializeToElement(new {zoneId="America/New_York"});
        var next=JsonSerializer.SerializeToElement(new {zoneId="Asia/Shanghai"});
        var start=DateTimeOffset.Parse("2026-03-08T05:00:00Z").ToUnixTimeMilliseconds();
        var boundary=start+23*3600000L;
        var changed=DailyPlan.WithZoneHistory(next,old,start);
        Assert.Equal("America/New_York",DailyPlan.ZoneAt(changed,boundary-1).Id);
        Assert.Equal("Asia/Shanghai",DailyPlan.ZoneAt(changed,boundary).Id);
        var again=DailyPlan.WithZoneHistory(old,changed,boundary+1);
        Assert.Equal("America/New_York",DailyPlan.ZoneAt(again,start).Id);
        Assert.Equal("Asia/Shanghai",DailyPlan.ZoneAt(again,boundary+2).Id);
        var cancelled=DailyPlan.WithZoneHistory(old,changed,boundary-1);
        Assert.Equal("America/New_York",DailyPlan.ZoneAt(cancelled,boundary).Id);
    }

    [Fact]
    public async Task Plan_mathematical_integers_are_normalized_and_fractional_values_rejected()
    {
        await using var connection=new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options;
        await using var db=new QBankDbContext(options);
        await db.Database.EnsureCreatedAsync();
        db.Accounts.Add(new Account{Id="m2-integer",Identifier="m2-integer"});
        await db.SaveChangesAsync();
        var owner="m2-integer";
        var gid=Guid.NewGuid().ToString();
        var now=DateTimeOffset.Parse("2026-12-26T12:00:00Z").ToUnixTimeMilliseconds();
        const string raw="""
            {"schemaVersion":1.0,"zoneId":"Asia/Shanghai","enabled":true,"effectiveDay":"2026-12-26",
             "weekdayTargets":{"exam":10.0,"redo":2.0,"calc":0.0,"contrast":0.0},
             "weekendTargets":{"exam":20.0,"redo":4.0,"calc":0.0,"contrast":0.0}}
            """;
        var p=JsonSerializer.Deserialize<JsonElement>(raw);
        var applied=await DailyPlan.Save(db,owner,0,gid,"upsert",0,p,"qa",now);
        Assert.Equal("applied",applied.Status);
        var stored=JsonSerializer.Deserialize<JsonElement>((await db.Revisions.SingleAsync()).PayloadJson);
        Assert.Equal("1",stored.GetProperty("schemaVersion").GetRawText());
        Assert.Equal("10",stored.GetProperty("weekdayTargets").GetProperty("exam").GetRawText());
        foreach(var invalid in new[]{raw.Replace("10.0","10.1"),raw.Replace("10.0","10000.0"),raw.Replace("1.0","1.1"),raw.Replace("1.0","\"1\"")})
        {
            var rejected=await DailyPlan.Save(db,owner,0,gid,"upsert",1,JsonSerializer.Deserialize<JsonElement>(invalid),"qa",now);
            Assert.Equal("rejected",rejected.Status);
        }
        Assert.Single(await db.Revisions.ToListAsync());
    }

    [Fact]
    public void M3_replay_vectors_match_frozen_calculation_rules()
    {
        var path=Path.Combine(Directory.GetCurrentDirectory(),"nonexistent");
        for(var dir=new DirectoryInfo(AppContext.BaseDirectory);dir!=null;dir=dir.Parent)
        {
            var candidate=Path.Combine(dir.FullName,"tools","contracts","study-replay-vectors.json");
            if(File.Exists(candidate)){path=candidate;break;}
        }
        using var fixture=JsonDocument.Parse(File.ReadAllText(path));
        foreach(var vector in fixture.RootElement.GetProperty("cases").EnumerateArray())
        {
            var actual=StudyCalculationReview.Summarize(vector.GetProperty("items").EnumerateArray());
            var expected=vector.GetProperty("expected");
            Assert.Equal(expected.GetProperty("answered").GetInt32(),actual.Answered);
            Assert.Equal(expected.GetProperty("graded").GetInt32(),actual.Graded);
            Assert.Equal(expected.GetProperty("correct").GetInt32(),actual.Correct);
            Assert.Equal(expected.GetProperty("timed").GetInt32(),actual.Timed);
            Assert.Equal(expected.GetProperty("over").GetInt32(),actual.Over);
            Assert.Equal(expected.GetProperty("replayIndices").EnumerateArray().Select(i=>i.GetInt32()),actual.ReplayIndices);
        }
        foreach(var vector in fixture.RootElement.GetProperty("reviewStates").EnumerateArray())
            Assert.Equal(vector.GetProperty("expected").GetString(),StudyCalculationReview.ReviewState(vector));
    }

    [Fact]
    public async Task Pace_estimates_only_known_answered_positions_and_latest_twenty()
    {
        await using var sqlite=new SqliteConnection("Data Source=:memory:");
        await sqlite.OpenAsync();
        var options=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(sqlite).Options;
        await using var db=new QBankDbContext(options);
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id="qa",Identifier="qa"},new Account{Id="foreign",Identifier="foreign"});
        void Add(string recordGid,string owner,string preset,long time,object[] itemTimes,params (int pos,string gid,string answer)[] answers)
        {
            db.Records.Add(new RecordRow{Gid=recordGid,AccountId=owner,Status="done",Preset=preset,SubmittedAt=time});
            db.PaceResults.Add(new PaceResultRow{AccountId=owner,Gid=Guid.NewGuid().ToString(),RecordGid=recordGid,Rev=1,
                PayloadJson=JsonSerializer.Serialize(new{itemTimes})});
            foreach(var (pos,gid,answer) in answers)
                db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=recordGid,QuestionGid=gid,Position=pos,UserAnswer=answer});
        }
        var older=Enumerable.Range(0,25).Select(i=>(object)new{position=i,questionGid="q"+i,durationMs=100+i}).ToArray();
        Add("older","qa","",1000,older,Enumerable.Range(0,25).Select(i=>(i,"q"+i,"A")).ToArray());
        Add("newer","qa","",2000,new object[]{
            new{position=0,questionGid="repeat",durationMs=600},
            new{position=1,questionGid="blank",durationMs=2000},
            new{position=2,questionGid="repeat",durationMs=9999}, // same qid but no independent answer at position 2
            new{position=3,questionGid="unknown",durationMs=(long?)null}
        },(0,"repeat","A"),(1,"blank"," "),(3,"unknown","B"));
        Add("redo","qa","wrong_redo",3000,new object[]{new{position=0,questionGid="a",durationMs=1000}},(0,"a","A"));
        Add("other-account","foreign","",4000,new object[]{new{position=0,questionGid="a",durationMs=9999}},(0,"a","A"));
        Add("tombstoned","qa","",5000,new object[]{new{position=0,questionGid="a",durationMs=9999}},(0,"a","A"));
        db.RecordTombstones.Add(new RecordTombstoneRow{AccountId="qa",RecordGid="tombstoned",DeletedAt=6000});
        await db.SaveChangesAsync();
        var normal=await PaceSync.RecentAnsweredDurations(db,"qa",false);
        Assert.Equal(Enumerable.Range(106,19).Select(x=>(long)x).Append(600),normal);
        Assert.Equal(new long[]{1000},await PaceSync.RecentAnsweredDurations(db,"qa",true));
    }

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
                await old.Database.ExecuteSqlRawAsync("DROP TABLE calc_sessions; DROP TABLE study_push_receipts; DROP TABLE pace_profiles; DROP TABLE pace_results; DROP TABLE study_pace_profile_dependencies; DROP TABLE contrast_sessions; DROP TABLE IF EXISTS study_contrast_proof_key; DROP TABLE IF EXISTS study_restore_generation;");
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
        builder.Configuration["Study:EnablePaceControl"]="false";
        builder.Configuration["Study:EnableContrast"]="false";
        builder.Configuration["Study:EnableStudyTransfer"]="false";
        var recoveryBarrier=new RecoveryRevisionBarrier();
        builder.Services.AddDbContext<QBankDbContext>(o=>{configure(o);o.AddInterceptors(recoveryBarrier);});
        await using var app = builder.Build();
        app.MapSyncEndpoints();
        app.MapStudyContrastLearningReads(StudyContrastKeyStore.LoadAsync);
        app.MapStudyContrastEditor(StudyContrastKeyStore.LoadAsync,(ctx,owner)=>ContrastSync.Enabled(ctx)&&owner.Id.Length>0);
        app.MapWebStateEndpoints();
        app.MapLearningTransfer();
        await app.StartAsync();
        string tokenA, tokenB, tokenC, tokenD;
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            // 生成空库基线，模拟旧版仅缺两张新增表的 schema。PG 用随机 schema 的 DDL 避免碰其它库。
            if (pg) await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE calc_sessions; DROP TABLE study_push_receipts; DROP TABLE pace_profiles; DROP TABLE pace_results; DROP TABLE study_pace_profile_dependencies; DROP TABLE contrast_sessions; DROP TABLE IF EXISTS study_contrast_proof_key; DROP TABLE IF EXISTS study_restore_generation;");
            db.Accounts.AddRange(new Account { Id = "a", Identifier = "one" }, new Account { Id = "b", Identifier = "two" }, new Account { Id="c", Identifier="three" },new Account{Id="d",Identifier="four"});
            await db.SaveChangesAsync();
            DatabaseSetup.Initialize(db);
            DatabaseSetup.Initialize(db);
            Assert.Equal(0, await db.CalcSessions.CountAsync());
            Assert.Equal(0,await db.PaceProfiles.CountAsync());
            Assert.Equal(0,await db.PaceResults.CountAsync());
            Assert.Equal(0,await db.ContrastSessions.CountAsync());
            tokenA = (await Accounts.IssueTokenAsync(db, "a", 1000, 253402300799999L - 1000)).AccessToken;
            tokenB = (await Accounts.IssueTokenAsync(db, "b", 1000, 253402300799999L - 1000)).AccessToken;
            tokenC = (await Accounts.IssueTokenAsync(db, "c", 1000, 253402300799999L - 1000)).AccessToken;
            tokenD = (await Accounts.IssueTokenAsync(db, "d", 1000, 253402300799999L - 1000)).AccessToken;
        }
        using var a = app.GetTestClient();
        using var b = app.GetTestClient();
        using var aOther = app.GetTestClient();
        using var c = app.GetTestClient();
        using var d = app.GetTestClient();
        d.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",tokenD);
        c.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenC);
        a.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenA);
        aOther.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenA);
        b.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", tokenB);
        a.DefaultRequestHeaders.Add("x-qbank-device", "android");
        aOther.DefaultRequestHeaders.Add("x-qbank-device", "desktop");
        b.DefaultRequestHeaders.Add("x-qbank-device", "web");
        static JsonObject Item(string gid, JsonObject payload, int rev = 0) => new()
        { ["entity"] = "calc_session", ["gid"] = gid, ["op"] = "upsert", ["baseRev"] = rev, ["payload"] = payload.DeepClone() };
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
        var originalGeneration=status.GetProperty("studyFeatures").GetProperty("restoreGeneration").GetString();
        Assert.True(Guid.TryParseExact(originalGeneration,"D",out _));
        Assert.Equal(originalGeneration,(await b.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("restoreGeneration").GetString());
        Assert.Equal("0",status.GetProperty("studyFeatures").GetProperty("entityHeads").GetProperty("study_plan").GetString());
        Assert.False(status.GetProperty("studyFeatures").GetProperty("entityVersions").TryGetProperty("study_plan",out _));
        Assert.True(status.GetProperty("studyFeatures").GetProperty("calcReplay").GetBoolean());
        // Existing plan contract scenarios deliberately opt in to exercise old-client compatibility.
        app.Configuration["Study:EnableDailyPlan"]="true";
        Assert.False(status.GetProperty("studyFeatures").GetProperty("studyExports").GetBoolean());
        Assert.Empty(status.GetProperty("studyFeatures").GetProperty("studyExportTemplates").EnumerateArray());
        app.Configuration["Study:EnableStudyExports"]="true";
        Assert.Equal(new[]{"redo-paper","review-book"},(await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("studyExportTemplates").EnumerateArray().Select(x=>x.GetString()));
        app.Configuration["Study:EnableContrast"]="true";
        Assert.Equal(3,(await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("studyExportTemplates").GetArrayLength());
        app.Configuration["Study:EnableContrast"]="false";app.Configuration["Study:EnableStudyExports"]="false";
        const string statePath="/v1/web-state";
        var state=new {key="learn:theme",value="light",baseRev=0};
        (await a.PostAsJsonAsync(statePath,state)).EnsureSuccessStatusCode();
        (await a.PostAsJsonAsync(statePath,state)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict,(await aOther.PostAsJsonAsync(statePath,state with {value="dark"})).StatusCode);
        (await a.PostAsJsonAsync(statePath,state with {key="editor:hidden"})).EnsureSuccessStatusCode();
        Assert.Empty(await b.GetFromJsonAsync<JsonElement[]>(statePath) ?? throw new InvalidDataException());
        const string packagePath="/v1/learning-package";
        var package=await a.GetFromJsonAsync<JsonElement>(packagePath);
        Assert.Equal(1,package.GetProperty("items").GetArrayLength());
        foreach(var apply in new[]{"false","true","true"}){
            var response=await b.PostAsJsonAsync(packagePath+"?apply="+apply,package);
            response.EnsureSuccessStatusCode();
            var result=await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(apply=="true",result.GetProperty("committed").GetBoolean());
            var saved=await b.GetFromJsonAsync<JsonElement[]>(statePath);
            Assert.Equal(apply=="true"?1:0,saved!.Length);
        }
        var plan = JsonNode.Parse("""
            {"schemaVersion":1,"zoneId":"Asia/Shanghai","enabled":true,"effectiveDay":"2026-12-26",
            "weekdayTargets":{"exam":10,"redo":2,"calc":0,"contrast":0},
            "weekendTargets":{"exam":20,"redo":4,"calc":0,"contrast":0}}
            """)!.AsObject();
        var schedule = new JsonObject { ["entity"]="study_plan", ["gid"]=Guid.NewGuid().ToString(),
            ["op"]="upsert", ["baseRev"]=0, ["payload"]=plan };
        var createdPlan=await Push(a,"plan1",schedule);
        Assert.Equal("applied",Status(ResultsOf(createdPlan)[0]));
        Assert.Equal(createdPlan,await Push(a,"plan1",schedule));
        // M7 controlled recovery is read-only and independent of the personal transfer gate.
        const string receiptPath="/v1/sync/recovery/receipt";
        var fixedPlanRaw=new JsonArray(schedule.DeepClone()).ToJsonString();
        string HashRaw(string raw)=>Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(raw)));
        var planReceipt=new{generation=originalGeneration,key="plan1",requestHash=HashRaw(fixedPlanRaw)};
        Assert.False(status.GetProperty("studyFeatures").GetProperty("controlledRecovery").GetBoolean());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await a.PostAsJsonAsync(receiptPath,planReceipt)).StatusCode);
        app.Configuration["Study:EnableControlledRecovery"]="true";
        Assert.True((await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("controlledRecovery").GetBoolean());
        async Task<JsonElement> Receipt(HttpClient client,object body)
        {
            using var reply=await client.PostAsJsonAsync(receiptPath,body);reply.EnsureSuccessStatusCode();
            Assert.Contains("no-store",reply.Headers.CacheControl!.ToString());
            return await reply.Content.ReadFromJsonAsync<JsonElement>();
        }
        using(var recoveryScope=app.Services.CreateScope())
        {
            var db=recoveryScope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var receiptCount=await db.StudyPushReceipts.CountAsync();
            var changeCount=await db.Changes.CountAsync();
            var revisionCount=await db.Revisions.CountAsync();
            var auditCount=await db.AuditLogs.CountAsync();
            var match=await Receipt(aOther,planReceipt);
            Assert.Equal("matched",match.GetProperty("status").GetString());
            Assert.True(JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(createdPlan.Text),match.GetProperty("response")));
            Assert.Equal(originalGeneration,match.GetProperty("restoreGeneration").GetString());
            var receiptMismatch=await Receipt(a,planReceipt with{requestHash=HashRaw(fixedPlanRaw.Insert(1," "))});
            Assert.Equal("mismatch",receiptMismatch.GetProperty("status").GetString());Assert.False(receiptMismatch.TryGetProperty("response",out _));
            var foreign=await Receipt(b,planReceipt);
            Assert.Equal("missing",foreign.GetProperty("status").GetString());Assert.False(foreign.TryGetProperty("response",out _));
            var missing=await Receipt(a,planReceipt with{key="not-there"});
            Assert.Equal("missing",missing.GetProperty("status").GetString());Assert.False(missing.TryGetProperty("response",out _));
            var wrongGeneration=await Receipt(a,planReceipt with{generation=Guid.NewGuid().ToString()});
            Assert.Equal("generation_changed",wrongGeneration.GetProperty("status").GetString());Assert.False(wrongGeneration.TryGetProperty("response",out _));
            Assert.Equal(HttpStatusCode.BadRequest,(await a.PostAsJsonAsync(receiptPath,planReceipt with{requestHash="bad"})).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest,(await a.PostAsJsonAsync(receiptPath,planReceipt with{key=" plan1"})).StatusCode);
            using var anonymous=app.GetTestClient();
            Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsJsonAsync(receiptPath,planReceipt)).StatusCode);
            Assert.Equal(receiptCount,await db.StudyPushReceipts.CountAsync());Assert.Equal(changeCount,await db.Changes.CountAsync());
            Assert.Equal(revisionCount,await db.Revisions.CountAsync());Assert.Equal(auditCount,await db.AuditLogs.CountAsync());
        }
        Assert.Equal("conflict",Status(ResultsOf(await Push(aOther,"plan2",schedule))[0]));
        using (var scope = app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            foreach(var key in new[]{"exam","redo","draft"})
            {
                db.Records.Add(new RecordRow{Gid=key,AccountId="a",SubmittedAt=1798301100000,
                    Status=key=="draft"?"draft":"done",Preset=key=="redo"?"wrong_redo":""});
                for(int i=0;i<(key=="redo"?2:10);i++)
                    db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=key,QuestionGid=$"q{i}",Position=i,
                        UserAnswer=i<8?"A":"",PendingReview=i==0?1:0});
            }
            await db.SaveChangesAsync();
        }
        var calendar=await aOther.GetFromJsonAsync<JsonElement>("/v1/study/days?from=2026-12-26&to=2026-12-28");
        var totals=calendar.GetProperty("days")[1].GetProperty("counts");
        Assert.Equal(8,totals.GetProperty("exam").GetInt32());
        Assert.Equal(2,totals.GetProperty("redo").GetInt32());
        Assert.Equal(0,calendar.GetProperty("days")[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal(20,calendar.GetProperty("days")[0].GetProperty("targets").GetProperty("exam").GetInt32());
        Assert.Equal(10,calendar.GetProperty("days")[2].GetProperty("targets").GetProperty("exam").GetInt32());
        const string planPath="/v1/sync/changes?scope=study-v1&entity=study_plan&expand=true";
        Assert.Single((await aOther.GetFromJsonAsync<JsonElement>(planPath)).GetProperty("changes").EnumerateArray());
        Assert.Empty((await b.GetFromJsonAsync<JsonElement>(planPath)).GetProperty("changes").EnumerateArray());
        var currentPlanPage=await a.GetFromJsonAsync<JsonElement>(planPath);
        var planHead=currentPlanPage.GetProperty("headCursor").GetString();
        Assert.Equal(planHead,currentPlanPage.GetProperty("nextCursor").GetString());
        Assert.False(currentPlanPage.GetProperty("resetRequired").GetBoolean());
        Assert.Equal(originalGeneration,currentPlanPage.GetProperty("restoreGeneration").GetString());
        var headsNow=(await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("entityHeads");
        Assert.Equal(planHead,headsNow.GetProperty("study_plan").GetString());
        Assert.Equal("0",headsNow.GetProperty("calc_session").GetString());
        var ahead=(long.Parse(planHead!)+100).ToString();
        var aheadPage=await a.GetFromJsonAsync<JsonElement>(planPath+"&cursor="+ahead);
        Assert.True(aheadPage.GetProperty("cursorAhead").GetBoolean());Assert.True(aheadPage.GetProperty("resetRequired").GetBoolean());
        Assert.Empty(aheadPage.GetProperty("changes").EnumerateArray());Assert.Equal(ahead,aheadPage.GetProperty("nextCursor").GetString());
        Assert.Equal(planHead,aheadPage.GetProperty("headCursor").GetString());
        var oldAhead=await Pull(a,ahead);
        Assert.False(oldAhead.TryGetProperty("resetRequired",out _));Assert.Equal(ahead,oldAhead.GetProperty("nextCursor").GetString());
        Assert.Equal("0",(await b.GetFromJsonAsync<JsonElement>(planPath)).GetProperty("headCursor").GetString());
        Assert.Empty((await Pull(a)).GetProperty("changes").EnumerateArray());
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
        // The package is a user-authorized migration to a different, initially empty plan space.
        // A previously effective date remains valid; an existing plan must never be overwritten.
        var oldPlan=plan.DeepClone().AsObject();
        oldPlan["effectiveDay"]="2020-01-01";
        var historicalPackage=new {format="qbank-learning-v1",items=new[] {
            new {entity="study_plan",gid=Guid.NewGuid().ToString(),payload=oldPlan}
        }};
        foreach(var (apply,added) in new[]{(false,1),(true,1),(true,0)})
        {
            var transfer=await c.PostAsJsonAsync(packagePath+"?apply="+apply.ToString().ToLowerInvariant(),historicalPackage);
            transfer.EnsureSuccessStatusCode();
            Assert.Equal(added,(await transfer.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("added").GetInt32());
            var imported=(await c.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
            if(!apply)Assert.Equal(0,imported.GetProperty("planRev").GetInt32());
            else Assert.Equal("2020-01-01",imported.GetProperty("plan").GetProperty("payload").GetProperty("effectiveDay").GetString());
        }
        var scored=new JsonObject {["entity"]="record_answer",["gid"]="q0",["op"]="upsert",["baseRev"]=1,
            ["payload"]=new JsonObject{["recordGid"]="exam",["questionGid"]="q0",["position"]=0,
                ["userAnswer"]="A",["earned"]=1,["full"]=1,["correct"]=true,["pendingReview"]=false}};
        Assert.Equal("applied",Status(ResultsOf(await Push(a,"score-revision",scored))[0]));
        var afterScoring=await aOther.GetFromJsonAsync<JsonElement>("/v1/study/days?from=2026-12-27");
        Assert.Equal(8,afterScoring.GetProperty("days")[0].GetProperty("counts").GetProperty("exam").GetInt32());
        var remove=new JsonObject{["entity"]="record_tombstone",["gid"]="exam",["op"]="upsert",
            ["baseRev"]=0,["payload"]=new JsonObject{["recordGid"]="exam"}};
        Assert.Equal("applied",Status(ResultsOf(await Push(a,"remove-example",remove))[0]));
        async Task<int> CountExam(){
            var dates=await a.GetFromJsonAsync<JsonElement>("/v1/study/days?from=2026-12-27");
            return dates.GetProperty("days")[0].GetProperty("counts").GetProperty("exam").GetInt32();
        }
        Assert.Equal(0,await CountExam());
        const string restore="/v1/deleted-records/exam/restore";
        Assert.Equal(HttpStatusCode.NotFound,(await b.PostAsync(restore,null)).StatusCode);
        (await a.PostAsync(restore,null)).EnsureSuccessStatusCode();
        (await aOther.PostAsync(restore,null)).EnsureSuccessStatusCode();
        Assert.Equal(8,await CountExam());
        Assert.Empty((await a.GetFromJsonAsync<JsonElement[]>("/v1/deleted-records"))!);
        // Future effective revisions cannot silently replace today's settings.
        var todayText=DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture);
        var tomorrowText=DateOnly.Parse(todayText).AddDays(1).ToString("yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture);
        var planGid=schedule["gid"]!.GetValue<string>();
        JsonObject VersionItem(int basis,string day,int exam,string? policy=null)
        {
            var p=plan.DeepClone().AsObject();
            p["effectiveDay"]=day;
            p["weekdayTargets"]!["exam"]=exam;
            p["weekendTargets"]!["exam"]=exam;
            p["futureExtension"]=new JsonObject {["metadata"]="keep"};
            if(policy!=null)p["futurePolicy"]=policy;
            return new JsonObject{["entity"]="study_plan",["gid"]=planGid,
                ["op"]="upsert",["baseRev"]=basis,["payload"]=p};
        }
        var tomorrow=VersionItem(1,tomorrowText,50);
        Assert.Equal("applied",Status(ResultsOf(await Push(a,"tomorrow",tomorrow))[0]));
        var todaySummary= (await a.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
        Assert.Equal(2,todaySummary.GetProperty("latestPlan").GetProperty("rev").GetInt32());
        Assert.Equal(2,todaySummary.GetProperty("futurePlan").GetProperty("rev").GetInt32());
        Assert.Equal(1,todaySummary.GetProperty("planRev").GetInt32());
        Assert.Equal("PLAN_FUTURE_POLICY_REQUIRED",Error(ResultsOf(await Push(a,"without-choice",VersionItem(2,todayText,30)))[0]));
        Assert.Equal("applied",Status(ResultsOf(await Push(a,"preserve-future",VersionItem(2,todayText,30,"preserve")))[0]));
        todaySummary=(await a.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
        Assert.Equal(30,todaySummary.GetProperty("targets").GetProperty("exam").GetInt32());
        Assert.Equal(50,todaySummary.GetProperty("futurePlan").GetProperty("payload").GetProperty("weekdayTargets").GetProperty("exam").GetInt32());
        var replacement=VersionItem(3,todayText,40,"replace");
        var appliedReplacement=await Push(a,"replace-future",replacement);
        Assert.Equal(5,ResultsOf(appliedReplacement)[0].GetProperty("rev").GetInt32());
        Assert.Equal(appliedReplacement,await Push(aOther,"replace-future",replacement));
        todaySummary=(await a.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
        Assert.Equal(4,todaySummary.GetProperty("planRev").GetInt32());
        Assert.Equal(5,todaySummary.GetProperty("latestPlan").GetProperty("rev").GetInt32());
        Assert.Equal(40,todaySummary.GetProperty("futurePlan").GetProperty("payload").GetProperty("weekdayTargets").GetProperty("exam").GetInt32());
        Assert.Equal("keep",todaySummary.GetProperty("futurePlan").GetProperty("payload").GetProperty("futureExtension").GetProperty("metadata").GetString());
        Assert.Equal("VALIDATION_FAILED",Error(ResultsOf(await Push(a,"bad-target",VersionItem(5,tomorrowText,10000)))[0]));
        Assert.Equal(HttpStatusCode.BadRequest,(await a.GetAsync("/v1/sync/changes?scope=study-v1&entity=unrecognized")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await a.GetAsync("/v1/sync/changes?scope=study-v1&entity=study_plan&entity=calc_session")).StatusCode);
        Assert.Equal(1,(await a.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("entityVersions").GetProperty("study_plan")[0].GetInt32());
        // Concurrent first create: one plan for each owner, including unrelated account with same gid.
        var bCreates=await Task.WhenAll(Push(b,"b-create-1",VersionItem(0,todayText,3)),Push(b,"b-create-2",VersionItem(0,todayText,4)));
        Assert.Equal(new[]{"applied","conflict"},bCreates.Select(x=>Status(ResultsOf(x)[0])).Order());
        // 201 revisions, old scope still calc only; each revision expanded exactly as committed.
        var revisions=Enumerable.Range(5,196).Select(i=>VersionItem(i,tomorrowText,i)).ToArray();
        Assert.All(ResultsOf(await Push(a,"plan-201",revisions)).EnumerateArray(),r=>Assert.Equal("applied",Status(r)));
        var planPage=await aOther.GetFromJsonAsync<JsonElement>(planPath+"&limit=200");
        Assert.Equal(200,planPage.GetProperty("changes").GetArrayLength());
        Assert.True(planPage.GetProperty("hasMore").GetBoolean());
        var secondPlanPage=await aOther.GetFromJsonAsync<JsonElement>(planPath+"&limit=200&cursor="+planPage.GetProperty("nextCursor").GetString());
        Assert.Single(secondPlanPage.GetProperty("changes").EnumerateArray());
        Assert.Equal(201,secondPlanPage.GetProperty("changes")[0].GetProperty("rev").GetInt32());
        Assert.Equal(200,secondPlanPage.GetProperty("changes")[0].GetProperty("payload").GetProperty("weekdayTargets").GetProperty("exam").GetInt32());
        Assert.True(JsonElement.DeepEquals(planPage,await aOther.GetFromJsonAsync<JsonElement>(planPath+"&limit=200")));
        Assert.All((await Pull(a,study:false)).GetProperty("changes").EnumerateArray(),row=>Assert.NotEqual("study_plan",row.GetProperty("entity").GetString()));
        Assert.All((await a.GetFromJsonAsync<JsonElement>("/v1/sync/changes?scope=study-v1&limit=500")).GetProperty("changes").EnumerateArray(),row=>Assert.Equal("calc_session",row.GetProperty("entity").GetString()));
        // 相同 gid 在不同账号是独立对象；清理账号 B 不影响 A，也不保留 B 的学习快照。
        Assert.Equal("applied", Status(ResultsOf(await Push(b, "own-gid", first))[0]));
        Assert.Equal(1, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "b"));
        await resultDb.Database.ExecuteSqlRawAsync("DELETE FROM accounts WHERE id = 'b'");
        Assert.Equal(0, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "b"));
        Assert.Equal(0, await resultDb.StudyPushReceipts.CountAsync(s => s.AccountId == "b"));
        Assert.Equal(0, await resultDb.Changes.CountAsync(s => s.AccountId == "b" && s.Entity == StudySessionContract.Entity));
        Assert.Equal(0, await resultDb.Revisions.CountAsync(s => s.AccountId == "b" && s.Entity == StudySessionContract.Entity));
        Assert.Equal(0, await resultDb.AuditLogs.CountAsync(s => s.AccountId == "b" && (s.Entity == StudySessionContract.Entity || s.Entity == DailyPlan.Entity)));
        Assert.Equal(0, await resultDb.Revisions.CountAsync(s=>s.AccountId=="b" && s.Entity==DailyPlan.Entity));
        Assert.Equal(0, await resultDb.Changes.CountAsync(s=>s.AccountId=="b" && s.Entity==DailyPlan.Entity));
        Assert.Equal(201, await resultDb.CalcSessions.CountAsync(s => s.AccountId == "a"));
        // M3: two root groups, unique frozen origins, strict new replay mode, and active-only plan count.
        Assert.True((await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("calcReplay").GetBoolean());
        var cDay=(await c.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
        var cPlan=cDay.GetProperty("latestPlan");
        var calcPlan=JsonNode.Parse(cPlan.GetProperty("payload").GetRawText())!.AsObject();
        calcPlan["effectiveDay"]=cDay.GetProperty("day").GetString();
        foreach(var key in new[]{"weekdayTargets","weekendTargets"})
        {
            calcPlan[key]!["exam"]=0;calcPlan[key]!["redo"]=0;
            calcPlan[key]!["calc"]=10;calcPlan[key]!["contrast"]=9; // M5 reserved: not activated by M3
        }
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"calc-plan",new JsonObject{
            ["entity"]="study_plan",["gid"]=cPlan.GetProperty("gid").GetString(),["op"]="upsert",
            ["baseRev"]=cPlan.GetProperty("rev").GetInt32(),["payload"]=calcPlan}))[0]));
        var t=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var root1=Guid.NewGuid().ToString();var root2=Guid.NewGuid().ToString();
        var r1=Payload();
        r1["finishedAt"]=t;r1.Remove("sourceGid");
        var template=r1["items"]!.AsArray()[0]!.DeepClone();
        JsonNode Question(int ordinal,bool? correct,long? duration,long? target=5000)
        {
            var item=template.DeepClone();
            item["itemId"]=Guid.NewGuid().ToString();item["prompt"]="synthetic-"+ordinal;
            item["input"]=correct.HasValue?"1":null;item["correct"]=correct;
            item["durationMs"]=duration;item["targetMs"]=target;
            item.AsObject().Remove("originItemId");
            return item;
        }
        r1["items"]=new JsonArray(Question(1,true,4999),Question(2,true,5000),Question(3,false,5001),Question(4,true,5001),Question(5,null,6000));
        var r2=r1.DeepClone().AsObject();r2["finishedAt"]=t+1;r2["items"]=new JsonArray(Question(6,false,5001));
        foreach(var (gid,payload) in new[]{(root1,r1),(root2,r2)})
            Assert.Equal("applied",Status(ResultsOf(await Push(c,"root-"+gid,Item(gid,payload)))[0]));
        JsonObject Replay(string gid,JsonObject root,long offset,params JsonNode[] selected)
        {
            var replay=root.DeepClone().AsObject();
            replay["mode"]="replay";replay["sourceGid"]=gid;replay["finishedAt"]=t+offset;
            replay["items"]=new JsonArray(selected.Select(q=>{
                var item=q.DeepClone();
                item["originItemId"]=q["itemId"]!.DeepClone();item["itemId"]=Guid.NewGuid().ToString();
                item["input"]="1";item["correct"]=true;item["durationMs"]=5000;
                return item;
            }).ToArray());
            return replay;
        }
        async Task<JsonElement> Day3()=> (await c.GetFromJsonAsync<JsonElement>("/v1/study/days")).GetProperty("days")[0];
        var m3=await Day3();
        Assert.Equal(5,m3.GetProperty("counts").GetProperty("calc").GetInt32());
        Assert.Equal(1,m3.GetProperty("active").GetInt32());
        Assert.Equal("calc",m3.GetProperty("recommendation").GetProperty("task").GetString());
        Assert.Equal(5,m3.GetProperty("recommendation").GetProperty("quantity").GetInt32());
        var oneReplay=Guid.NewGuid().ToString();var twoReplay=Guid.NewGuid().ToString();
        var rp1=Replay(root1,r1,2,r1["items"]![2]!,r1["items"]![3]!);
        var rp2=Replay(root2,r2,3,r2["items"]![0]!);
        async Task<string> Rejected(JsonObject p)=>Error(ResultsOf(await Push(c,Guid.NewGuid().ToString(),Item(Guid.NewGuid().ToString(),p)))[0]);
        Assert.Equal("VALIDATION_FAILED",await Rejected(Replay(root1,r1,2,r1["items"]![2]!,r2["items"]![0]!)));
        Assert.Equal("VALIDATION_FAILED",await Rejected(Replay(root1,r1,2,r1["items"]![2]!,r1["items"]![2]!)));
        var mismatch=rp1.DeepClone().AsObject();mismatch["items"]![0]!["parameters"]!["correctValue"]=123456;
        Assert.Equal("VALIDATION_FAILED",await Rejected(mismatch));
        var changedKind=rp1.DeepClone().AsObject();changedKind["kind"]="wrong-kind";
        Assert.Equal("VALIDATION_FAILED",await Rejected(changedKind));
        var reusedRootId=rp1.DeepClone().AsObject();reusedRootId["items"]![0]!["itemId"]=r1["items"]![0]!["itemId"]!.DeepClone();
        Assert.Equal("VALIDATION_FAILED",await Rejected(reusedRootId));
        var noOrigin=rp1.DeepClone().AsObject();noOrigin["items"]![0]!.AsObject().Remove("originItemId");
        Assert.Equal("VALIDATION_FAILED",await Rejected(noOrigin));
        var noRoot=rp1.DeepClone().AsObject();noRoot.Remove("sourceGid");
        Assert.Equal("VALIDATION_FAILED",await Rejected(noRoot));
        foreach(var (gid,payload) in new[]{(oneReplay,rp1),(twoReplay,rp2)})
        {
            var pushed=await Push(c,"replay-"+gid,Item(gid,payload));
            Assert.Equal("applied",Status(ResultsOf(pushed)[0]));
            Assert.Equal(pushed,await Push(c,"replay-"+gid,Item(gid,payload)));
        }
        Assert.Equal("VALIDATION_FAILED",await Rejected(Replay(oneReplay,rp1,4,rp1["items"]![0]!)));
        Assert.Equal(8,(await Day3()).GetProperty("counts").GetProperty("calc").GetInt32());
        async Task<StudyCalculationReview.Root[]> RootReview()
        {
            var rows=await resultDb.CalcSessions.AsNoTracking().Where(r=>r.AccountId=="c"&&r.DeletedAt==0).ToListAsync();
            return StudyCalculationReview.Roots(rows.Select(r=>new StudyCalculationReview.Session(r.Gid,JsonSerializer.Deserialize<JsonElement>(r.PayloadJson))));
        }
        var doneRoots=await RootReview();
        Assert.Equal(3,doneRoots.Length);Assert.All(doneRoots,root=>Assert.Equal("met",root.State));
        // Authorized portable package imports roots before children, and preview/replay do not duplicate.
        var m3Package=await c.GetFromJsonAsync<JsonElement>(packagePath);
        foreach(var (apply,added) in new[]{(false,4),(true,4),(true,0)})
        {
            var transfer=await a.PostAsJsonAsync(packagePath+"?apply="+apply.ToString().ToLowerInvariant(),m3Package);
            transfer.EnsureSuccessStatusCode();
            Assert.Equal(added,(await transfer.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("added").GetInt32());
            Assert.Equal(apply?4:0,await resultDb.CalcSessions.CountAsync(r=>r.AccountId=="a"&&(r.Gid==root1||r.Gid==root2||r.Gid==oneReplay||r.Gid==twoReplay)));
        }
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"delete-replay",Item(oneReplay,Tombstone(),1)))[0]));
        Assert.Equal(6,(await Day3()).GetProperty("counts").GetProperty("calc").GetInt32());
        Assert.Equal(2,(await RootReview()).Count(r=>r.RootGid==root1&&r.State=="pending"));
        var rp3=Replay(root1,r1,5,r1["items"]![2]!);
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"second-root-attempt",Item(Guid.NewGuid().ToString(),rp3)))[0]));
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"delete-root",Item(root1,Tombstone(),1)))[0]));
        Assert.Equal(3,(await Day3()).GetProperty("counts").GetProperty("calc").GetInt32());
        Assert.Single(await RootReview()); // Root gone, its confirmed child still contributes workload.
        Assert.Equal("NOT_FOUND",await Rejected(Replay(root1,r1,6,r1["items"]![3]!)));
        // M4 server-only candidate: default closed. Enabling the test flag adds explicit streams only.
        var profileGid=Guid.NewGuid().ToString();
        var profile=JsonNode.Parse("""
            {"schemaVersion":1,"name":"M4-原模板","warningSec":10,
             "sections":[{"key":"A","name":"A","budgetSec":20,"extra":"preserved"},
                         {"key":"B","name":"B","budgetSec":30}],
             "futureExtension":"keep"}
            """)!.AsObject();
        JsonObject PaceItem(string entity,string gid,int rev,JsonObject payload)=>new()
        {
            ["entity"]=entity,["gid"]=gid,["op"]="upsert",["baseRev"]=rev,["payload"]=payload.DeepClone()
        };
        var createProfile=PaceItem("pace_profile",profileGid,0,profile);
        var off=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.False(off.GetProperty("paceControl").GetBoolean());
        Assert.False(off.GetProperty("entityVersions").TryGetProperty("pace_profile",out _));
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(c,"pace-create",createProfile)).Status);
        app.Configuration["Study:EnablePaceControl"]="true";
        var on=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.True(on.GetProperty("paceControl").GetBoolean());
        Assert.Equal(1,on.GetProperty("entityVersions").GetProperty("pace_profile")[0].GetInt32());
        Assert.Equal(1,on.GetProperty("entityVersions").GetProperty("pace_result")[0].GetInt32());
        var created=await Push(c,"pace-create",createProfile);
        Assert.Equal("applied",Status(ResultsOf(created)[0]));
        Assert.Equal(created,await Push(c,"pace-create",createProfile));
        var edited=profile.DeepClone().AsObject();edited["name"]="M4-修订模板";
        edited.Remove("futureExtension");edited["sections"]![0]!.AsObject().Remove("extra");
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"pace-edit",PaceItem("pace_profile",profileGid,1,edited)))[0]));
        var changedProfile=(await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-profiles"))[0].GetProperty("payload");
        Assert.Equal("keep",changedProfile.GetProperty("futureExtension").GetString());
        Assert.Equal("preserved",changedProfile.GetProperty("sections")[0].GetProperty("extra").GetString());
        var staleProfile=profile.DeepClone().AsObject();staleProfile["name"]="stale";
        Assert.Equal("conflict",Status(ResultsOf(await Push(c,"pace-stale",PaceItem("pace_profile",profileGid,1,staleProfile)))[0]));
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"pace-profile-delete",PaceItem("pace_profile",profileGid,2,Tombstone())))[0]));
        Assert.Empty((await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-profiles")).EnumerateArray());
        Assert.Equal("STUDY_SESSION_DELETED",Error(ResultsOf(await Push(c,"pace-profile-resurrect",createProfile))[0]));
        var profilePath="/v1/sync/changes?scope=study-v1&entity=pace_profile&expand=true&limit=1";
        var pp=await c.GetFromJsonAsync<JsonElement>(profilePath);
        Assert.Equal("M4-原模板",pp.GetProperty("changes")[0].GetProperty("payload").GetProperty("name").GetString());
        pp=await c.GetFromJsonAsync<JsonElement>(profilePath+"&cursor="+pp.GetProperty("nextCursor").GetString());
        Assert.Equal("M4-修订模板",pp.GetProperty("changes")[0].GetProperty("payload").GetProperty("name").GetString());
        pp=await c.GetFromJsonAsync<JsonElement>(profilePath+"&cursor="+pp.GetProperty("nextCursor").GetString());
        Assert.True(pp.GetProperty("changes")[0].GetProperty("payload").TryGetProperty("deletedAt",out _));
        const string parentGid="web-paced-synthetic";
        var parentRecord=new JsonObject{
            ["entity"]="record",["gid"]=parentGid,["op"]="upsert",["baseRev"]=0,
            ["payload"]=new JsonObject{["status"]="done",["submittedAt"]=t,["name"]="synthetic M4",
                ["selection"]=new JsonObject{["questionGids"]=new JsonArray("qa","qb","qa")},
                ["settings"]=new JsonObject{["timingEnabled"]=true,["durationMin"]=1}}
        };
        var snapshotProfile=profile.DeepClone().AsObject();
        snapshotProfile["profileGid"]=profileGid;snapshotProfile["profileRev"]=1;
        var paceResult=JsonNode.Parse("""
            {"schemaVersion":1,"recordGid":"web-paced-synthetic","activeMs":4000,"navigationMs":800,
             "questionMap":[{"position":0,"questionGid":"qa","sectionKey":"A"},
                            {"position":1,"questionGid":"qb","sectionKey":"B"},
                            {"position":2,"questionGid":"qa","sectionKey":"A"}],
             "itemTimes":[{"position":0,"questionGid":"qa","durationMs":600},
                          {"position":1,"questionGid":"qb","durationMs":2000},
                          {"position":2,"questionGid":"qa","durationMs":600}]}
            """)!.AsObject();
        paceResult["profileSnapshot"]=snapshotProfile;
        var paceGid1=Guid.NewGuid().ToString();var paceGid2=Guid.NewGuid().ToString();
        var item1=PaceItem("pace_result",paceGid1,0,paceResult);var item2=PaceItem("pace_result",paceGid2,0,paceResult);
        Assert.Equal("PARENT_NOT_READY",Error(ResultsOf(await Push(c,"pace-before-parent",item1))[0]));
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"pace-parent",parentRecord))[0]));
        Assert.Equal("PARENT_NOT_READY",Error(ResultsOf(await Push(a,"foreign-pace-result",item1))[0]));
        Assert.Empty((await a.GetFromJsonAsync<JsonElement>("/v1/study/pace-results?recordGid="+parentGid)).EnumerateArray());
        var mismapped=paceResult.DeepClone().AsObject();
        mismapped["questionMap"]![0]!["questionGid"]="different";mismapped["itemTimes"]![0]!["questionGid"]="different";
        Assert.Equal("VALIDATION_FAILED",Error(ResultsOf(await Push(c,"pace-mismatch",PaceItem("pace_result",Guid.NewGuid().ToString(),0,mismapped)))[0]));
        var badSum=paceResult.DeepClone().AsObject();badSum["activeMs"]=3999;
        Assert.Equal("VALIDATION_FAILED",Error(ResultsOf(await Push(c,"pace-bad-sum",PaceItem("pace_result",Guid.NewGuid().ToString(),0,badSum)))[0]));
        var wrongVersion=paceResult.DeepClone().AsObject();wrongVersion["profileSnapshot"]!["name"]="changed";
        Assert.Equal("VALIDATION_FAILED",Error(ResultsOf(await Push(c,"pace-frozen-mismatch",PaceItem("pace_result",Guid.NewGuid().ToString(),0,wrongVersion)))[0]));
        // Concurrent submit with different independent UUIDs: only one result for the parent.
        var concurrentPace=await Task.WhenAll(Push(c,"pace-result-1",item1),Push(c,"pace-result-2",item2));
        Assert.Equal(new[]{"applied","conflict"},concurrentPace.Select(r=>Status(ResultsOf(r)[0])).Order());
        var firstWon=Status(ResultsOf(concurrentPace[0])[0])=="applied";
        var paceWinner=firstWon?paceGid1:paceGid2;
        var activePace=(await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-results?recordGid="+parentGid))[0];
        Assert.Equal(paceWinner,activePace.GetProperty("gid").GetString());
        Assert.Equal(4000,activePace.GetProperty("payload").GetProperty("activeMs").GetInt64());
        var totals4=StudyPaceContract.SectionTotals(activePace.GetProperty("payload"));
        Assert.Equal(1200,totals4["A"]);Assert.Equal(2000,totals4["B"]);
        Assert.Equal("VALIDATION_FAILED",Error(ResultsOf(await Push(c,"client-pace-delete",PaceItem("pace_result",paceWinner,1,Tombstone())))[0]));
        var changedScore=parentRecord.DeepClone().AsObject();changedScore["baseRev"]=1;changedScore["payload"]!["score"]=7;
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"pace-grade-parent",changedScore))[0]));
        Assert.True(JsonElement.DeepEquals(activePace,(await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-results?recordGid="+parentGid))[0]));
        // Rollback gate closes only new writes; reads and parent tombstone still work, old receipt replays.
        app.Configuration["Study:EnablePaceControl"]="false";
        Assert.False((await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("paceControl").GetBoolean());
        Assert.Equal(concurrentPace[firstWon?0:1],await Push(c,firstWon?"pace-result-1":"pace-result-2",firstWon?item1:item2));
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(c,"pace-disabled-new",PaceItem("pace_profile",Guid.NewGuid().ToString(),0,profile))).Status);
        Assert.Single((await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-results?recordGid="+parentGid)).EnumerateArray());
        var removedParent=new JsonObject{["entity"]="record_tombstone",["gid"]=parentGid,["op"]="upsert",
            ["baseRev"]=0,["payload"]=new JsonObject{["recordGid"]=parentGid}};
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"pace-parent-delete",removedParent))[0]));
        Assert.Empty((await c.GetFromJsonAsync<JsonElement>("/v1/study/pace-results?recordGid="+parentGid)).EnumerateArray());
        var resultPath="/v1/sync/changes?scope=study-v1&entity=pace_result&expand=true&limit=1";
        var firstResultPage=await c.GetFromJsonAsync<JsonElement>(resultPath);
        Assert.Equal(1,firstResultPage.GetProperty("changes")[0].GetProperty("rev").GetInt32());
        var secondResultPage=await c.GetFromJsonAsync<JsonElement>(resultPath+"&cursor="+firstResultPage.GetProperty("nextCursor").GetString());
        Assert.Equal(2,secondResultPage.GetProperty("changes")[0].GetProperty("rev").GetInt32());
        Assert.True(secondResultPage.GetProperty("changes")[0].GetProperty("payload").TryGetProperty("deletedAt",out _));
        Assert.Empty((await a.GetFromJsonAsync<JsonElement>(resultPath)).GetProperty("changes").EnumerateArray());
        Assert.All((await Pull(c,study:false)).GetProperty("changes").EnumerateArray(),x=>Assert.False(
            PaceSync.IsEntity(x.GetProperty("entity").GetString()!)));
        Assert.All((await Pull(c)).GetProperty("changes").EnumerateArray(),x=>Assert.Equal("calc_session",x.GetProperty("entity").GetString()));
        app.Configuration["Study:EnablePaceControl"]="true";
        Assert.Equal("STUDY_SESSION_DELETED",Error(ResultsOf(await Push(c,"pace-resurrect",firstWon?item1:item2))[0]));
        Assert.Equal("PARENT_DELETED",Error(ResultsOf(await Push(c,"pace-new-after-parent-delete",PaceItem("pace_result",Guid.NewGuid().ToString(),0,paceResult)))[0]));
        // Older Android record header may arrive before its frozen child items. This is a dependency,
        // not a permanent invalid result. Once all positions are confirmed the same payload can apply.
        var androidParent=Guid.NewGuid().ToString();
        var androidRecord=parentRecord.DeepClone().AsObject();androidRecord["gid"]=androidParent;
        androidRecord["payload"]!["selection"]=new JsonObject{["scope"]="",["count"]=3};
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"m4-android-parent",androidRecord))[0]));
        var androidResult=paceResult.DeepClone().AsObject();androidResult["recordGid"]=androidParent;
        androidResult["questionMap"]![2]!["questionGid"]="qc";androidResult["itemTimes"]![2]!["questionGid"]="qc";
        var androidPaceGid=Guid.NewGuid().ToString();
        var androidPace=PaceItem("pace_result",androidPaceGid,0,androidResult);
        Assert.Equal("PARENT_NOT_READY",Error(ResultsOf(await Push(c,"m4-android-before-items",androidPace))[0]));
        var position=0;
        foreach(var question in new[]{"qa","qb","qc"})
        {
            var child=new JsonObject{["entity"]="record_item",["gid"]=androidParent+":"+question,
                ["op"]="upsert",["baseRev"]=0,["payload"]=new JsonObject{
                    ["recordGid"]=androidParent,["questionGid"]=question,["position"]=position++}};
            Assert.Equal("applied",Status(ResultsOf(await Push(c,"m4-android-child-"+question,child))[0]));
        }
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"m4-android-complete",androidPace))[0]));
        // M5 server gate: actual signed legacy source, explicit workspace editor, immutable sessions,
        // old content proof accepted after migration/edit, separate account, correct directional counts.
        const string contrastGroups="/v1/study/contrast/groups";
        const string contrastList="/v1/study/contrast-sessions?limit=1";
        const string contrastChanges="/v1/sync/changes?scope=study-v1&entity=contrast_session&expand=true&limit=1";
        var initialContrast=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.False(initialContrast.GetProperty("contrastStudy").GetBoolean());
        Assert.False(initialContrast.GetProperty("entityVersions").TryGetProperty("contrast_session",out _));
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await c.GetAsync(contrastGroups)).StatusCode);
        const string legacyWords="""
        {"words":[
          {"id":1,"text":"甲词","category":"word","tag":"对比辨析·示例","meaning":"甲义","example":"甲例"},
          {"id":2,"text":"乙词","category":"word","tag":"对比辨析·示例","meaning":"乙义","example":"乙例"},
          {"id":3,"text":"丙词","category":"word","tag":"对比辨析·示例","meaning":"丙义","example":"丙例"}]}
        """;
        resultDb.ReciteDocs.AddRange(
            new ReciteDocRow{AccountId="c",Subject="words",PayloadJson=legacyWords,Rev=3},
            new ReciteDocRow{AccountId="c",Subject="common",PayloadJson="{\"categories\":[],\"cards\":[]}",Rev=1},
            new ReciteDocRow{AccountId="c",Subject="library",PayloadJson="{\"tags\":[],\"items\":[]}",Rev=1},
            new ReciteDocRow{AccountId="c",Subject="mindmap",PayloadJson="{\"sections\":[]}",Rev=1});
        await resultDb.SaveChangesAsync();
        app.Configuration["Study:EnableContrast"]="true";
        var enabledContrast=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.True(enabledContrast.GetProperty("contrastStudy").GetBoolean());
        Assert.Equal(1,enabledContrast.GetProperty("entityVersions").GetProperty("contrast_session")[0].GetInt32());
        var legacyCatalog=JsonNode.Parse(await c.GetStringAsync(contrastGroups))!.AsObject();
        Assert.Equal("legacy",legacyCatalog["source"]!.GetValue<string>());
        var legacyGroup=legacyCatalog["groups"]!.AsArray().Single()!;
        Assert.Equal(3,legacyGroup["group"]!["contentRev"]!.GetValue<long>());
        var key1=await StudyContrastKeyStore.LoadAsync(resultDb);
        var key2=await StudyContrastKeyStore.LoadAsync(resultDb);
        Assert.True(System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(key1,key2));
        Assert.False(legacyCatalog.ToJsonString().Contains(Convert.ToBase64String(key1),StringComparison.Ordinal));
        JsonObject SelfItem(JsonNode row,int memberIndex,string value)
        {
            var member=row["group"]!["members"]![memberIndex]!;
            var word=member["wordId"]!.GetValue<string>();
            return new(){["itemId"]=Guid.NewGuid().ToString(),["wordId"]=word,["mode"]="self-assessment",
                ["correctId"]=null,["selectedId"]=null,["durationMs"]=1000,
                ["snapshot"]=new JsonObject{["word"]=member["word"]!.DeepClone(),["reveal"]=member.DeepClone(),
                    ["value"]=value,["proof"]=row["memberProofs"]![word]!.DeepClone()}};
        }
        JsonObject ContrastPayload(JsonNode row,params JsonNode[] items)
        {
            var group=row["group"]!;
            return new(){["schemaVersion"]=1,["finishedAt"]=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                ["source"]=group["source"]!.DeepClone(),["groupGid"]=group["groupGid"]!.DeepClone(),
                ["contentRev"]=group["contentRev"]!.DeepClone(),["contentHash"]=group["contentHash"]!.DeepClone(),
                ["items"]=new JsonArray(items)};
        }
        var oldLegacy=ContrastPayload(legacyGroup,SelfItem(legacyGroup,0,"known"),SelfItem(legacyGroup,1,"unsure"));
        var legacyGid=Guid.NewGuid().ToString();
        var oldLegacyItem=PaceItem("contrast_session",legacyGid,0,oldLegacy);
        app.Configuration["Study:EnableContrast"]="false";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(c,"contrast-legacy",oldLegacyItem)).Status);
        app.Configuration["Study:EnableContrast"]="true";
        var contrastDay=await Day3();
        Assert.Equal("contrast",contrastDay.GetProperty("recommendation").GetProperty("task").GetString());
        Assert.Equal(3,contrastDay.GetProperty("recommendation").GetProperty("quantity").GetInt32());
        // Migration was explicit, not a side effect of the learning GET. Workspace inherits content, not legacy proofs.
        Assert.True(await ReciteMigration.ImportAsync(resultDb,"c",prepareContrast:true));
        var workspace=await resultDb.Database.SqlQuery<string>($"SELECT id AS \"Value\" FROM recite_workspaces WHERE account_id={"c"} AND kind='words'").SingleAsync();
        const string contrastEditor="/v1/editor/study/contrast";
        var editor=(await c.GetFromJsonAsync<StudyContrastGroups.EditorCatalog>(contrastEditor+"/configurations?workspaceId="+workspace))!;
        Assert.Equal("ready",editor.Status);
        Assert.Equal(3,editor.ChooseMembers.Count);
        var memberIds=editor.ChooseMembers.OrderBy(m=>m.Word).Select(m=>m.SourceItemId).ToArray();
        var definition=new StudyContrastGroups.Definition(Guid.NewGuid().ToString(),workspace,"人工辨析",null,[],memberIds,
            [new(Guid.NewGuid().ToString(),"请选择第一种含义",memberIds.Take(2).ToArray(),memberIds[0],"人工确认",false),
             new(Guid.NewGuid().ToString(),"请选择第二种含义",memberIds.Take(2).ToArray(),memberIds[1],"人工确认",false)]);
        var edit=new StudyContrastGroups.Edit("upsert",definition.GroupGid,workspace,editor.Cursor,0,definition);
        var previewResponse=await c.PostAsJsonAsync(contrastEditor+"/preview",edit);
        previewResponse.EnsureSuccessStatusCode();
        var preview=(await previewResponse.Content.ReadFromJsonAsync<StudyContrastGroups.Preview>())!;
        Assert.Equal("needs-confirmation",preview.Status);
        Assert.Equal(HttpStatusCode.BadRequest,(await c.PostAsJsonAsync(contrastEditor+"/save",edit)).StatusCode);
        definition=definition with {Choices=definition.Choices.Select(choice=>choice with{
            Confirmed=true,ConfirmationHash=preview.Proposed!.ConfirmationOptions!.Single(x=>x.ChoiceId==choice.ChoiceId).Fingerprint}).ToArray()};
        var save=await c.PostAsJsonAsync(contrastEditor+"/save",edit with{Definition=definition});
        save.EnsureSuccessStatusCode();
        Assert.True((await save.Content.ReadFromJsonAsync<StudyContrastGroups.EditResult>())!.Committed);
        var workspaceCatalog=JsonNode.Parse(await c.GetStringAsync(contrastGroups))!.AsObject();
        Assert.Equal("workspace",workspaceCatalog["source"]!.GetValue<string>());
        var workspaceGroup=workspaceCatalog["groups"]!.AsArray().Single(row=>row!["group"]!["groupGid"]!.GetValue<string>()==definition.GroupGid)!;
        Assert.Equal(2,workspaceGroup["questions"]!.AsArray().Count);
        JsonObject ChoiceItem(JsonNode question,bool? isCorrect)
        {
            var snap=question["snapshot"]!.DeepClone().AsObject();
            snap["choiceId"]=question["choiceId"]!.DeepClone();
            snap["confirmationHash"]=question["confirmationHash"]!.DeepClone();snap["proof"]=question["proof"]!.DeepClone();
            var correct=snap["correctId"]!.GetValue<string>();
            var other=snap["options"]!.AsArray().Select(o=>o!["wordId"]!.GetValue<string>()).First(x=>x!=correct);
            return new(){["itemId"]=Guid.NewGuid().ToString(),["wordId"]=correct,["mode"]="choice",
                ["correctId"]=correct,["selectedId"]=isCorrect==null?null:isCorrect.Value?correct:other,["durationMs"]=2000,["snapshot"]=snap};
        }
        var choice1=workspaceGroup["questions"]![0]!;var choice2=workspaceGroup["questions"]![1]!;
        var workspacePayload=ContrastPayload(workspaceGroup,ChoiceItem(choice1,false),ChoiceItem(choice2,false),ChoiceItem(choice1,true),
            SelfItem(workspaceGroup,0,"unsure"),ChoiceItem(choice2,null));
        // Change source content AFTER the signed snapshot was served; old signed material remains valid.
        var changedMember=memberIds[1];
        await resultDb.Database.ExecuteSqlInterpolatedAsync($"UPDATE recite_items SET body_json={"{\"category\":\"word\",\"meaning\":\"修订义\"}"},rev=3 WHERE account_id={"c"} AND id={changedMember}");
        var newCursor=editor.Cursor+2;
        await resultDb.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({"c"},{newCursor},'item',{changedMember})");
        var newerCatalog=JsonNode.Parse(await c.GetStringAsync(contrastGroups))!.AsObject();
        var updatedGroup=newerCatalog["groups"]!.AsArray().Single(row=>row!["group"]!["groupGid"]!.GetValue<string>()==definition.GroupGid)!;
        Assert.NotEqual(workspaceGroup["group"]!["contentHash"]!.GetValue<string>(),updatedGroup["group"]!["contentHash"]!.GetValue<string>());
        Assert.Empty(updatedGroup["questions"]!.AsArray());
        var forged=workspacePayload.DeepClone().AsObject();forged["items"]![0]!["snapshot"]!["proof"]=new string('0',64);
        Assert.Equal("CONTENT_PROOF_INVALID",Error(ResultsOf(await Push(c,"contrast-forged",PaceItem("contrast_session",Guid.NewGuid().ToString(),0,forged)))[0]));
        Assert.Equal("CONTENT_PROOF_INVALID",Error(ResultsOf(await Push(a,"contrast-foreign",PaceItem("contrast_session",Guid.NewGuid().ToString(),0,workspacePayload)))[0]));
        var workspaceGid=Guid.NewGuid().ToString();var workspaceItem=PaceItem("contrast_session",workspaceGid,0,workspacePayload);
        var uploaded=await Push(c,"contrast-workspace",workspaceItem);
        Assert.Equal("applied",Status(ResultsOf(uploaded)[0]));
        Assert.Equal(uploaded,await Push(c,"contrast-workspace",workspaceItem));
        Assert.Equal(4,(await Day3()).GetProperty("counts").GetProperty("contrast").GetInt32());
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"contrast-legacy",oldLegacyItem))[0])); // old signed legacy after migration
        Assert.Equal(6,(await Day3()).GetProperty("counts").GetProperty("contrast").GetInt32());
        var page5=await c.GetFromJsonAsync<JsonElement>(contrastList);
        Assert.Single(page5.GetProperty("items").EnumerateArray());
        Assert.Single((await c.GetFromJsonAsync<JsonElement>(contrastList+"&cursor="+page5.GetProperty("nextCursor").GetString())).GetProperty("items").EnumerateArray());
        Assert.Empty((await a.GetFromJsonAsync<JsonElement>(contrastList)).GetProperty("items").EnumerateArray());
        var activeContrast=(await resultDb.ContrastSessions.AsNoTracking().Where(r=>r.AccountId=="c"&&r.DeletedAt==0).ToListAsync())
            .Select(r=>new StudyContrastReview.Session("c",r.Gid,JsonSerializer.Deserialize<JsonElement>(r.PayloadJson)));
        var stats=StudyContrastReview.Summarize(activeContrast).Single(x=>x.Key.Source=="workspace");
        Assert.Equal(4,stats.Completed);Assert.Equal(3,stats.ObjectiveAnswered);Assert.Equal(1,stats.ObjectiveCorrect);
        Assert.Equal(2,stats.Directions.Count);Assert.All(stats.Directions,d=>Assert.Equal(1,d.Count));
        var firstContrast=await c.GetFromJsonAsync<JsonElement>(contrastChanges);
        Assert.Equal(workspaceGid,firstContrast.GetProperty("changes")[0].GetProperty("gid").GetString());
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"contrast-delete",PaceItem("contrast_session",workspaceGid,1,Tombstone())))[0]));
        Assert.Equal(2,(await Day3()).GetProperty("counts").GetProperty("contrast").GetInt32());
        Assert.Equal("STUDY_SESSION_DELETED",Error(ResultsOf(await Push(c,"contrast-stale",workspaceItem))[0]));
        Assert.All((await Pull(c,study:false)).GetProperty("changes").EnumerateArray(),change=>Assert.NotEqual("contrast_session",change.GetProperty("entity").GetString()));
        Assert.All((await Pull(c)).GetProperty("changes").EnumerateArray(),change=>Assert.Equal("calc_session",change.GetProperty("entity").GetString()));
        app.Configuration["Study:EnableContrast"]="false";
        Assert.False((await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures").GetProperty("contrastStudy").GetBoolean());
        Assert.Equal(2,(await Day3()).GetProperty("counts").GetProperty("contrast").GetInt32());
        Assert.Single((await c.GetFromJsonAsync<JsonElement>(contrastList)).GetProperty("items").EnumerateArray());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await c.GetAsync(contrastGroups)).StatusCode);
        // M7 optional personal study section, source history + dependency-only deleted profile,
        // explicitly unverified foreign contrast history, and ordinary parent collision detection.
        app.Configuration["Study:EnableStudyTransfer"]="true";
        var activeProfileId=Guid.NewGuid().ToString();
        var activeProfile=profile.DeepClone().AsObject();activeProfile["name"]="活动模板1";
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"m7-active-profile1",PaceItem("pace_profile",activeProfileId,0,activeProfile)))[0]));
        activeProfile["name"]="活动模板2";
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"m7-active-profile2",PaceItem("pace_profile",activeProfileId,1,activeProfile)))[0]));
        var currentPlan=(await Day3()).GetProperty("latestPlan");
        var shifted=JsonNode.Parse(currentPlan.GetProperty("payload").GetRawText())!.AsObject();
        shifted["zoneId"]="America/New_York";shifted["effectiveDay"]=(await Day3()).GetProperty("day").GetString();
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"m7-zone-history",new JsonObject{
            ["entity"]="study_plan",["gid"]=currentPlan.GetProperty("gid").GetString(),["op"]="upsert",
            ["baseRev"]=currentPlan.GetProperty("rev").GetInt32(),["payload"]=shifted}))[0]));
        resultDb.WebStates.AddRange(new WebState{AccountId="c",Key="learn:theme-portable",Value="light",Rev=1},
            new WebState{AccountId="c",Key="learn:pace-submit:fixture",Value="{\"idempotencyKey\":\"do-not-export-fixture\"}",Rev=1},
            new WebState{AccountId="c",Key="learn:custom-bad",Value="{\"token\":\"do-not-export-fixture\"}",Rev=1});
        await resultDb.SaveChangesAsync();
        var portableJson=await c.GetStringAsync(packagePath);
        Assert.DoesNotContain("do-not-export-fixture",portableJson);
        Assert.DoesNotContain("learn:pace-submit:fixture",portableJson);
        var package7=JsonNode.Parse(portableJson)!.AsObject();
        Assert.Equal(1,package7["study"]!["schemaVersion"]!.GetValue<int>());
        var portableStudy=package7["study"]!["items"]!.AsArray();
        Assert.DoesNotContain(portableStudy,i=>i!["payload"]!.AsObject().ContainsKey("deletedAt"));
        Assert.Equal(3,portableStudy.Count(i=>i!["entity"]!.GetValue<string>()=="study_plan"));
        Assert.Single(portableStudy,i=>i!["entity"]!.GetValue<string>()=="pace_profile"&&i["gid"]!.GetValue<string>()==profileGid&&i["payload"]!["_transferDependencyOnly"]!.GetValue<bool>());
        Assert.Equal(2,portableStudy.Count(i=>i!["entity"]!.GetValue<string>()=="pace_profile"&&i["gid"]!.GetValue<string>()==activeProfileId));
        // Global ordinary record ID collides on a different source account in this same center.
        var sameHost=await a.PostAsJsonAsync(packagePath+"?apply=false",package7);
        sameHost.EnsureSuccessStatusCode();
        var collision=await sameHost.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Contains(collision.GetProperty("conflicts").EnumerateArray(),x=>x.GetProperty("reason").GetString()=="TARGET_RECORD_CONFLICT");
        Assert.Contains(collision.GetProperty("pending").EnumerateArray(),x=>x.GetProperty("reason").GetString()=="PARENT_RECORD_CONFLICT");
        Assert.True(await resultDb.Records.AsNoTracking().AnyAsync(r=>r.AccountId=="c"&&r.Gid==androidParent));

        // Synthetic package from an independent center has its own unused parent id. Do not
        // auto-remap server data; this fixture only uses a distinct source ID before import.
        var copied=package7.DeepClone().AsObject();
        var independentParent="web-independent-"+Guid.NewGuid().ToString("N");
        foreach(var item in copied["items"]!.AsArray())
        {
            var entity=item!["entity"]!.GetValue<string>();var oldGid=item["gid"]!.GetValue<string>();var payload7=item["payload"]!;
            if(entity=="record"&&oldGid==androidParent)
            {
                item["gid"]=independentParent;payload7["gid"]=independentParent;
                payload7["clientSessionId"]=independentParent;payload7["submissionId"]=independentParent;
            }
            else if(payload7["recordGid"]?.GetValue<string>()==androidParent)
            {
                payload7["recordGid"]=independentParent;
                if(oldGid.StartsWith(androidParent+":",StringComparison.Ordinal))item["gid"]=independentParent+oldGid[androidParent.Length..];
            }
        }
        foreach(var e in copied["study"]!["items"]!.AsArray())
            if(e!["entity"]!.GetValue<string>()=="pace_result"&&e["payload"]!["recordGid"]!.GetValue<string>()==androidParent)
                e["payload"]!["recordGid"]=independentParent;
        app.Configuration["Study:EnableStudyTransfer"]="false";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await d.PostAsJsonAsync(packagePath+"?apply=true",copied)).StatusCode);
        app.Configuration["Study:EnableStudyTransfer"]="true";
        var tampered=copied.DeepClone().AsObject();tampered["study"]!["items"]![0]!["payload"]!["token"]="fixture-not-secret";
        Assert.Equal(HttpStatusCode.BadRequest,(await d.PostAsJsonAsync(packagePath+"?apply=true",tampered)).StatusCode);
        var hiddenTransport=copied.DeepClone().AsObject();
        hiddenTransport["items"]!.AsArray().First(i=>i!["entity"]!.GetValue<string>()=="record")!["payload"]!["settingsJson"]="{\"restoreGeneration\":\"fixture-not-secret\"}";
        Assert.Equal(HttpStatusCode.BadRequest,(await d.PostAsJsonAsync(packagePath+"?apply=true",hiddenTransport)).StatusCode);
        Assert.True(StudyTransfer.Portable(JsonSerializer.Deserialize<JsonElement>("""{"userAnswer":"{\"token\":\"literal answer text\"}"}""")));
        Assert.False(StudyTransfer.Portable(JsonSerializer.Deserialize<JsonElement>("""{"settingsJson":"{\"token\":\"internal\"}"}""")));
        var projectionConflict=copied.DeepClone().AsObject();
        projectionConflict["items"]!.AsArray().Single(i=>i!["entity"]!.GetValue<string>()=="study_plan")!["payload"]!["enabled"]=false;
        Assert.Equal(HttpStatusCode.BadRequest,(await d.PostAsJsonAsync(packagePath+"?apply=true",projectionConflict)).StatusCode);
        var preview7=await d.PostAsJsonAsync(packagePath+"?apply=false",copied);
        preview7.EnsureSuccessStatusCode();
        var proposed=await preview7.Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(proposed.GetProperty("committed").GetBoolean());
        Assert.True(proposed.GetProperty("added").GetInt32()>0);
        Assert.Contains(proposed.GetProperty("pending").EnumerateArray(),x=>x.GetProperty("reason").GetString()=="ROOT_MISSING_OR_DELETED");
        Assert.Equal(1,proposed.GetProperty("unverifiedHistorical").GetInt32());
        Assert.Empty(await resultDb.PaceResults.Where(r=>r.AccountId=="d").ToListAsync());
        Assert.Empty(await resultDb.ContrastSessions.Where(r=>r.AccountId=="d").ToListAsync());
        Assert.Empty(await resultDb.Revisions.Where(r=>r.AccountId=="d"&&r.Entity=="study_plan").ToListAsync());
        var real7=await d.PostAsJsonAsync(packagePath+"?apply=true",copied);
        real7.EnsureSuccessStatusCode();
        var applied7=await real7.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(applied7.GetProperty("committed").GetBoolean());
        Assert.Equal(proposed.GetProperty("added").GetInt32(),applied7.GetProperty("added").GetInt32());
        Assert.Equal(1,applied7.GetProperty("unverifiedHistorical").GetInt32());
        var retry7=await d.PostAsJsonAsync(packagePath+"?apply=true",copied);
        retry7.EnsureSuccessStatusCode();
        var repeated7=await retry7.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(0,repeated7.GetProperty("added").GetInt32());
        Assert.Contains(repeated7.GetProperty("pending").EnumerateArray(),x=>x.GetProperty("reason").GetString()=="ROOT_MISSING_OR_DELETED");
        var targetPlans=await resultDb.Revisions.AsNoTracking().Where(r=>r.AccountId=="d"&&r.Entity=="study_plan").OrderBy(r=>r.Rev).ToListAsync();
        Assert.Equal(new[]{1,2,3},targetPlans.Select(r=>r.Rev));
        var sourcePlans=await resultDb.Revisions.AsNoTracking().Where(r=>r.AccountId=="c"&&r.Entity=="study_plan").OrderBy(r=>r.Rev).ToListAsync();
        Assert.All(targetPlans.Zip(sourcePlans),pair=>Assert.True(JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(pair.First.PayloadJson),JsonSerializer.Deserialize<JsonElement>(pair.Second.PayloadJson))));
        Assert.Single(await resultDb.PaceProfiles.Where(r=>r.AccountId=="d"&&r.DeletedAt==0).ToListAsync());
        Assert.Equal(2,(await resultDb.PaceProfiles.SingleAsync(r=>r.AccountId=="d")).Rev);
        Assert.Single(await resultDb.PaceProfileDependencies.Where(r=>r.AccountId=="d"&&r.Gid==profileGid).ToListAsync());
        var targetResult=await resultDb.PaceResults.AsNoTracking().SingleAsync(r=>r.AccountId=="d");
        Assert.Equal(independentParent,targetResult.RecordGid);
        Assert.Equal(4000,JsonSerializer.Deserialize<JsonElement>(targetResult.PayloadJson).GetProperty("activeMs").GetInt32());
        Assert.Equal("STUDY_SESSION_DELETED",Error(ResultsOf(await Push(d,"m7-do-not-revive",PaceItem("pace_profile",profileGid,0,profile)))[0]));
        var importedContrast=await resultDb.ContrastSessions.AsNoTracking().SingleAsync(r=>r.AccountId=="d");
        Assert.Equal("unverified-history",JsonSerializer.Deserialize<JsonElement>(importedContrast.PayloadJson).GetProperty(StudyTransfer.ImportProvenance).GetString());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(d,"m7-new-contrast-disabled",PaceItem("contrast_session",Guid.NewGuid().ToString(),0,oldLegacy))).Status);
        Assert.Equal(2,await resultDb.CalcSessions.CountAsync(r=>r.AccountId=="d"&&r.DeletedAt==0));
        Assert.Single(await resultDb.WebStates.AsNoTracking().Where(r=>r.AccountId=="d").ToListAsync(),r=>r.Key=="learn:theme-portable");
        Assert.False(await resultDb.WebStates.AnyAsync(r=>r.AccountId=="d"&&r.Key.StartsWith("learn:pace")));
        // Dependency-only history is portable again, but can never appear as a live template.
        var reexport=JsonNode.Parse(await d.GetStringAsync(packagePath))!;
        Assert.Single(reexport["study"]!["items"]!.AsArray(),i=>i!["entity"]!.GetValue<string>()=="pace_profile"&&
            i["gid"]!.GetValue<string>()==profileGid&&i["payload"]!["_transferDependencyOnly"]!.GetValue<bool>());
        // A04: real HTTP edits which previously collapsed a UTC->Shanghai->UTC reservation
        // at the same upcoming midnight and moved a completed historical record to tomorrow.
        string clockToken,gateToken;
        var utcToday=DateOnly.FromDateTime(DateTime.UtcNow);
        var utcTomorrow=utcToday.AddDays(1);var utcYesterday=utcToday.AddDays(-1);
        string DayText(DateOnly day)=>day.ToString("yyyy-MM-dd");
        long Stamp(DateOnly day,int hour=0)=>new DateTimeOffset(day.ToDateTime(new TimeOnly(hour,0)),TimeSpan.Zero).ToUnixTimeMilliseconds();
        var clockBoundary=Stamp(utcTomorrow);
        using(var clockScope=app.Services.CreateScope())
        {
            var db=clockScope.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.Accounts.AddRange(new Account{Id="clock-audit",Identifier="clock-audit"},new Account{Id="gate-audit",Identifier="gate-audit"});
            await db.SaveChangesAsync();
            clockToken=(await Accounts.IssueTokenAsync(db,"clock-audit",1000,253402300799999L-1000)).AccessToken;
            gateToken=(await Accounts.IssueTokenAsync(db,"gate-audit",1000,253402300799999L-1000)).AccessToken;
            db.Records.Add(new RecordRow{Gid="clock-yesterday",AccountId="clock-audit",Status="done",SubmittedAt=Stamp(utcYesterday,20)});
            db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="clock-yesterday",QuestionGid="clock-question",Position=0,UserAnswer="A"});
            await db.SaveChangesAsync();
        }
        using var clockClient=app.GetTestClient();using var gateClient=app.GetTestClient();
        clockClient.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",clockToken);
        gateClient.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",gateToken);
        var clockGid=Guid.NewGuid().ToString();
        JsonObject ClockPlan(DateOnly day,string zone,string? policy=null,int exam=10)
        {
            var p=JsonNode.Parse("""{"schemaVersion":1,"enabled":true,"weekdayTargets":{"exam":10,"redo":0,"calc":0,"contrast":0},"weekendTargets":{"exam":10,"redo":0,"calc":0,"contrast":0}}""")!.AsObject();
            p["zoneId"]=zone;p["effectiveDay"]=DayText(day);p["weekdayTargets"]!["exam"]=exam;p["weekendTargets"]!["exam"]=exam;
            if(policy!=null)p["futurePolicy"]=policy;
            // Untrusted clock/timeline must never be accepted from a normal client.
            p["clockZoneId"]="America/New_York";
            return p;
        }
        async Task<JsonElement> ClockDays(DateOnly from,DateOnly to)=>(await clockClient.GetFromJsonAsync<JsonElement>(
            "/v1/study/days?from="+DayText(from)+"&to="+DayText(to))).GetProperty("days");
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-first",PaceItem("study_plan",clockGid,0,ClockPlan(utcYesterday,"UTC"))))[0]));
        Assert.Equal(1,(await ClockDays(utcYesterday,utcToday))[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-future-utc",PaceItem("study_plan",clockGid,1,ClockPlan(utcTomorrow,"UTC"))))[0]));
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-today-shanghai",PaceItem("study_plan",clockGid,2,ClockPlan(utcToday,"Asia/Shanghai","preserve"))))[0]));
        var clockPreserve=await ClockDays(utcYesterday,utcToday);
        Assert.Equal(1,clockPreserve[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal(0,clockPreserve[1].GetProperty("counts").GetProperty("exam").GetInt32());
        var preservePayload=clockPreserve[1].GetProperty("latestPlan").GetProperty("payload");
        Assert.Equal("Asia/Shanghai",preservePayload.GetProperty("zoneId").GetString());
        Assert.Equal("UTC",preservePayload.GetProperty("clockZoneId").GetString());
        Assert.Equal("UTC",DailyPlan.ZoneAt(preservePayload,Stamp(utcYesterday,20)).Id);
        Assert.Equal("UTC",DailyPlan.ZoneAt(preservePayload,clockBoundary-1).Id);
        Assert.Equal("UTC",DailyPlan.ZoneAt(preservePayload,clockBoundary).Id);
        Assert.Equal("UTC",DailyPlan.ZoneAt(preservePayload,clockBoundary+1).Id);
        Assert.All(preservePayload.GetProperty("zoneChanges").EnumerateArray(),z=>Assert.Equal(z.GetProperty("from").GetString(),z.GetProperty("to").GetString()));
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-target-only",PaceItem("study_plan",clockGid,3,ClockPlan(utcToday,"Asia/Shanghai","preserve",12))))[0]));
        var targetOnly=await ClockDays(utcYesterday,utcToday);
        Assert.Equal(1,targetOnly[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal(0,targetOnly[1].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-replace",PaceItem("study_plan",clockGid,4,ClockPlan(utcToday,"Asia/Shanghai","replace",13))))[0]));
        var repl=await ClockDays(utcYesterday,utcTomorrow);
        var replacePayload=repl[1].GetProperty("latestPlan").GetProperty("payload");
        Assert.Equal(6,repl[1].GetProperty("latestPlan").GetProperty("rev").GetInt32());
        Assert.Equal("UTC",DailyPlan.ZoneAt(replacePayload,clockBoundary-1).Id);
        Assert.Equal("Asia/Shanghai",DailyPlan.ZoneAt(replacePayload,clockBoundary).Id);
        Assert.Equal("Asia/Shanghai",DailyPlan.ZoneAt(replacePayload,clockBoundary+1).Id);
        Assert.Equal(1,repl[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal("applied",Status(ResultsOf(await Push(clockClient,"a04-cancel",PaceItem("study_plan",clockGid,6,ClockPlan(utcToday,"UTC","replace",14))))[0]));
        var canceled=await ClockDays(utcYesterday,utcTomorrow);
        var canceledPayload=canceled[1].GetProperty("latestPlan").GetProperty("payload");
        Assert.Equal("UTC",DailyPlan.ZoneAt(canceledPayload,clockBoundary-1).Id);
        Assert.Equal("UTC",DailyPlan.ZoneAt(canceledPayload,clockBoundary).Id);
        Assert.Equal("UTC",DailyPlan.ZoneAt(canceledPayload,clockBoundary+1).Id);
        Assert.Equal(1,canceled[0].GetProperty("counts").GetProperty("exam").GetInt32());
        Assert.Equal(0,canceled[1].GetProperty("counts").GetProperty("exam").GetInt32());

        // A08 independent rollback gates. Old M1 root sessions and completed exact receipts
        // keep working; disabled new writes (including complete packages) never leave a receipt.
        var gateGid=Guid.NewGuid().ToString();var gatePlan=PaceItem("study_plan",gateGid,0,ClockPlan(utcToday,"UTC"));
        app.Configuration["Study:EnableDailyPlan"]="false";app.Configuration["Study:EnableCalcReplay"]="false";
        var gated=(await gateClient.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.False(gated.GetProperty("entityVersions").TryGetProperty("study_plan",out _));
        Assert.True(gated.GetProperty("entityVersions").TryGetProperty("calc_session",out _));
        Assert.False(gated.GetProperty("calcReplay").GetBoolean());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(gateClient,"a08-plan",gatePlan)).Status);
        var gateRootGid=Guid.NewGuid().ToString();
        var gateRoot=r1.DeepClone().AsObject();gateRoot.Remove("sourceGid");gateRoot["items"]=new JsonArray(r1["items"]![0]!.DeepClone());
        Assert.Equal("applied",Status(ResultsOf(await Push(gateClient,"a08-m1",Item(gateRootGid,gateRoot)))[0]));
        var gateReplay=PaceItem("calc_session",Guid.NewGuid().ToString(),0,Replay(gateRootGid,gateRoot,1,gateRoot["items"]![0]!));
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(gateClient,"a08-replay",gateReplay)).Status);
        Assert.False(await resultDb.StudyPushReceipts.AnyAsync(r=>r.AccountId=="gate-audit"&&(r.Key=="a08-plan"||r.Key=="a08-replay")));
        app.Configuration["Study:EnableDailyPlan"]="true";app.Configuration["Study:EnableCalcReplay"]="true";
        var gatePlanReceipt=await Push(gateClient,"a08-plan",gatePlan);Assert.Equal("applied",Status(ResultsOf(gatePlanReceipt)[0]));
        var gateReplayReceipt=await Push(gateClient,"a08-replay",gateReplay);Assert.Equal("applied",Status(ResultsOf(gateReplayReceipt)[0]));
        Assert.Equal(2,await resultDb.StudyPushReceipts.CountAsync(r=>r.AccountId=="gate-audit"&&(r.Key=="a08-plan"||r.Key=="a08-replay")));
        var gateEnhanced=await gateClient.GetFromJsonAsync<JsonElement>(packagePath);
        app.Configuration["Study:EnableDailyPlan"]="false";app.Configuration["Study:EnableCalcReplay"]="false";
        Assert.Equal(gatePlanReceipt,await Push(gateClient,"a08-plan",gatePlan));Assert.Equal(gateReplayReceipt,await Push(gateClient,"a08-replay",gateReplay));
        Assert.Single((await gateClient.GetFromJsonAsync<JsonElement>(planPath)).GetProperty("changes").EnumerateArray());
        Assert.Equal(2,(await gateClient.GetFromJsonAsync<JsonElement>("/v1/study/calculations")).GetArrayLength());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await gateClient.PostAsJsonAsync(packagePath+"?apply=true",gateEnhanced)).StatusCode);
        var legacyPlanPackage=new JsonObject{["format"]="qbank-learning-v1",["items"]=new JsonArray(new JsonObject{
            ["entity"]="study_plan",["gid"]=gateGid,["payload"]=ClockPlan(utcToday,"UTC")})};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await gateClient.PostAsJsonAsync(packagePath+"?apply=true",legacyPlanPackage)).StatusCode);
        var legacyReplayPackage=new JsonObject{["format"]="qbank-learning-v1",["items"]=new JsonArray(new JsonObject{
            ["entity"]="calc_session",["gid"]=gateReplay["gid"]!.DeepClone(),["payload"]=gateReplay["payload"]!.DeepClone()})};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await gateClient.PostAsJsonAsync(packagePath+"?apply=true",legacyReplayPackage)).StatusCode);
        var legacyM1Package=new JsonObject{["format"]="qbank-learning-v1",["items"]=new JsonArray(new JsonObject{
            ["entity"]="calc_session",["gid"]=Guid.NewGuid().ToString(),["payload"]=gateRoot.DeepClone()})};
        (await gateClient.PostAsJsonAsync(packagePath+"?apply=true",legacyM1Package)).EnsureSuccessStatusCode();
        var gatedDelete=PaceItem("calc_session",gateReplay["gid"]!.GetValue<string>(),1,Tombstone());
        Assert.Equal("applied",Status(ResultsOf(await Push(gateClient,"a08-keep-delete",gatedDelete))[0]));
        app.Configuration["Study:EnableDailyPlan"]="true";app.Configuration["Study:EnableCalcReplay"]="true";
        // The default retired plan gate must not block restoration of a historical package.
        app.Configuration["Study:EnableDailyPlan"]=null;
        var retired=(await gateClient.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.False(retired.GetProperty("entityVersions").TryGetProperty("study_plan",out _));
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Push(gateClient,"retired-new-plan",gatePlan)).Status);
        Assert.Equal(gatePlanReceipt,await Push(gateClient,"a08-plan",gatePlan));
        (await gateClient.PostAsJsonAsync(packagePath+"?apply=true",legacyPlanPackage)).EnsureSuccessStatusCode();
        Assert.Single((await gateClient.GetFromJsonAsync<JsonElement>(planPath)).GetProperty("changes").EnumerateArray());
        app.Configuration["Study:EnableDailyPlan"]="true";
        // J01 same-account API simulation (three separate device headers; not a physical UI test).
        string j01Token;
        var j01Questions=Enumerable.Range(1,10).Select(i=>"j01-q"+i).ToArray();
        using(var j01Scope=app.Services.CreateScope())
        {
            var db=j01Scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.Accounts.Add(new Account{Id="j01",Identifier="j01-synthetic"});
            db.Libraries.Add(new Library{Gid="j01-library",AccountId="j01",Name="J01 synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="j01-set",LibraryGid="j01-library",Title="J01 synthetic"});
            db.Papers.Add(new Paper{Gid="j01-paper",SetGid="j01-set",Name="J01 synthetic",Published=true,AllowDownload=true});
            db.Questions.AddRange(j01Questions.Select((q,i)=>new Question{Gid=q,PaperGid="j01-paper",Position=i,Stem="J01 synthetic",Answer="A",OptionsJson="""["A","B"]"""}));
            db.ReciteDocs.Add(new ReciteDocRow{AccountId="j01",Subject="words",PayloadJson=legacyWords,Rev=3});
            await db.SaveChangesAsync();
            j01Token=(await Accounts.IssueTokenAsync(db,"j01",1000,253402300799999L-1000)).AccessToken;
        }
        using var j01Web=app.GetTestClient();using var j01Android=app.GetTestClient();using var j01Desktop=app.GetTestClient();
        foreach(var (client,device) in new[]{(j01Web,"web"),(j01Android,"android"),(j01Desktop,"desktop")})
        {
            client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",j01Token);
            client.DefaultRequestHeaders.Add("x-qbank-device",device);
        }
        app.Configuration["Study:EnableContrast"]="true";
        var j01Time=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var j01Date=DateOnly.FromDateTime(DateTime.UtcNow);
        var j01Day=j01Date.ToString("yyyy-MM-dd");
        var j01Plan=JsonNode.Parse("""{"schemaVersion":1,"zoneId":"Etc/UTC","enabled":true,"weekdayTargets":{"exam":10,"redo":2,"calc":4,"contrast":4},"weekendTargets":{"exam":10,"redo":2,"calc":4,"contrast":4}}""")!.AsObject();
        j01Plan["effectiveDay"]=j01Day;
        Assert.Equal("applied",Status(ResultsOf(await Push(j01Web,"j01-plan",PaceItem("study_plan",Guid.NewGuid().ToString(),0,j01Plan)))[0]));
        async Task J01Record(string key,string preset,string[] questionIds)
        {
            var recordGid="j01-"+key;
            var header=parentRecord.DeepClone().AsObject();
            header["gid"]=recordGid;header["payload"]!["paperGid"]="j01-paper";
            header["payload"]!["preset"]=preset;header["payload"]!["submittedAt"]=j01Time;
            header["payload"]!["selection"]=new JsonObject{["questionGids"]=new JsonArray(questionIds.Select(q=>(JsonNode?)JsonValue.Create(q)).ToArray())};
            Assert.Equal("applied",Status(ResultsOf(await Push(j01Android,"j01-record-"+key,header))[0]));
            var answers=questionIds.Select((qid,i)=>PaceItem("record_answer",qid,0,new JsonObject{
                ["recordGid"]=recordGid,["position"]=i,["userAnswer"]="A",["correct"]=true,["earned"]=1,["full"]=1})).ToArray();
            var result=await Push(j01Android,"j01-answers-"+key,answers);
            Assert.All(ResultsOf(result).EnumerateArray(),r=>Assert.Equal("applied",Status(r)));
        }
        await J01Record("exam8","",j01Questions.Take(8).ToArray());
        await J01Record("redo2","wrong_redo",j01Questions.Take(2).ToArray());
        var j01Calc=r1.DeepClone().AsObject();j01Calc["finishedAt"]=j01Time;
        j01Calc["items"]=new JsonArray(j01Calc["items"]!.AsArray().Take(4).Select(i=>i!.DeepClone()).ToArray());
        Assert.Equal("applied",Status(ResultsOf(await Push(j01Web,"j01-calc4",Item(Guid.NewGuid().ToString(),j01Calc)))[0]));
        var j01Catalog=JsonNode.Parse(await j01Desktop.GetStringAsync(contrastGroups))!;
        var j01Group=j01Catalog["groups"]!.AsArray().First()!;
        for(var n=0;n<2;n++)
        {
            var p=ContrastPayload(j01Group,SelfItem(j01Group,0,"known"),SelfItem(j01Group,1,"unsure"));
            p["finishedAt"]=j01Time;
            Assert.Equal("applied",Status(ResultsOf(await Push(j01Desktop,"j01-contrast-"+n,
                PaceItem("contrast_session",Guid.NewGuid().ToString(),0,p)))[0]));
        }
        async Task<JsonElement> J01Read(HttpClient client,string day)=>(await client.GetFromJsonAsync<JsonElement>("/v1/study/days?from="+day+"&to="+day)).GetProperty("days")[0];
        foreach(var client in new[]{j01Web,j01Android,j01Desktop})
        {
            var progress=await J01Read(client,j01Day);var counts=progress.GetProperty("counts");
            Assert.Equal(8,counts.GetProperty("exam").GetInt32());Assert.Equal(4,counts.GetProperty("calc").GetInt32());
            Assert.Equal(4,counts.GetProperty("contrast").GetInt32());Assert.Equal(2,counts.GetProperty("redo").GetInt32());
            Assert.Equal(3,progress.GetProperty("done").GetInt32());Assert.Equal(4,progress.GetProperty("active").GetInt32());
            Assert.Equal("exam",progress.GetProperty("recommendation").GetProperty("task").GetString());
            Assert.Equal(2,progress.GetProperty("recommendation").GetProperty("quantity").GetInt32());
        }
        await J01Record("exam2","",j01Questions.Skip(8).ToArray());
        foreach(var client in new[]{j01Web,j01Android,j01Desktop})
        {
            var progress=await J01Read(client,j01Day);
            Assert.Equal(10,progress.GetProperty("counts").GetProperty("exam").GetInt32());
            Assert.Equal(4,progress.GetProperty("done").GetInt32());
            var nextDay=await J01Read(client,j01Date.AddDays(1).ToString("yyyy-MM-dd"));
            Assert.Equal(0,nextDay.GetProperty("done").GetInt32());
            Assert.All(nextDay.GetProperty("counts").EnumerateObject(),p=>Assert.Equal(0,p.Value.GetInt32()));
        }
        // J03: every newly introduced stream has >=201 actual commits, with exact expanded
        // revisions on a replayed second page and a final tombstone. Ordinary parent writes
        // occur first; subsequent study-only writes cannot advance either old cursor.
        app.Configuration["Study:EnablePaceControl"]="true";
        app.Configuration["Study:EnableContrast"]="true";
        var j03Parents=Enumerable.Range(0,201).Select(_=>Guid.NewGuid().ToString()).ToArray();
        var j03ParentItems=j03Parents.Select(id=>{
            var item=parentRecord.DeepClone().AsObject();item["gid"]=id;return item;
        }).ToArray();
        Assert.All(ResultsOf(await Push(c,"j03-parent-headers",j03ParentItems)).EnumerateArray(),x=>Assert.Equal("applied",Status(x)));
        var beforeJ03=await c.GetFromJsonAsync<JsonElement>("/v1/sync/status");
        var oldCalcJ03=await Pull(c);
        var oldCalcCursorJ03=oldCalcJ03.GetProperty("nextCursor").GetString();
        var oldOrdinaryHeadJ03=beforeJ03.GetProperty("latestSeq").GetInt64();
        var beforeJ03Heads=beforeJ03.GetProperty("studyFeatures").GetProperty("entityHeads");
        var j03ProfileGid=Guid.NewGuid().ToString();
        var j03Profiles=Enumerable.Range(0,201).Select(rev=>{
            var payload=profile.DeepClone().AsObject();payload["name"]="J03模板"+(rev+1);
            return PaceItem("pace_profile",j03ProfileGid,rev,payload);
        }).ToArray();
        var j03ProfilePush=await Push(c,"j03-profiles",j03Profiles);
        Assert.All(ResultsOf(j03ProfilePush).EnumerateArray(),x=>Assert.Equal("applied",Status(x)));
        Assert.Equal(j03ProfilePush,await Push(c,"j03-profiles",j03Profiles));
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"j03-delete-profile",PaceItem("pace_profile",j03ProfileGid,201,Tombstone())))[0]));
        var j03PaceGids=j03Parents.Select(_=>Guid.NewGuid().ToString()).ToArray();
        var j03PaceItems=j03Parents.Zip(j03PaceGids).Select(pair=>{
            var payload=paceResult.DeepClone().AsObject();payload["recordGid"]=pair.First;
            return PaceItem("pace_result",pair.Second,0,payload);
        }).ToArray();
        var j03PacePush=await Push(c,"j03-pace-results",j03PaceItems);
        Assert.All(ResultsOf(j03PacePush).EnumerateArray(),x=>Assert.Equal("applied",Status(x)));
        Assert.Equal(j03PacePush,await Push(c,"j03-pace-results",j03PaceItems));
        var j03ContrastGids=Enumerable.Range(0,201).Select(_=>Guid.NewGuid().ToString()).ToArray();
        var j03ContrastItems=j03ContrastGids.Select(id=>{
            var payload=oldLegacy.DeepClone().AsObject();
            foreach(var item in payload["items"]!.AsArray())item!["itemId"]=Guid.NewGuid().ToString();
            return PaceItem("contrast_session",id,0,payload);
        }).ToArray();
        var j03ContrastPush=await Push(c,"j03-contrast-sessions",j03ContrastItems);
        Assert.All(ResultsOf(j03ContrastPush).EnumerateArray(),x=>Assert.Equal("applied",Status(x)));
        Assert.Equal(j03ContrastPush,await Push(c,"j03-contrast-sessions",j03ContrastItems));
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"j03-delete-contrast",PaceItem("contrast_session",j03ContrastGids[^1],1,Tombstone())))[0]));
        Assert.Empty((await Pull(c,oldCalcCursorJ03!)).GetProperty("changes").EnumerateArray());
        Assert.Equal(oldOrdinaryHeadJ03,(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("latestSeq").GetInt64());
        var j03DeleteParent=removedParent.DeepClone().AsObject();j03DeleteParent["gid"]=j03Parents[^1];
        j03DeleteParent["payload"]!["recordGid"]=j03Parents[^1];
        Assert.Equal("applied",Status(ResultsOf(await Push(c,"j03-delete-parent",j03DeleteParent))[0]));
        foreach(var entity in new[]{"pace_profile","pace_result","contrast_session"})
        {
            var prior=beforeJ03Heads.GetProperty(entity).GetString();
            var path=$"/v1/sync/changes?scope=study-v1&entity={entity}&expand=true&limit=200&cursor=";
            var j03FirstPage=await c.GetFromJsonAsync<JsonElement>(path+prior);
            Assert.Equal(200,j03FirstPage.GetProperty("changes").GetArrayLength());Assert.True(j03FirstPage.GetProperty("hasMore").GetBoolean());
            var cursor2=j03FirstPage.GetProperty("nextCursor").GetString();
            var j03SecondPage=await c.GetFromJsonAsync<JsonElement>(path+cursor2);
            Assert.Equal(2,j03SecondPage.GetProperty("changes").GetArrayLength());Assert.False(j03SecondPage.GetProperty("hasMore").GetBoolean());
            Assert.True(JsonElement.DeepEquals(j03SecondPage,await c.GetFromJsonAsync<JsonElement>(path+cursor2)));
            var combined=j03FirstPage.GetProperty("changes").EnumerateArray().Concat(j03SecondPage.GetProperty("changes").EnumerateArray()).ToArray();
            Assert.All(combined,x=>Assert.Equal(entity,x.GetProperty("entity").GetString()));
            var seqs=combined.Select(x=>x.GetProperty("seq").GetInt64()).ToArray();
            Assert.Equal(202,seqs.Distinct().Count());Assert.Equal(seqs.Order(),seqs);
            Assert.True(combined[^1].GetProperty("payload").TryGetProperty("deletedAt",out _));
            Assert.Equal(entity=="pace_profile"?202:2,combined[^1].GetProperty("rev").GetInt32());
            Assert.Equal(entity=="pace_profile"?j03ProfileGid:entity=="pace_result"?j03PaceGids[^1]:j03ContrastGids[^1],combined[^1].GetProperty("gid").GetString());
            if(entity=="pace_profile")
            {
                Assert.Equal("J03模板1",combined[0].GetProperty("payload").GetProperty("name").GetString());
                Assert.Equal("J03模板201",combined[^2].GetProperty("payload").GetProperty("name").GetString());
            }
            var other=await a.GetFromJsonAsync<JsonElement>(path+seqs[^1]);
            Assert.True(other.GetProperty("resetRequired").GetBoolean());Assert.Empty(other.GetProperty("changes").EnumerateArray());
        }
        // All five actual entity streams recover from zero against one captured generation/heads.
        var recoveryStart=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        var recoveryHeads=recoveryStart.GetProperty("entityHeads");
        var recoveryGeneration=recoveryStart.GetProperty("restoreGeneration").GetString();
        string RecoveryPage(string entity,string cursor="0")=>$"/v1/sync/changes?scope=study-v1&entity={entity}&expand=true&limit=200&cursor={cursor}&recoveryGeneration={recoveryGeneration}&recoveryHead={recoveryHeads.GetProperty(entity).GetString()}";
        app.Configuration["Study:EnableControlledRecovery"]="false";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await c.GetAsync(RecoveryPage("calc_session"))).StatusCode);
        app.Configuration["Study:EnableControlledRecovery"]="true";
        Assert.Equal(HttpStatusCode.BadRequest,(await c.GetAsync("/v1/sync/changes?scope=study-v1&entity=calc_session&expand=true&recoveryGeneration="+recoveryGeneration)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await c.GetAsync(RecoveryPage("calc_session").Replace("expand=true","expand=false"))).StatusCode);
        foreach(var entity in StudySync.Entities)
        {
            var cursor="0";var rowsSeen=new List<long>();var pages=0;JsonElement page;
            do
            {
                using var response=await c.GetAsync(RecoveryPage(entity,cursor));response.EnsureSuccessStatusCode();
                Assert.Contains("no-store",response.Headers.CacheControl!.ToString());
                page=await response.Content.ReadFromJsonAsync<JsonElement>();
                Assert.Equal(recoveryGeneration,page.GetProperty("restoreGeneration").GetString());
                Assert.Equal(recoveryHeads.GetProperty(entity).GetString(),page.GetProperty("headCursor").GetString());
                Assert.False(page.GetProperty("resetRequired").GetBoolean());
                foreach(var row in page.GetProperty("changes").EnumerateArray())
                {
                    Assert.Equal(entity,row.GetProperty("entity").GetString());
                    Assert.Equal(JsonValueKind.Object,row.GetProperty("payload").ValueKind);
                    rowsSeen.Add(row.GetProperty("seq").GetInt64());
                }
                cursor=page.GetProperty("nextCursor").GetString()!;pages++;
            }while(page.GetProperty("hasMore").GetBoolean());
            Assert.Equal(recoveryHeads.GetProperty(entity).GetString(),cursor);
            Assert.Equal(await resultDb.Changes.CountAsync(r=>r.AccountId=="c"&&r.Entity==entity),rowsSeen.Count);
            Assert.Equal(rowsSeen.Order(),rowsSeen);Assert.Equal(rowsSeen.Count,rowsSeen.Distinct().Count());Assert.True(pages>=1);
        }
        var recoveryEnd=(await c.GetFromJsonAsync<JsonElement>("/v1/sync/status")).GetProperty("studyFeatures");
        Assert.True(JsonElement.DeepEquals(recoveryHeads,recoveryEnd.GetProperty("entityHeads")));
        Assert.Equal(recoveryGeneration,recoveryEnd.GetProperty("restoreGeneration").GetString());
        // A subsequent actual write makes the old captured head unusable; do not return partial data.
        var newRecoveryCalc=Payload();newRecoveryCalc.Remove("sourceGid");newRecoveryCalc["finishedAt"]=t;
        if(pg)
        {
            recoveryBarrier.Arm();
            var pendingPage=c.GetAsync(RecoveryPage("calc_session"));
            try
            {
                await recoveryBarrier.Reached.WaitAsync(TimeSpan.FromSeconds(20));
                Assert.Equal("applied",Status(ResultsOf(await Push(c,"recovery-head-changed",Item(Guid.NewGuid().ToString(),newRecoveryCalc)))[0]));
            }
            finally{recoveryBarrier.Release();}
            using var concurrentPage=await pendingPage;
            Assert.Equal(HttpStatusCode.Conflict,concurrentPage.StatusCode);
            var concurrentBody=await concurrentPage.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("head_changed",concurrentBody.GetProperty("status").GetString());Assert.False(concurrentBody.TryGetProperty("changes",out _));
        }
        else Assert.Equal("applied",Status(ResultsOf(await Push(c,"recovery-head-changed",Item(Guid.NewGuid().ToString(),newRecoveryCalc)))[0]));
        using(var headChanged=await c.GetAsync(RecoveryPage("calc_session")))
        {
            Assert.Equal(HttpStatusCode.Conflict,headChanged.StatusCode);
            var body=await headChanged.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("head_changed",body.GetProperty("status").GetString());Assert.False(body.TryGetProperty("changes",out _));
        }
        // The marker is rotated only here on the synthetic isolated restore target; the old
        // request detects generation change even when another entity's head is unchanged.
        var newGeneration=await StudyRestoreGeneration.RotateAfterVerifiedRestoreAsync(resultDb);
        Assert.NotEqual(recoveryGeneration,newGeneration);
        using(var generationChanged=await c.GetAsync(RecoveryPage("study_plan")))
        {
            Assert.Equal(HttpStatusCode.Conflict,generationChanged.StatusCode);
            var body=await generationChanged.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("generation_changed",body.GetProperty("status").GetString());Assert.False(body.TryGetProperty("changes",out _));
        }
        var oldReceipt=await Receipt(a,planReceipt);
        Assert.Equal("generation_changed",oldReceipt.GetProperty("status").GetString());Assert.False(oldReceipt.TryGetProperty("response",out _));
        var restoredReceipt=await Receipt(a,planReceipt with{generation=newGeneration});
        Assert.Equal("matched",restoredReceipt.GetProperty("status").GetString());
        Assert.True(JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(createdPlan.Text),restoredReceipt.GetProperty("response")));
        await resultDb.Database.ExecuteSqlRawAsync("DELETE FROM accounts WHERE id='c'");
        Assert.Empty(await resultDb.ContrastSessions.Where(r=>r.AccountId=="c").ToListAsync());
        Assert.Empty(await resultDb.Revisions.Where(r=>r.AccountId=="c"&&r.Entity=="contrast_session").ToListAsync());
        Assert.Empty(await resultDb.PaceProfiles.Where(r=>r.AccountId=="c").ToListAsync());
        Assert.Empty(await resultDb.PaceResults.Where(r=>r.AccountId=="c").ToListAsync());
        Assert.Empty(await resultDb.Revisions.Where(r=>r.AccountId=="c"&&(r.Entity=="pace_profile"||r.Entity=="pace_result")).ToListAsync());
        Assert.Empty(await resultDb.Changes.Where(r=>r.AccountId=="c"&&(r.Entity=="pace_profile"||r.Entity=="pace_result")).ToListAsync());
    }
}
