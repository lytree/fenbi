using System.Data.Common;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using Xunit;
using Xunit.Abstractions;

namespace QBank.Server.ContractTests;

public sealed class LearningTransferBudgetTests(ITestOutputHelper output)
{
    sealed class QueryCounter:DbCommandInterceptor
    {
        public List<string> Queries {get;}=[];
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,CommandEventData eventData,
            InterceptionResult<DbDataReader> result,CancellationToken cancellationToken=default)
        {Queries.Add(command.CommandText);return ValueTask.FromResult(result);}
    }
    static string Id(int i)=>new Guid(i,0,0,0,0,0,0,0,0,0,0).ToString();
    const string Owner="transfer-budget-source";
    const string Other="transfer-budget-other";

    [Fact]
    public async Task Five_thousand_records_and_answers_have_bounded_queries_exact_limit_and_no_snapshot_substitution()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:");await sql.OpenAsync();
        await RunLarge(o=>o.UseSqlite(sql),false);
    }

    [StudyPostgresFact]
    public async Task Postgres_five_thousand_records_and_answers_same_budget_and_repeat()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){
            Pooling=false,SearchPath="transfer_budget_"+Guid.NewGuid().ToString("N")};
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        try{await RunLarge(o=>o.UseNpgsql(connection.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }

    async Task RunLarge(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var counter=new QueryCounter();
        var builder=WebApplication.CreateBuilder();builder.WebHost.UseTestServer();builder.Logging.ClearProviders();
        builder.Configuration["Study:EnableStudyTransfer"]="true";
        builder.Services.AddDbContext<QBankDbContext>(o=>{configure(o);o.AddInterceptors(counter);});
        await using var app=builder.Build();app.MapLearningTransfer();await app.StartAsync();
        string token,otherToken;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            db.Accounts.AddRange(new Account{Id=Owner,Identifier=Owner},new Account{Id=Other,Identifier=Other});
            await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,Owner,1000,253402300799999L-1000)).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,Other,1000,253402300799999L-1000)).AccessToken;
            for(var start=1;start<=5000;start+=250)
            {
                for(var i=start;i<start+250;i++)
                {
                    var gid=Id(i);
                    db.Records.Add(new RecordRow{AccountId=Owner,Gid=gid,PaperGid="p",Status="done",ClientSessionId=gid,SubmissionId=gid});
                    db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=gid,QuestionGid="reused-question",UserAnswer="A"});
                    if(i!=5000)db.RecordQuestionSnapshots.Add(new RecordQuestionSnapshotRow{RecordGid=gid,QuestionGid="reused-question",ContentJson=JsonSerializer.Serialize(new{unique=i})});
                }
                await db.SaveChangesAsync();db.ChangeTracker.Clear();
            }
            // A separate owner may use the same question ID, but never donate a substitute snapshot.
            db.Records.Add(new RecordRow{Gid=Id(5001),AccountId=Other,PaperGid="p",Status="done"});
            db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=Id(5001),QuestionGid="reused-question",UserAnswer="B"});
            db.RecordQuestionSnapshots.Add(new RecordQuestionSnapshotRow{RecordGid=Id(5001),QuestionGid="reused-question",ContentJson="{\"privateOther\":true}"});
            await db.SaveChangesAsync();
        }
        using var client=app.GetTestClient();client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        counter.Queries.Clear();var watch=Stopwatch.StartNew();
        var response=await client.GetAsync("/v1/learning-package");response.EnsureSuccessStatusCode();
        var bytes=await response.Content.ReadAsByteArrayAsync();using var json=JsonDocument.Parse(bytes);
        var items=json.RootElement.GetProperty("items").EnumerateArray().ToArray();
        Assert.Equal(10_000,items.Length);Assert.Equal(5000,items.Count(x=>x.GetProperty("entity").GetString()=="record"));
        var answers=items.Where(x=>x.GetProperty("entity").GetString()=="record_answer").Select(x=>x.GetProperty("payload")).ToArray();
        Assert.Equal(5000,answers.Length);
        foreach(var a in answers)
        {
            var isMissing=a.GetProperty("recordGid").GetString()==Id(5000);
            Assert.Equal(!isMissing,a.TryGetProperty("questionSnapshot",out var snapshot));
            if(!isMissing)Assert.Equal(Id(snapshot.GetProperty("unique").GetInt32()),a.GetProperty("recordGid").GetString());
        }
        Assert.DoesNotContain("privateOther",System.Text.Encoding.UTF8.GetString(bytes));
        var snapshotQueries=counter.Queries.Count(q=>q.Contains("record_question_snapshots",StringComparison.OrdinalIgnoreCase));
        Assert.Equal(2,snapshotQueries);Assert.True(counter.Queries.Count<50,$"Queries: {counter.Queries.Count}");
        output.WriteLine($"5000 parents + 5000 answers, {bytes.Length} bytes, {counter.Queries.Count} queries ({snapshotQueries} joined snapshots), {watch.ElapsedMilliseconds} ms");
        // Repeated same-owner import checks all existing parent identities without per-parent SQL.
        counter.Queries.Clear();watch.Restart();
        using(var content=new ByteArrayContent(bytes))
        {
            content.Headers.ContentType=new MediaTypeHeaderValue("application/json");
            var replay=await client.PostAsync("/v1/learning-package?apply=true",content);replay.EnsureSuccessStatusCode();
            var result=await replay.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(0,result.GetProperty("added").GetInt32());Assert.Equal(10000,result.GetProperty("skipped").GetInt32());
            Assert.Empty(result.GetProperty("conflicts").EnumerateArray());
            Assert.True(counter.Queries.Count<60,$"Import queries: {counter.Queries.Count}");
            output.WriteLine($"Repeated import: {counter.Queries.Count} queries, {watch.ElapsedMilliseconds} ms, 0 new items");
        }
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.RecordItems.Add(new RecordItemRow{RecordGid=Id(1),QuestionGid="reused-question"});await db.SaveChangesAsync();
        }
        counter.Queries.Clear();response=await client.GetAsync("/v1/learning-package");
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge,response.StatusCode);
        Assert.Contains("10,000",await response.Content.ReadAsStringAsync());
        Assert.DoesNotContain(counter.Queries,q=>q.Contains("record_question_snapshots",StringComparison.OrdinalIgnoreCase));
        // Legacy format still preserves its previous byte-only limit (not the enhanced 10k cap).
        builder.Configuration["Study:EnableStudyTransfer"]="false";
        counter.Queries.Clear();response=await client.GetAsync("/v1/learning-package");
        response.EnsureSuccessStatusCode();using var raw=JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync());
        Assert.Equal(10001,raw.RootElement.GetProperty("items").GetArrayLength());Assert.False(raw.RootElement.TryGetProperty("study",out _));
        var item=raw.RootElement.GetProperty("items").EnumerateArray().Single(x=>x.GetProperty("entity").GetString()=="record_item");
        Assert.Equal(1,item.GetProperty("payload").GetProperty("questionSnapshot").GetProperty("unique").GetInt32());
        using var other=app.GetTestClient();other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        var otherPackage=await other.GetFromJsonAsync<JsonElement>("/v1/learning-package");
        Assert.Equal(2,otherPackage.GetProperty("items").GetArrayLength());
    }

    [Fact]
    public async Task Byte_limit_fails_without_partial_package_and_preview_and_repeated_import_remain_atomic()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:");await sql.OpenAsync();
        var builder=WebApplication.CreateBuilder();builder.WebHost.UseTestServer();builder.Logging.ClearProviders();
        builder.Configuration["Study:EnableStudyTransfer"]="true";
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        await using var app=builder.Build();app.MapLearningTransfer();await app.StartAsync();
        string token,other;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();await db.Database.EnsureCreatedAsync();
            db.Accounts.AddRange(new Account{Id=Owner,Identifier=Owner},new Account{Id=Other,Identifier=Other});
            await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,Owner,1000,253402300799999L-1000)).AccessToken;
            other=(await Accounts.IssueTokenAsync(db,Other,1000,253402300799999L-1000)).AccessToken;
            for(int i=1;i<=26;i++)
                db.Records.Add(new RecordRow{Gid=Id(i),AccountId=Owner,Name=new string('汉',180000),Status="done"});
            await db.SaveChangesAsync();
        }
        using var client=app.GetTestClient();client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        var response=await client.GetAsync("/v1/learning-package");
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge,response.StatusCode);
        var body=await response.Content.ReadAsStringAsync();Assert.Contains("25 MiB",body);Assert.DoesNotContain("qbank-learning-v1",body);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();Assert.Equal(26,await db.Records.CountAsync());
        }
        using(var orphanTarget=app.GetTestClient())
        {
            orphanTarget.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",other);
            var orphan=new{format="qbank-learning-v1",items=new[]{new{entity="record_answer",gid="missing-question",payload=new{recordGid=Id(9999),questionGid="missing-question"}}},study=new{schemaVersion=1,items=Array.Empty<object>()}};
            foreach(var apply in new[]{"false","true"})
            {
                var r=await orphanTarget.PostAsJsonAsync("/v1/learning-package?apply="+apply,orphan);r.EnsureSuccessStatusCode();
                var imported=await r.Content.ReadFromJsonAsync<JsonElement>();
                Assert.Equal(0,imported.GetProperty("added").GetInt32());
                Assert.Equal("PARENT_RECORD_MISSING",imported.GetProperty("pending")[0].GetProperty("reason").GetString());
            }
        }
        var legacy=new{format="qbank-learning-v1",items=new object[]{new{entity="web_state",gid="learn:safe-qa",payload=new{value="{\"v\":1}"}}},study=new{schemaVersion=1,items=Array.Empty<object>()}};
        using var target=app.GetTestClient();target.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",other);
        foreach(var apply in new[]{"false","true","true"})
        {
            var r=await target.PostAsJsonAsync("/v1/learning-package?apply="+apply,legacy);r.EnsureSuccessStatusCode();
            var imported=await r.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(apply=="true",imported.GetProperty("committed").GetBoolean());
            using var scope=app.Services.CreateScope();var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(apply=="false"?0:1,await db.WebStates.CountAsync(x=>x.AccountId==Other));
        }
    }
}
