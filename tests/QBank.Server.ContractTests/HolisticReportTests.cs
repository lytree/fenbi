using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Grading;
using Xunit;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using Npgsql;

namespace QBank.Server.ContractTests;

public sealed class HolisticReportTests
{
    [Theory]
    [InlineData("simple")]
    [InlineData("standard")]
    [InlineData("deep")]
    public void Modes_do_not_recalculate_score_and_invalid_report_fails_closed(string mode)
    {
        var input=new AiGradingRequest("subjective","分析题","","","","原文证据",20,ReportMode:mode);
        var json=JsonSerializer.Serialize(new{schemaVersion=3,kind="holistic",suggestedScore=16,reason="完整理由",
            overallEvaluation="综合评价",scoringBasis=new[]{"原文"},deductionReasons=new[]{"缺项"},
            improvementSuggestions=new[]{"补充"},sampleAnswer="AI示范",evidenceReferences=new[]{"原文证据"}});
        Assert.Equal(16,AiHolisticReport.Parse(json,input,"mock")!.Score);
        Assert.Null(AiHolisticReport.Parse(json.Replace("16","21"),input,"mock"));
        Assert.Null(AiHolisticReport.Parse(json.Replace("\"suggestedScore\":16","\"suggestedScore\":16,\"finalScore\":20"),input,"mock"));
        Assert.Null(AiHolisticReport.Parse("""{"unreadable":true}""",input,"mock"));
        if(mode=="deep")Assert.Null(AiHolisticReport.Parse(json.Replace(JsonSerializer.Serialize("原文证据"),JsonSerializer.Serialize("虚构证据")),input,"mock"));
    }

    [Fact]
    public async Task Image_only_requires_vision_explicitly_and_transmits_ordered_pages_without_text_fallback()
    {
        var first=new byte[]{1,2,3};var second=new byte[]{4,5,6};
        var m1=new PrivateAnswerPageMetadata("p1",1,PrivateAnswerPages.Fingerprint(first),"image/png",first.Length,1);
        var m2=new PrivateAnswerPageMetadata("p2",2,PrivateAnswerPages.Fingerprint(second),"image/jpeg",second.Length,2);
        var manifest=new PrivateAnswerManifest(1,2,[],10,2,"answer","question",[m1,m2]);
        var input=new AiGradingRequest("subjective","简答","","","","",20,ReportMode:"deep",ImageManifest:manifest,ImageContent:[new(m1,first),new(m2,second)]);
        var calls=0;
        using var http=new HttpClient(new MockHandler(body=>{
            calls++;
            using var d=JsonDocument.Parse(body);var parts=d.RootElement.GetProperty("messages")[1].GetProperty("content");
            Assert.Equal("image_url",parts[2].GetProperty("type").GetString());
            Assert.Equal("data:image/png;base64,AQID",parts[2].GetProperty("image_url").GetProperty("url").GetString());
            Assert.Equal("data:image/jpeg;base64,BAUG",parts[4].GetProperty("image_url").GetProperty("url").GetString());
            return """{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"按完整原稿整体判分","overallEvaluation":"合成原稿评价","scoringBasis":["第一、二页"],"deductionReasons":[],"improvementSuggestions":["补充"],"sampleAnswer":"AI示范","evidenceReferences":["page:2"]}""";
        }));
        var noVision=new OpenAiCompatibleGrader(http,"https://mock.invalid/v1","mock","test-only");
        Assert.Null(await noVision.SuggestAsync(input,default));Assert.Equal(0,calls);
        var vision=new OpenAiCompatibleGrader(http,"https://mock.invalid/v1","mock","test-only",true);
        Assert.Null(await vision.SuggestAsync(input with{ImageContent=[new(m1,first)]},default));Assert.Equal(0,calls);
        Assert.Equal(16,(await vision.SuggestAsync(input,default))!.Score);Assert.Equal(1,calls);
        // Authorization fingerprint covers ordered manifest, not raw binary bytes.
        Assert.Equal(AiGradingAuthorization.Fingerprint(input),AiGradingAuthorization.Fingerprint(input with{ImageContent=null}));
        Assert.NotEqual(AiGradingAuthorization.Fingerprint(input),AiGradingAuthorization.Fingerprint(input with{ImageManifest=manifest with{Pages=[m2,m1]}}));
    }
    [Fact]
    public async Task Oversize_model_envelope_is_rejected_before_parsing()
    {
        using var body=new ByteArrayContent(new byte[AiHolisticReport.MaxEnvelopeBytes+1]);
        Assert.Null(await AiHolisticReport.ReadEnvelopeAsync(body,default));
    }

    [StudyPostgresFact]
    public async Task Postgres_existing_schema_upgrade_one_time_grant_and_concurrent_consumption()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="holistic_qa_"+Guid.NewGuid().ToString("N")};
        Assert.True(connection.Host is "127.0.0.1" or "localhost");
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand("CREATE SCHEMA "+schema,pg))await create.ExecuteNonQueryAsync();
        try
        {
            var opt=new DbContextOptionsBuilder<QBankDbContext>().UseNpgsql(connection.ConnectionString).Options;
            string token;
            await using(var db=new QBankDbContext(opt))
            {
                await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
                DatabaseSetup.Initialize(db);
                db.Accounts.AddRange(new Account{Id="a",Identifier="qa-a"},new Account{Id="b",Identifier="qa-b"});
                await db.SaveChangesAsync();
                // Only the newly created random QA schema, simulate the previous job table.
                db.Database.ExecuteSqlRaw("ALTER TABLE ai_grading_job_items DROP COLUMN report_mode, DROP COLUMN authorized_fingerprint, DROP COLUMN gateway_fingerprint, DROP COLUMN specialized_essay, DROP COLUMN essay_material_gids_json");
                db.Database.ExecuteSqlRaw("DROP TABLE ai_grading_grants");
                DatabaseSetup.Initialize(db);
                DatabaseSetup.Initialize(db);
                token=(await AiGradingAuthorization.IssueAsync(db,"a","record-grading","exact",100))!;
                Assert.NotNull(token);
                Assert.False(await AiGradingAuthorization.ConsumeAsync(db,"b","record-grading","exact",token,101));
                Assert.False(await AiGradingAuthorization.ConsumeAsync(db,"a","record-batch","exact",token,101));
                Assert.False(await AiGradingAuthorization.ConsumeAsync(db,"a","record-grading","changed",token,101));
            }
            var attempts=Enumerable.Range(0,8).Select(async i=>{
                await using var ctx=new QBankDbContext(opt);
                return await AiGradingAuthorization.ConsumeAsync(ctx,"a","record-grading","exact",token,102+i);
            });
            Assert.Single(await Task.WhenAll(attempts),x=>x);
            await using var verify=new QBankDbContext(opt);
            Assert.True((await verify.AiGradingGrants.SingleAsync()).ConsumedAt>0);
            var stale=(await AiGradingAuthorization.IssueAsync(verify,"a","record-grading","exact",200))!;
            await StudyRestoreGeneration.RotateAfterVerifiedRestoreAsync(verify);
            Assert.False(await AiGradingAuthorization.ConsumeAsync(verify,"a","record-grading","exact",stale,201));
        }
        finally{await using var drop=new NpgsqlCommand("DROP SCHEMA "+schema+" CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }

    private sealed class MockHandler(Func<string,string> reply):HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken ct)
        {
            var content=reply(await req.Content!.ReadAsStringAsync(ct));
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new{choices=new[]{new{message=new{content}}}})};
        }
    }
}
