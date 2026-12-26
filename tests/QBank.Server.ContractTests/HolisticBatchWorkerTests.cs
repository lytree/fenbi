using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Hosting;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class HolisticBatchWorkerTests
{
    [Fact]
    public async Task Hosted_worker_preserves_success_and_retries_only_failed_items_with_new_authorization()
    {
        var folder=Directory.CreateTempSubdirectory("qbank-holistic-worker-");
        try
        {
            var calls=new ConcurrentDictionary<string,int>();
            var builder=WebApplication.CreateBuilder();
            builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
            builder.Configuration["AI:BaseUrl"]="https://mock.invalid/v1";builder.Configuration["AI:ApiKey"]="test-only";
            builder.Configuration["AI:Model"]="mock";
            builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite($"Data Source={Path.Combine(folder.FullName,"test.db")};Pooling=False"));
            builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new FakeGrader(calls));
            builder.Services.AddHostedService<AiGradingWorker>();
            await using var app=builder.Build();
            app.MapGradingEndpoints();
            string token;
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();DatabaseSetup.Initialize(db);db.EnsureExtraSchema();
                db.Accounts.Add(new Account{Id="a",Identifier="synthetic"});
                db.Records.Add(new RecordRow{Gid="r",AccountId="a",PaperGid="p",Status="done",Rev=1});
                for(int i=1;i<=2;i++)
                {
                    var q=new Question{Gid=$"q{i}",PaperGid="p",Type="subjective",Stem="Synthetic",Score=20};
                    db.Questions.Add(q);
                    db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="r",QuestionGid=q.Gid,Position=i-1,Full=20,UserAnswer=$"answer{i}",Rev=1,PendingReview=1,ReviewStatus="pending_review"});
                    await RecordEvidence.FreezeQuestionAsync(db,"r",q,i-1,Api.Now());
                }
                await db.SaveChangesAsync();token=(await Accounts.IssueTokenAsync(db,"a",Api.Now())).AccessToken;
            }
            await app.StartAsync();using var client=app.GetTestClient();client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
            async Task<string> Queue(params string[] gids)
            {
                var items=gids.Select(q=>new{recordGid="r",questionGid=q,baseRev=1,reportMode="simple"}).ToArray();
                using var preview=await client.PostAsJsonAsync("/v2/grading/jobs/preview",new{items});
                Assert.True(preview.IsSuccessStatusCode,await preview.Content.ReadAsStringAsync());
                using var p=JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
                using var post=await client.PostAsJsonAsync("/v2/grading/jobs",new{items,previewToken=p.RootElement.GetProperty("previewToken").GetString()});
                Assert.Equal(HttpStatusCode.Accepted,post.StatusCode);
                using var d=JsonDocument.Parse(await post.Content.ReadAsStringAsync());return d.RootElement.GetProperty("jobId").GetString()!;
            }
            async Task<Dictionary<string,string>> Wait(string job)
            {
                for(int i=0;i<200;i++)
                {
                    using var r=await client.GetAsync($"/v2/grading/jobs/{job}");r.EnsureSuccessStatusCode();
                    using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
                    var states=doc.RootElement.GetProperty("items").EnumerateArray().ToDictionary(x=>x.GetProperty("questionGid").GetString()!,x=>x.GetProperty("state").GetString()!);
                    if(states.Values.All(s=>s is "success" or "failed" or "interrupted"))return states;
                    await Task.Delay(100);
                }
                throw new TimeoutException("Synthetic grading job did not resolve");
            }
            var one=await Queue("q1","q2");var first=await Wait(one);
            Assert.Equal("success",first["q1"]);Assert.Equal("failed",first["q2"]);
            Assert.Equal(1,calls["answer1"]);Assert.Equal(1,calls["answer2"]);
            var confirm=await client.PostAsJsonAsync("/v1/grading/records/r/questions/q1/confirm",new{baseRev=2,score=18,comment="人工复核"});
            Assert.True(confirm.IsSuccessStatusCode,await confirm.Content.ReadAsStringAsync());
            // Old blind retry explicitly denied; only Q2 receives a new authorized request.
            Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync($"/v2/grading/jobs/{one}/retry",new{})).StatusCode);
            var two=await Queue("q2");Assert.Equal("success",(await Wait(two))["q2"]);
            Assert.Equal(1,calls["answer1"]);Assert.Equal(2,calls["answer2"]);
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var a=await db.RecordAnswers.SingleAsync(x=>x.QuestionGid=="q1");
                var b=await db.RecordAnswers.SingleAsync(x=>x.QuestionGid=="q2");
                Assert.Equal(18,a.Earned);Assert.Equal("confirmed",a.ReviewStatus);Assert.Equal(0,b.Earned);Assert.Equal(1,b.PendingReview);
            }
            await app.StopAsync();
        }
        finally{folder.Delete(true);}
    }
    private sealed class FakeGrader(ConcurrentDictionary<string,int> calls):HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            using var payload=JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            using var user=JsonDocument.Parse(payload.RootElement.GetProperty("messages")[1].GetProperty("content").GetString()!);
            var answer=user.RootElement.GetProperty("studentAnswer").GetString()!;
            Assert.Equal("mock.invalid",request.RequestUri!.Host);
            var n=calls.AddOrUpdate(answer,1,(_,x)=>x+1);
            if(answer=="answer2"&&n==1)return new(HttpStatusCode.ServiceUnavailable);
            const string content="""{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"合成整体理由"}""";
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new{choices=new[]{new{message=new{content}}}})};
        }
    }
}
