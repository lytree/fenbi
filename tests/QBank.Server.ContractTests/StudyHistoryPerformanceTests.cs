using System.Diagnostics;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using Xunit;
using Xunit.Abstractions;

namespace QBank.Server.ContractTests;

// Opt-in and synthetic only: no default CI or existing database benchmark.
public sealed class StudyHistoryPerfFactAttribute : FactAttribute
{
    public StudyHistoryPerfFactAttribute()
    {
        if(Environment.GetEnvironmentVariable("QBANK_STUDY_PERF")!="1")Skip="Explicit synthetic 10k history performance test disabled";
    }
}
public sealed class StudyHistoryPgPerfFactAttribute : FactAttribute
{
    public StudyHistoryPgPerfFactAttribute()
    {
        if(Environment.GetEnvironmentVariable("QBANK_STUDY_PERF")!="1" ||
           string.IsNullOrEmpty(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")))
            Skip="Explicit independent QA PostgreSQL required";
    }
}

public sealed class StudyHistoryPerformanceTests(ITestOutputHelper output)
{
    const string Owner="perf-study-synthetic";
    static string Id(int i)=>new Guid(i,0,0,0,0,0,0,0,0,0,1).ToString();
    static long Mb(long bytes)=>bytes/1024/1024;
    static string Text(JsonElement e,string field)=>e.GetProperty(field).GetString()!;

    [StudyHistoryPerfFact]
    public async Task Sqlite_10k_real_history_http()
    {
        var temp=Directory.CreateTempSubdirectory("fenbi-study-perf-");
        try
        {
            var path=Path.Combine(temp.FullName,"qa.sqlite");
            await Run("sqlite",o=>o.UseSqlite($"Data Source={path};Pooling=False"),false);
            output.WriteLine($"Database file MiB={Mb(new FileInfo(path).Length)}");
            // Explicit opt-in fixture for separate loopback browser/device benchmarks.
            var fixtureRoot=Environment.GetEnvironmentVariable("QBANK_STUDY_PERF_EXPORT_ROOT");
            if(!string.IsNullOrWhiteSpace(fixtureRoot))
            {
                var root=Path.GetFullPath(fixtureRoot);
                var tempRoot=Path.GetFullPath(Path.GetTempPath());
                if(!root.StartsWith(tempRoot,StringComparison.OrdinalIgnoreCase)||
                   !Path.GetFileName(root).StartsWith("FenbiM7QA-",StringComparison.Ordinal)||
                   !Directory.Exists(root)||
                   (File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0||
                   string.IsNullOrEmpty(Environment.GetEnvironmentVariable("QBANK_STUDY_PERF_QA_PASSWORD")))
                    throw new InvalidOperationException("Only an explicit synthetic temporary fixture is allowed");
                File.Copy(path,Path.Combine(root,"perf-fixture.sqlite"),false);
            }
        }
        finally{temp.Delete(true);}
    }

    [StudyHistoryPgPerfFact]
    public async Task Postgres_10k_real_history_http()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){
            Pooling=false,SearchPath="study_perf_"+Guid.NewGuid().ToString("N")};
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        var pooled=Environment.GetEnvironmentVariable("QBANK_STUDY_PERF_PG_POOLING")=="1";
        var dataConnection=new NpgsqlConnectionStringBuilder(connection.ConnectionString){Pooling=pooled};
        try{
            await Run(pooled?"postgres-pooled":"postgres-unpooled",o=>o.UseNpgsql(dataConnection.ConnectionString),true);
            await using var size=new NpgsqlCommand("SELECT COALESCE(SUM(pg_total_relation_size(c.oid)),0)::bigint FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=@schema AND c.relkind='r'",pg);
            size.Parameters.AddWithValue("schema",schema);
            output.WriteLine($"Schema tables+indexes MiB={Mb((long)(await size.ExecuteScalarAsync())!)}");
        }
        finally{
            // Only clear the isolated schema-specific pool in this test process.
            if(pooled){using var poolKey=new NpgsqlConnection(dataConnection.ConnectionString);NpgsqlConnection.ClearPool(poolKey);}
            await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);await drop.ExecuteNonQueryAsync();
        }
    }

