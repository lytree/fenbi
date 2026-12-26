using Microsoft.Extensions.Configuration;
using QBank.Server.Grading;
using Xunit;

public sealed class AuditRegressionTests
{
    [Fact]
    public void RubricOnlySubjectiveEntersReview()
    {
        var result = ServerGradingEngine.Grade(new GradingInput {
            QuestionType = "subjective", Score = 10,
            Answer = "", Keywords = "", UserAnswer = "作答",
            GradingJson = """{"mode":"rubric","rubric":[{"id":"p1","text":"要点","maxScore":10}]}"""
        });
        Assert.False(result.Pending);
        Assert.True(result.PendingReview);
    }
    [Fact]
    public void ReferenceRubricIsOptionalForHolisticReview()
    {
        Assert.True(ServerGradingEngine.HasScoringBasis("subjective", "", "", """{"rubric":[{"id":"p1","text":"要点","maxScore":9}]}""", 10));
        Assert.False(ServerGradingEngine.HasScoringBasis("subjective", "", "", "", 0));
        Assert.False(ServerGradingEngine.HasScoringBasis("single", "", "", "", 10));
    }
    [Fact]
    public void MalformedStoredAdviceCannotBlockNewJob()
    {
        const string valid = """{"schemaVersion":2,"advisoryOnly":true,"suggestedScore":1,"fullScore":5,"evidence":[{"id":"p","text":"要点","score":1,"maxScore":5,"status":"partial","quote":"原文","start":0,"end":2,"reason":"部分命中"}]}""";
        Assert.True(AiRubricEvidence.IsCurrentSuggestion(valid));
        Assert.True(AiRubricEvidence.IsCurrentSuggestion(valid, "原文", 5));
        Assert.False(AiRubricEvidence.IsCurrentSuggestion(valid, "不符", 5));
        Assert.False(AiRubricEvidence.IsCurrentSuggestion(valid, "原文", 6));
        Assert.False(AiRubricEvidence.IsCurrentSuggestion(valid.Replace("suggestedScore\":1", "suggestedScore\":99")));
    }
    [Fact]
    public void GatewayConfigUsedByGrader()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
            ["AI:BaseUrl"]="http://127.0.0.1:1/v1", ["AI:ApiKey"]="test-only", ["AI:Model"]="mock"
        }).Build();
        using var http = new HttpClient();
        Assert.True(AiGatewaySettings.CreateGrader(http, config).IsConfigured);
        Assert.Equal("mock", AiGatewaySettings.Load(config)!.Model);
    }
    [Fact]
    public void Explicit_local_grading_backend_is_preferred_and_never_silently_fails_over()
    {
        var cfg = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
            ["AI:BaseUrl"]="https://external.invalid/v1",["AI:ApiKey"]="test-only",["AI:Model"]="external",
            ["AI:Grading:Local:BaseUrl"]="http://127.0.0.1:1/v1",["AI:Grading:Local:ApiKey"]="test-local",
            ["AI:Grading:Local:Model"]="local",["AI:Grading:Local:SupportsImages"]="true"
        }).Build();
        Assert.Equal("external",AiGatewaySettings.Load(cfg)!.Model);
        Assert.Equal("local",AiGatewaySettings.LoadGrading(cfg)!.Model);
        Assert.True(AiGatewaySettings.LoadGrading(cfg)!.SupportsImages);
        cfg["AI:Grading:Local:ApiKey"]="";
        Assert.Null(AiGatewaySettings.LoadGrading(cfg));
    }
    [Fact]
    public void Legacy_keyword_auto_setting_cannot_authoritatively_score_new_subjective_answer()
    {
        var grade=ServerGradingEngine.Grade(new GradingInput{QuestionType="subjective",Score=20,Answer="要点",
            Keywords="要点",GradingJson="""{"mode":"auto","keywordHintsOnly":false}""",UserAnswer="要点"},
            new GradingPolicy{SubjectivePartial=true});
        Assert.True(grade.PendingReview);Assert.Equal(0,grade.Earned);Assert.False(grade.Correct);
    }
}
