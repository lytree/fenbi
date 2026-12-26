using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Configuration;
using QBank.Server.Grading;
using QBank.Server.Endpoints.Support;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>真实最小 HTTP 管道：鉴权、跨账号、409、统一错误体与 DTO 字段。</summary>
public sealed class GradingHttpTests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("DataSource=:memory:");
    private IHost _host = null!;
    private HttpClient _client = null!;
    private string _token = "";
    private int _upstreamCalls;

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var builder = new HostBuilder().ConfigureAppConfiguration((_,cfg)=>cfg.AddInMemoryCollection(new Dictionary<string,string?>{["AI:BaseUrl"]="https://mock.invalid/v1",["AI:ApiKey"]="test-only",["AI:Model"]="mock"}))
            .ConfigureWebHost(web =>
            {
                web.UseTestServer();
                web.ConfigureServices(services =>
                {
                    services.AddDbContext<QBankDbContext>(o => o.UseSqlite(_connection));
                    services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-http-tests-media")));
                    services.AddRouting();
                    services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new SyntheticGrader(()=>Interlocked.Increment(ref _upstreamCalls)));
                });
                web.Configure(app =>
                {
                    app.UseMiddleware<TestExceptionMiddleware>();
                    app.UseRouting();
                    app.UseEndpoints(endpoints => {endpoints.MapEditorEndpoints();endpoints.MapAiEndpoints();});
                });
            });
        _host = await builder.StartAsync();
        _client = _host.GetTestClient();
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        DatabaseSetup.Initialize(db);
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "one" });
        db.Accounts.Add(new Account { Id = "a2", Identifier = "two" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组" });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "s1", Name = "卷" });
        db.Questions.Add(new Question
        {
            Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "题", Answer = "A", Score = 5,
            OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", Rev = 3,
        });
        db.Records.Add(new RecordRow { Gid = "r1", AccountId = "a1", PaperGid = "p1", Status = "done", Rev = 1 });
        db.RecordAnswers.Add(new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q1", Position = 0, UserAnswer = "A", Rev = 2,
            PendingReview = 1, ReviewStatus = "pending", Full = 5,
        });
        await db.SaveChangesAsync();
        _token = (await Accounts.IssueTokenAsync(db, "a1", Api.Now())).AccessToken;
        var other = (await Accounts.IssueTokenAsync(db, "a2", Api.Now())).AccessToken;
        OtherToken = other;
    }

    private string OtherToken { get; set; } = "";

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _host.StopAsync();
        _host.Dispose();
        await _connection.DisposeAsync();
    }

    private HttpRequestMessage Request(HttpMethod method, string path, string? token = null, object? body = null)
    {
        var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue(
            "Bearer", token ?? _token);
        if (body is not null) request.Content = JsonContent.Create(body);
        return request;
    }

    private sealed class SyntheticGrader(Action called):HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            called();
            Assert.Equal("mock.invalid",request.RequestUri!.Host);
            var input=await request.Content!.ReadAsStringAsync(ct);
            using var payload=JsonDocument.Parse(input); Assert.Contains("整题",payload.RootElement.GetProperty("messages")[0].GetProperty("content").GetString());
            var content="""{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"按整体内容给分","overallEvaluation":"综合评价","scoringBasis":["原文"],"deductionReasons":[],"improvementSuggestions":["补充细节"]}""";
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new{choices=new[]{new{message=new{content}}}})};
        }
    }

    [Fact]
    public async Task Holistic_preview_binds_scope_version_target_mode_and_requires_once_only_consent()
    {
        using(var scope=_host.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var q=await db.Questions.SingleAsync();q.Type="subjective";q.Answer="";q.Score=20;q.Stem="简答题";q.Subject="申论";
            db.RecordAnswers.Single().Full=20;db.RecordAnswers.Single().UserAnswer="我的完整作答";
            await db.SaveChangesAsync();
            db.RecordQuestionSnapshots.RemoveRange(db.RecordQuestionSnapshots.Where(x=>x.RecordGid=="r1")); await db.SaveChangesAsync();
            await QBank.Server.Domain.RecordEvidence.FreezeQuestionAsync(db,"r1",q,0,Api.Now());
            await db.SaveChangesAsync();
        }
        const string route="/v1/grading/records/r1/questions/q1/suggest";
        var request=new{baseRev=2,reportMode="standard",includeMaterial=true};
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:request))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await _client.SendAsync(Request(HttpMethod.Post,route+"/preview",OtherToken,request))).StatusCode);
        var preview=await _client.SendAsync(Request(HttpMethod.Post,route+"/preview",body:request));
        Assert.Equal(HttpStatusCode.OK,preview.StatusCode);
        using var d=JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
        var token=d.RootElement.GetProperty("previewToken").GetString();
        Assert.Equal("https://mock.invalid/v1",d.RootElement.GetProperty("targetService").GetString());
        Assert.Equal("mock",d.RootElement.GetProperty("model").GetString());
        Assert.Equal(0,_upstreamCalls);
        var changed=new{baseRev=2,reportMode="simple",includeMaterial=true,previewToken=token};
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:changed))).StatusCode);
        Assert.Equal(0,_upstreamCalls);
        var ok=await _client.SendAsync(Request(HttpMethod.Post,route,body:new{baseRev=2,reportMode="standard",includeMaterial=true,previewToken=token}));
        Assert.Equal(HttpStatusCode.OK,ok.StatusCode);
        using var report=JsonDocument.Parse(await ok.Content.ReadAsStringAsync());
        var answer=report.RootElement.GetProperty("answer");
        Assert.Equal(0,answer.GetProperty("earned").GetDouble());
        Assert.Equal(16,answer.GetProperty("aiSuggestionJson").GetProperty("suggestedScore").GetDouble());
        Assert.Equal(1,_upstreamCalls);
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:new{baseRev=2,reportMode="standard",includeMaterial=true,previewToken=token}))).StatusCode);
        Assert.Equal(1,_upstreamCalls);
        var confirmed=await _client.SendAsync(Request(HttpMethod.Post,"/v1/grading/records/r1/questions/q1/confirm",
            body:new{baseRev=answer.GetProperty("rev").GetInt32(),score=18,comment="人工复核"}));
        Assert.Equal(HttpStatusCode.OK,confirmed.StatusCode);
        using var result=JsonDocument.Parse(await confirmed.Content.ReadAsStringAsync());
        Assert.Equal(18,result.RootElement.GetProperty("answer").GetProperty("earned").GetDouble());
    }

    [Fact]
    public async Task Offline_snapshot_proxy_requires_exact_versioned_preview_and_never_replays_token()
    {
        const string route="/v1/ai/grade";
        var input=new{requestVersion=3,reportMode="standard",question=new{type="subjective",stem="简答"},
            userAnswer="本机原文",fullScore=20};
        var body=new{recordGid="local-record",questionGid="local-question",baseRev=1,text="本机原文",request=input};
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:body))).StatusCode);
        using var preview=await _client.SendAsync(Request(HttpMethod.Post,route+"/preview",body:body));
        Assert.True(preview.IsSuccessStatusCode,await preview.Content.ReadAsStringAsync());
        using var d=JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
        var token=d.RootElement.GetProperty("previewToken").GetString();
        Assert.Equal(0,_upstreamCalls);
        var changed=new{recordGid="local-record",questionGid="local-question",baseRev=2,text="本机原文",request=input,previewToken=token};
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:changed))).StatusCode);
        var exact=new{recordGid="local-record",questionGid="local-question",baseRev=1,text="本机原文",request=input,previewToken=token};
        using var result=await _client.SendAsync(Request(HttpMethod.Post,route,body:exact));
        Assert.True(result.IsSuccessStatusCode,await result.Content.ReadAsStringAsync());
        using var envelope=JsonDocument.Parse(await result.Content.ReadAsStringAsync());
        using var advice=JsonDocument.Parse(envelope.RootElement.GetProperty("content").GetString()!);
        Assert.Equal(16,advice.RootElement.GetProperty("suggestedScore").GetDouble());
        Assert.Equal("standard",advice.RootElement.GetProperty("reportMode").GetString());
        Assert.Equal(1,_upstreamCalls);
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,route,body:exact))).StatusCode);
        Assert.Equal(1,_upstreamCalls);
        using var scope=_host.Services.CreateScope();var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.False(await db.Records.AnyAsync(r=>r.Gid=="local-record"));
    }

    [Fact]
    public async Task Holistic_batch_preview_is_read_only_and_replays_one_persistent_job()
    {
        using(var scope=_host.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var q=await db.Questions.SingleAsync();q.Type="subjective";q.Answer="";q.Score=20;q.Stem="简答题";
            db.RecordAnswers.Single().Full=20;db.RecordAnswers.Single().UserAnswer="完整作答";
            await db.SaveChangesAsync();
            db.RecordQuestionSnapshots.RemoveRange(db.RecordQuestionSnapshots.Where(x=>x.RecordGid=="r1")); await db.SaveChangesAsync();
            await QBank.Server.Domain.RecordEvidence.FreezeQuestionAsync(db,"r1",q,0,Api.Now());
            db.WebStates.Add(new WebState{AccountId="a1",Key="learn:grading-mode:global",Value="\"simple\"",Rev=1});
            db.WebStates.Add(new WebState{AccountId="a1",Key="learn:grading-mode:library:l1",Value="\"deep\"",Rev=1});
            await db.SaveChangesAsync();
        }
        var items=new[]{new{recordGid="r1",questionGid="q1",baseRev=2}};
        var preview=await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs/preview",body:new{items}));
        Assert.Equal(HttpStatusCode.OK,preview.StatusCode);
        using var d=JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
        var token=d.RootElement.GetProperty("previewToken").GetString();
        Assert.Equal("deep",d.RootElement.GetProperty("items")[0].GetProperty("reportMode").GetString());
        Assert.Equal(0,_upstreamCalls);
        var body=new{items,previewToken=token};
        var one=await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs",body:body));
        var two=await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs",body:body));
        Assert.Equal(HttpStatusCode.Accepted,one.StatusCode);Assert.Equal(HttpStatusCode.Accepted,two.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs",body:new{items,reportMode="simple",previewToken=token}))).StatusCode);
        using var a=JsonDocument.Parse(await one.Content.ReadAsStringAsync());using var b=JsonDocument.Parse(await two.Content.ReadAsStringAsync());
        Assert.Equal(a.RootElement.GetProperty("jobId").GetString(),b.RootElement.GetProperty("jobId").GetString());
        using var verify=_host.Services.CreateScope();var context=verify.ServiceProvider.GetRequiredService<QBankDbContext>();
        var job=await context.AiGradingJobItems.SingleAsync();Assert.Equal("deep",job.ReportMode);
        Assert.NotEmpty(job.AuthorizedFingerprint);Assert.Equal("queued",job.State);
        Assert.Equal(0,_upstreamCalls);
    }

    [Fact]
    public async Task Queue_requires_auth_and_never_crosses_accounts()
    {
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await _client.GetAsync("/v1/grading/queue")).StatusCode);
        var own = await _client.SendAsync(Request(HttpMethod.Get, "/v1/grading/queue"));
        Assert.Equal(HttpStatusCode.OK, own.StatusCode);
        using var doc = JsonDocument.Parse(await own.Content.ReadAsStringAsync());
        Assert.Equal(1, doc.RootElement.GetProperty("total").GetInt32());
        var queueItem = doc.RootElement.GetProperty("items")[0];
        Assert.Equal("current", queueItem.GetProperty("evidenceSource").GetString());
        Assert.Equal(JsonValueKind.Null, queueItem.GetProperty("snapshot").ValueKind);
        Assert.Equal("题", queueItem.GetProperty("currentQuestion").GetProperty("stem").GetString());
        Assert.Equal("A", queueItem.GetProperty("currentQuestion").GetProperty("answer").GetString());
        var other = await _client.SendAsync(Request(HttpMethod.Get, "/v1/grading/queue", OtherToken));
        using var otherDoc = JsonDocument.Parse(await other.Content.ReadAsStringAsync());
        Assert.Equal(0, otherDoc.RootElement.GetProperty("total").GetInt32());
        var foreignDetail = await _client.SendAsync(Request(HttpMethod.Get, "/v1/grading/records/r1", OtherToken));
        Assert.Equal(HttpStatusCode.NotFound, foreignDetail.StatusCode);
    }

    [Fact]
    public async Task Confirm_returns_409_latest_and_success_updates_revision()
    {
        var conflict = await _client.SendAsync(Request(HttpMethod.Post,
            "/v1/grading/records/r1/questions/q1/confirm",
            body: new { score = 5, comment = "对", baseRev = 1 }));
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        using var conflictDoc = JsonDocument.Parse(await conflict.Content.ReadAsStringAsync());
        Assert.Equal("REVISION_CONFLICT", conflictDoc.RootElement.GetProperty("error").GetProperty("code").GetString());
        Assert.Equal(2, conflictDoc.RootElement.GetProperty("error").GetProperty("latest").GetProperty("rev").GetInt32());

        var ok = await _client.SendAsync(Request(HttpMethod.Post,
            "/v1/grading/records/r1/questions/q1/confirm",
            body: new { score = 5, comment = "正确", baseRev = 2 }));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        using var saved = JsonDocument.Parse(await ok.Content.ReadAsStringAsync());
        var answer = saved.RootElement.GetProperty("answer");
        Assert.Equal("human", answer.GetProperty("gradingSource").GetString());
        Assert.Equal("正确", answer.GetProperty("comment").GetString());
        Assert.Equal(3, answer.GetProperty("rev").GetInt32());

        var invalid = await _client.SendAsync(Request(HttpMethod.Post,
            "/v1/grading/records/r1/questions/q1/confirm",
            body: new { score = 99, comment = "", baseRev = 3 }));
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }

    [Fact]
    public async Task Persistent_job_visibility_cancel_and_retry_are_account_scoped()
    {
        using(var scope=_host.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.AiGradingJobItems.Add(new AiGradingJobItem{Id="jitem",JobId="job1",AccountId="a1",RecordGid="r1",QuestionGid="q1",BaseRev=2,State="queued",CreatedAt=1});
            await db.SaveChangesAsync();
        }
        Assert.Equal(HttpStatusCode.NotFound,(await _client.SendAsync(Request(HttpMethod.Get,"/v2/grading/jobs/job1",OtherToken))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs/job1/cancel",OtherToken))).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await _client.SendAsync(Request(HttpMethod.Get,"/v2/grading/jobs/job1"))).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await _client.SendAsync(Request(HttpMethod.Post,"/v2/grading/jobs/job1/cancel"))).StatusCode);
        using var doc=JsonDocument.Parse(await (await _client.SendAsync(Request(HttpMethod.Get,"/v2/grading/jobs/job1"))).Content.ReadAsStringAsync());
        Assert.Equal("cancelled",doc.RootElement.GetProperty("items")[0].GetProperty("state").GetString());
    }

    [Fact]
    public void Management_routes_are_not_exposed_as_client_aliases()
    {
        Assert.True(RouteRoles.IsEditorOnly("/v1/grading/queue"));
        Assert.True(RouteRoles.IsEditorOnly("/v1/attempts/confirm"));
        Assert.True(RouteRoles.IsEditorOnly("/v1/imports/i1/commit"));
        Assert.True(RouteRoles.IsEditorOnly("/v1/papers/p1/completeness"));
        Assert.False(RouteRoles.IsEditorOnly("/v1/records/r1"));
        Assert.False(RouteRoles.IsEditorOnly("/v1/sync/push"));
    }

    [Fact]
    public async Task Attempt_upload_is_idempotent_and_zip_rejects_traversal()
    {
        var package = JsonSerializer.Serialize(new
        {
            schemaVersion = 1,
            submissionId = "sub-http-1",
            record = new { recordGid = "r-http-import", paperGid = "p1", status = "done" },
            answers = new[] { new { questionGid = "q1", position = 0, userAnswer = "A" } },
        });
        using var content = new MultipartFormDataContent();
        content.Add(new StringContent(package, Encoding.UTF8, "application/json"), "file", "attempt.json");
        var firstRequest = Request(HttpMethod.Post, "/v1/attempts/confirm");
        firstRequest.Content = content;
        var first = await _client.SendAsync(firstRequest);
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var firstDoc = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        var gid = firstDoc.RootElement.GetProperty("recordGid").GetString();
        Assert.False(firstDoc.RootElement.GetProperty("duplicate").GetBoolean());

        using var content2 = new MultipartFormDataContent();
        content2.Add(new StringContent(package, Encoding.UTF8, "application/json"), "file", "attempt.json");
        var secondRequest = Request(HttpMethod.Post, "/v1/attempts/confirm");
        secondRequest.Content = content2;
        var second = await _client.SendAsync(secondRequest);
        using var secondDoc = JsonDocument.Parse(await second.Content.ReadAsStringAsync());
        Assert.True(secondDoc.RootElement.GetProperty("duplicate").GetBoolean());
        Assert.Equal(gid, secondDoc.RootElement.GetProperty("recordGid").GetString());
        using (var scope = _host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(1, await db.Records.CountAsync(r => r.SubmissionId == "sub-http-1"));
            var answer = await db.RecordAnswers.SingleAsync(a => a.RecordGid == gid);
            Assert.Equal("server_auto", answer.GradingSource);
            Assert.Equal(5, answer.Earned, 3);
        }

        using var zipStream = new MemoryStream();
        using (var zip = new ZipArchive(zipStream, ZipArchiveMode.Create, leaveOpen: true))
        {
            var entry = zip.CreateEntry("../escape.txt");
            await using var writer = new StreamWriter(entry.Open());
            await writer.WriteAsync("bad");
        }
        zipStream.Position = 0;
        using var malicious = new MultipartFormDataContent();
        malicious.Add(new StreamContent(zipStream), "file", "bad.zip");
        var badRequest = Request(HttpMethod.Post, "/v1/attempts/preview");
        badRequest.Content = malicious;
        var bad = await _client.SendAsync(badRequest);
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
        var text = await bad.Content.ReadAsStringAsync();
        Assert.DoesNotContain("escape.txt", text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("G:\\", text, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Completeness_reports_missing_analysis_and_rejects_invalid_answer_with_field_issue()
    {
        var response = await _client.SendAsync(Request(HttpMethod.Get, "/v1/papers/p1/completeness"));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var item = doc.RootElement.GetProperty("items")[0];
        Assert.True(item.GetProperty("answerReady").GetBoolean());
        Assert.True(item.GetProperty("analysisMissing").GetBoolean());

        var invalid = await _client.SendAsync(Request(HttpMethod.Put, "/v1/questions/q1", body: new
        {
            baseRev = 3,
            payload = new
            {
                type = "single", stem = "题", answer = "Z", score = 5,
                options = new[] { new { key = "A", text = "甲" }, new { key = "B", text = "乙" } },
            },
        }));
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var error = JsonDocument.Parse(await invalid.Content.ReadAsStringAsync());
        var issues = error.RootElement.GetProperty("error").GetProperty("details").GetProperty("issues");
        Assert.Contains(issues.EnumerateArray(), i => i.GetProperty("code").GetString() == "INVALID_ANSWER");
    }

    private sealed class TestExceptionMiddleware(RequestDelegate next)
    {
        public async Task InvokeAsync(HttpContext context)
        {
            try { await next(context); }
            catch (Exception ex)
            {
                throw new InvalidOperationException($"TEST HTTP FAILURE: {ex}", ex);
            }
        }
    }
}