    async Task Run(string provider,Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var builder=WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();builder.Logging.ClearProviders();
        builder.Configuration["Study:EnableContrast"]="true";
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app=builder.Build();app.MapSyncEndpoints();app.MapWebStateEndpoints();app.MapRecordEndpoints();
        await app.StartAsync();
        var day=DateOnly.FromDateTime(DateTime.UtcNow);
        var end=day.ToDateTime(TimeOnly.MinValue,DateTimeKind.Utc);
        long Time(int i)=>new DateTimeOffset(end.AddDays(-(i%365)).AddMinutes(i%1200)).ToUnixTimeMilliseconds();
        var lower=day.AddDays(-30);
        string token;
        var seedWatch=Stopwatch.StartNew();
        int expectedExam=0,expectedRedo=0,expectedCalc=0,expectedContrast=0;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            var qaPassword=Environment.GetEnvironmentVariable("QBANK_STUDY_PERF_QA_PASSWORD");
            db.Accounts.Add(new Account{Id=Owner,Identifier=Owner,PasswordHash=string.IsNullOrEmpty(qaPassword)?"":Accounts.HashPassword(qaPassword)});
            var legacy="""{"words":[{"id":1,"text":"甲词","category":"word","tag":"对比辨析·性能","meaning":"甲义"},{"id":2,"text":"乙词","category":"word","tag":"对比辨析·性能","meaning":"乙义"}]}""";
            db.ReciteDocs.Add(new ReciteDocRow{AccountId=Owner,Subject="words",PayloadJson=legacy,Rev=1});
            await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,Owner,1000,253402300799999L-1000)).AccessToken;
            var key=await StudyContrastKeyStore.LoadAsync(db);
            var group=StudyContrastContent.ProjectLegacy(StudyContrastProof.SpaceId(key),Owner,1,JsonNode.Parse(legacy)!.AsObject()).Groups.Single();
            var signed=StudyContrastProof.AttachProofs(key,Owner,new("legacy",1,"ready",[new(group,[],false)],0)).Groups.Single();
            var member=signed.Group.Members[0];
            var plan=JsonSerializer.SerializeToElement(new{schemaVersion=1,zoneId="Etc/UTC",enabled=true,
                effectiveDay=day.AddDays(-364).ToString("yyyy-MM-dd"),
                weekdayTargets=new{exam=10,redo=2,calc=4,contrast=4},weekendTargets=new{exam=10,redo=2,calc=4,contrast=4}});
            var planResult=await DailyPlan.Save(db,Owner,0,Id(20000),"upsert",0,plan,"perf",Time(0));
            Assert.Equal("applied",planResult.Status);
            // Bulk seed persisted canonical rows, exact linked revisions + DB-generated changes;
            // no fabricated sync performance: the measured path is the real API read path.
            const int size=10000;
            for(int start=0;start<size;start+=250)
            {
                var batch=Enumerable.Range(start,250).Select(i=>new Change{AccountId=Owner,
                    Entity=i<5000?"calc_session":i<7500?"contrast_session":"record",
                    Gid=Id(i+1),Op="upsert",Rev=1,UpdatedAt=Time(i)}).ToArray();
                db.Changes.AddRange(batch);await db.SaveChangesAsync();
                for(int j=0;j<batch.Length;j++)
                {
                    var i=start+j;var change=batch[j];var stamp=Time(i);
                    var recent=i%365<=30;
                    if(i<5000)
                    {
                        var payload=JsonSerializer.SerializeToElement(new{schemaVersion=1,finishedAt=stamp,kind="multiply",mode="practice",ruleVersion="v1",
                            items=new[]{new{itemId=Id(30000+i),prompt="12×3",parameters=new{correctValue=36,decimals=0,percentInput=false,
                                tolerance=new{kind="exact"},targets=(object?)null},input="36",correct=true,durationMs=1200,targetMs=2000}}});
                        if(i==0)Assert.Null(StudySessionContract.Validate(payload));
                        db.CalcSessions.Add(new CalcSessionRow{AccountId=Owner,Gid=change.Gid,Rev=1,Seq=change.Seq,FinishedAt=stamp,
                            UpdatedAt=stamp,SourceDeviceId="perf",PayloadJson=payload.GetRawText()});
                        db.Revisions.Add(new Revision{AccountId=Owner,Entity=change.Entity,Gid=change.Gid,Rev=1,CreatedAt=stamp,
                            ActorDeviceId="perf",PayloadJson=payload.GetRawText()});
                        if(recent)expectedCalc++;
                    }
                    else if(i<7500)
                    {
                        var payload=JsonSerializer.SerializeToElement(new{schemaVersion=1,finishedAt=stamp,
                            source=group.Source,groupGid=group.GroupGid,contentRev=group.ContentRev,contentHash=group.ContentHash,items=new[]{
                            new{itemId=Id(30000+i),wordId=member.WordId,mode="self-assessment",correctId=(string?)null,selectedId=(string?)null,
                                durationMs=1000,snapshot=new{word=member.Word,reveal=member,value="known",proof=signed.MemberProofs![member.WordId]}}
                            }},JsonSerializerOptions.Web);
                        if(i==5000){Assert.Null(StudyContrastSessionContract.Validate(payload));Assert.True(StudyContrastProof.VerifySession(key,Owner,payload));}
                        db.ContrastSessions.Add(new ContrastSessionRow{AccountId=Owner,Gid=change.Gid,Rev=1,Seq=change.Seq,
                            FinishedAt=stamp,UpdatedAt=stamp,Source=group.Source,GroupGid=group.GroupGid,ContentRev=group.ContentRev,
                            ContentHash=group.ContentHash,PayloadJson=payload.GetRawText()});
                        db.Revisions.Add(new Revision{AccountId=Owner,Entity=change.Entity,Gid=change.Gid,Rev=1,CreatedAt=stamp,
                            ActorDeviceId="perf",PayloadJson=payload.GetRawText()});
                        if(recent)expectedContrast++;
                    }
                    else
                    {
                        bool redo=i%5==0;
                        db.Records.Add(new RecordRow{AccountId=Owner,Gid=change.Gid,Name="Synthetic exam",PaperGid="perf-paper",
                            Status="done",Preset=redo?"wrong_redo":"",StartedAt=stamp-10000,SubmittedAt=stamp,
                            DurationSec=10,Rev=1,UpdatedAt=stamp,ClientSessionId=change.Gid,SubmissionId=change.Gid});
                        db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=change.Gid,QuestionGid="perf-question",Position=0,UserAnswer="A",Correct=1,Rev=1,
                            UpdatedAt=stamp,Full=1,Earned=1});
                        if(recent){if(redo)expectedRedo++;else expectedExam++;}
                    }
                }
                await db.SaveChangesAsync();db.ChangeTracker.Clear();
            }
            Assert.Equal(5000,await db.CalcSessions.CountAsync());
            Assert.Equal(2500,await db.ContrastSessions.CountAsync());
            Assert.Equal(2500,await db.Records.CountAsync());
        }
        seedWatch.Stop();GC.Collect();GC.WaitForPendingFinalizers();GC.Collect();
        using var process=Process.GetCurrentProcess();process.Refresh();
        var startWorking=Mb(process.WorkingSet64);var startManaged=Mb(GC.GetTotalMemory(false));var peakWorking=startWorking;var peakManaged=startManaged;
        using var client=app.GetTestClient();client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        output.WriteLine($"provider={provider}, seed={seedWatch.ElapsedMilliseconds}ms, 10000 sessions / 365 days; baseline WS={startWorking} MiB, managed={startManaged} MiB");
        void Sample(){process.Refresh();peakWorking=Math.Max(peakWorking,Mb(process.WorkingSet64));peakManaged=Math.Max(peakManaged,Mb(GC.GetTotalMemory(false)));}
        async Task<(JsonElement Json,double Ms,int Bytes)> Fetch(string path)
        {
            var timer=Stopwatch.StartNew();using var response=await client.GetAsync(path);
            var bytes=await response.Content.ReadAsByteArrayAsync();
            Assert.True(response.IsSuccessStatusCode,$"HTTP {(int)response.StatusCode}: {path}");
            using var doc=JsonDocument.Parse(bytes);var root=doc.RootElement.Clone();timer.Stop();Sample();
            return(root,timer.Elapsed.TotalMilliseconds,bytes.Length);
        }
        async Task Measure(string label,string path,Action<JsonElement> verify)
        {
            var cold=await Fetch(path);verify(cold.Json);
            var hot=new List<double>();
            for(int i=0;i<5;i++){var next=await Fetch(path);verify(next.Json);hot.Add(next.Ms);}
            hot.Sort();
            output.WriteLine($"{label}: first={cold.Ms:F1}ms, hot median={hot[2]:F1}ms, p95(n=5,max)={hot[4]:F1}ms, bytes={cold.Bytes}");
        }
        await Measure("days31",$"/v1/study/days?from={lower:yyyy-MM-dd}&to={day:yyyy-MM-dd}",json=>{
            var days=json.GetProperty("days").EnumerateArray().ToArray();Assert.Equal(31,days.Length);
            Assert.Equal(expectedExam,days.Sum(d=>d.GetProperty("counts").GetProperty("exam").GetInt32()));
            Assert.Equal(expectedRedo,days.Sum(d=>d.GetProperty("counts").GetProperty("redo").GetInt32()));
            Assert.Equal(expectedCalc,days.Sum(d=>d.GetProperty("counts").GetProperty("calc").GetInt32()));
            Assert.Equal(expectedContrast,days.Sum(d=>d.GetProperty("counts").GetProperty("contrast").GetInt32()));
        });
        await Measure("today",$"/v1/study/days?from={day:yyyy-MM-dd}&to={day:yyyy-MM-dd}",j=>Assert.Single(j.GetProperty("days").EnumerateArray()));
        await Measure("sync-status","/v1/sync/status",j=>Assert.True(j.GetProperty("studyFeatures").GetProperty("entityHeads").TryGetProperty("calc_session",out _)));
        await Measure("M1-compatible-record-list","/v1/records?limit=100&offset=0",j=>{Assert.Equal(2500,j.GetProperty("total").GetInt32());Assert.Equal(100,j.GetProperty("records").GetArrayLength());});
        await Measure("record-filtered-done","/v1/records?status=done&limit=100&offset=100",j=>Assert.Equal(2500,j.GetProperty("total").GetInt32()));
        await Measure("M1-compatible-calc-all","/v1/study/calculations",j=>Assert.Equal(5000,j.GetArrayLength()));
        await Measure("contrast-first-page","/v1/study/contrast-sessions?limit=200",j=>Assert.Equal(200,j.GetProperty("items").GetArrayLength()));
        foreach(var (entity,count) in new[]{("calc_session",5000),("contrast_session",2500)})
        {
            var path="/v1/sync/changes?scope=study-v1&expand=true&limit=200&entity="+entity+"&cursor=";
            await Measure(entity+"-first-expanded-page",path+"0",j=>Assert.Equal(200,j.GetProperty("changes").GetArrayLength()));
            string cursor="0";int seen=0,pages=0;long bytes=0;var scan=Stopwatch.StartNew();
            while(true)
            {
                var frame=await Fetch(path+cursor);
                var rows=frame.Json.GetProperty("changes").EnumerateArray().ToArray();
                Assert.All(rows,r=>{Assert.Equal(entity,Text(r,"entity"));Assert.Equal(JsonValueKind.Object,r.GetProperty("payload").ValueKind);});
                seen+=rows.Length;pages++;bytes+=frame.Bytes;
                var next=Text(frame.Json,"nextCursor");if(rows.Length>0)Assert.True(long.Parse(next)>long.Parse(cursor));
                cursor=next;
                if(!frame.Json.GetProperty("hasMore").GetBoolean())break;
            }
            scan.Stop();Assert.Equal(count,seen);
            output.WriteLine($"{entity}-incremental-full: {pages} pages, {seen} rows, {scan.Elapsed.TotalMilliseconds:F1}ms, bytes={bytes}");
        }
        process.Refresh();
        output.WriteLine($"31-day expected counts exam={expectedExam} redo={expectedRedo} calc={expectedCalc} contrast={expectedContrast}; WS peak sampled={peakWorking} MiB, managed peak sampled={peakManaged} MiB, process lifetime peak={Mb(process.PeakWorkingSet64)} MiB");
    }
}