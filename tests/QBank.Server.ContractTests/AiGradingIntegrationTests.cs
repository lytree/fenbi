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
            Assert.Contains("rubricPoints",raw);
            return new(HttpStatusCode.OK) {Content=new StringContent(JsonSerializer.Serialize(new {choices=new[]{new {message=new{content=json}}}}))};
        }
    }
    [Fact]
    public async Task Evidence_suggestion_is_advisory_and_manual_score_survives_regrade()
    {
        using var conn=new SqliteConnection("DataSource=:memory:");await conn.OpenAsync();
        var opt=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(conn).Options;
        using var db=new QBankDbContext(opt);DatabaseSetup.Initialize(db);
        db.Accounts.Add(new Account{Id="a1",Identifier="test"});
        var q=new Question{Gid="q1",PaperGid="p1",Type="subjective",Stem="概括",Answer="站点与咨询",Material="材料中的第三个要点",Score=6,
            GradingJson="""{"mode":"rubric","rubric":[{"id":"p1","text":"站点","maxScore":3},{"id":"p2","text":"咨询","maxScore":3}]}"""};
        db.Questions.Add(q);db.Records.Add(new RecordRow{Gid="r1",AccountId="a1",PaperGid="p1",Status="done",Rev=1});
        db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="r1",QuestionGid="q1",UserAnswer="𠮷\r\n建立站点，提供咨询。",Full=6,PendingReview=1,Rev=2,ReviewStatus="pending_review"});
        await db.SaveChangesAsync();await RecordEvidence.FreezeQuestionAsync(db,"r1",q,0,10);await db.SaveChangesAsync();
        // 编辑题库不允许改变本次记录的冻结细则。
        q.GradingJson="""{"mode":"rubric","rubric":[{"id":"new","text":"新标准","maxScore":6}]}""";
        await db.SaveChangesAsync();
        var response="""{"confidence":0.9,"reason":"补充咨询细节","points":[{"id":"p1","score":3,"quote":"建立站点","reason":"命中"},{"id":"p2","score":1,"quote":"提供咨询","reason":"部分"}]}""";
        using var http=new HttpClient(new FakeHandler(response));
        var grader=new OpenAiCompatibleGrader(http,"https://mock.invalid/v1","mock","test-only");
        var (suggestion,error)=await GradingService.SuggestAiAsync(db,"a1","r1","q1",2,grader,"a1",100);
        Assert.Null(error);Assert.NotNull(suggestion);Assert.Equal(0,suggestion!.Earned);
        Assert.Equal(1,suggestion.PendingReview);Assert.Equal(3,suggestion.Rev);
        using(var parsed=JsonDocument.Parse(suggestion.AiSuggestionJson!)){
            Assert.Equal(4,parsed.RootElement.GetProperty("suggestedScore").GetDouble());
            var point=parsed.RootElement.GetProperty("evidence")[0];
            Assert.Equal("建立站点",suggestion.UserAnswer[point.GetProperty("start").GetInt32()..point.GetProperty("end").GetInt32()]);
        }
        var (confirmed,confirmError)=await GradingService.ConfirmManualAsync(db,"a1","r1","q1",5,"人工核对",
            """[{"id":"p1","label":"站点","full":3,"score":3},{"id":"p2","label":"咨询","full":3,"score":2}]""",3,"a1",200);
        Assert.Null(confirmError);Assert.Equal(5,confirmed!.Earned);
        await GradingService.GradeRecordAsync(db,"a1","r1","a1",300);
        Assert.Equal(5,(await db.RecordAnswers.SingleAsync()).Earned);
        Assert.Equal("human",(await db.RecordAnswers.SingleAsync()).GradingSource);
    }
}
