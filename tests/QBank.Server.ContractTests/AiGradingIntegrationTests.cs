using System.Net;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Grading;
using QBank.Server.Endpoints.Support;
using Xunit;
namespace QBank.Server.ContractTests;

public sealed class AiGradingIntegrationTests
{
    private sealed class FakeHandler(string json) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            var raw=await request.Content!.ReadAsStringAsync(ct);
            Assert.Contains("optionalGradingSpecification",raw); Assert.DoesNotContain("rubricPoints",raw);
            return new(HttpStatusCode.OK) {Content=new StringContent(JsonSerializer.Serialize(new {choices=new[]{new {message=new{content=json}}}}))};
        }
    }
    [Theory]
    [InlineData(false,false,false)]
    [InlineData(true,false,false)]
    [InlineData(false,true,false)]
    [InlineData(true,true,false)]
    [InlineData(false,false,true)]
    [InlineData(true,false,true)]
    [InlineData(false,true,true)]
    [InlineData(true,true,true)]
    public async Task Holistic_suggestion_is_advisory_and_manual_score_survives_regrade(bool reference,bool rubric,bool essay)
    {
        using var conn=new SqliteConnection("DataSource=:memory:");await conn.OpenAsync();
        var opt=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(conn).Options;
        using var db=new QBankDbContext(opt);DatabaseSetup.Initialize(db);
        db.Accounts.Add(new Account{Id="a1",Identifier="test"});
        var q=new Question{Gid="q1",PaperGid="p1",Type=essay?"essay":"subjective",Subject=essay?"申论":"通用",Stem=essay?"概括材料":"普通简答",Answer=reference?"站点与咨询":"",Material="材料中的第三个要点",Score=20,
            GradingJson=rubric?"""{"mode":"rubric","rubric":[{"id":"p1","text":"站点","maxScore":7},{"id":"p2","text":"咨询","maxScore":3}]}""":""};
        db.Questions.Add(q);db.Records.Add(new RecordRow{Gid="r1",AccountId="a1",PaperGid="p1",Status="done",Rev=1});
        db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="r1",QuestionGid="q1",UserAnswer="𠮷\r\n建立站点，提供咨询。",Full=20,PendingReview=1,Rev=2,ReviewStatus="pending_review"});
        await db.SaveChangesAsync();await RecordEvidence.FreezeQuestionAsync(db,"r1",q,0,10);await db.SaveChangesAsync();
        // 编辑题库不允许改变本次记录的冻结细则。
        q.GradingJson="""{"mode":"rubric","rubric":[{"id":"new","text":"新标准","maxScore":6}]}""";
        await db.SaveChangesAsync();
        var response="""{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"整体评价，不按要点合计","overallEvaluation":"已覆盖核心内容","scoringBasis":["原文"],"deductionReasons":["未展开"],"improvementSuggestions":["补充细节"]}""";
        using var http=new HttpClient(new FakeHandler(response));
        var grader=new OpenAiCompatibleGrader(http,"https://mock.invalid/v1","mock","test-only");
        var (suggestion,error)=await GradingService.SuggestAiAsync(db,"a1","r1","q1",2,grader,"a1",100);
        Assert.Null(error);Assert.NotNull(suggestion);Assert.Equal(0,suggestion!.Earned);
        Assert.Equal(1,suggestion.PendingReview);Assert.Equal(3,suggestion.Rev);
        using(var parsed=JsonDocument.Parse(suggestion.AiSuggestionJson!)){
            Assert.Equal(16,parsed.RootElement.GetProperty("suggestedScore").GetDouble());
            Assert.Equal(3,parsed.RootElement.GetProperty("schemaVersion").GetInt32());
            Assert.Equal("standard",parsed.RootElement.GetProperty("reportMode").GetString());
            Assert.True(AiHolisticReport.IsCurrentSuggestion(suggestion.AiSuggestionJson,suggestion.UserAnswer,20));
            Assert.False(AiHolisticReport.IsCurrentSuggestion(suggestion.AiSuggestionJson,"其他作答",20));
        }
        var (confirmed,confirmError)=await GradingService.ConfirmManualAsync(db,"a1","r1","q1",18,"人工核对",null,3,"a1",200);
        Assert.Null(confirmError);Assert.Equal(18,confirmed!.Earned);
        await GradingService.GradeRecordAsync(db,"a1","r1","a1",300);
        Assert.Equal(18,(await db.RecordAnswers.SingleAsync()).Earned);
        Assert.Equal("human",(await db.RecordAnswers.SingleAsync()).GradingSource);
    }
}
