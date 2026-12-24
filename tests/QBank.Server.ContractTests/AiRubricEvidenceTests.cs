using QBank.Server.Grading;
using Xunit;
namespace QBank.Server.ContractTests;
public sealed class AiRubricEvidenceTests
{
    private static AiGradingRequest Request()=>new("subjective","概括","参考","解析","关键词","建立服务站。提供咨询。",10,
        """{"rubric":[{"id":"p1","text":"服务站","maxScore":5},{"id":"p2","text":"咨询","maxScore":5}]}""");
    private const string Good = """{"confidence":0.9,"reason":"补充咨询对象","points":[{"id":"p1","score":5,"quote":"建立服务站","reason":"命中"},{"id":"p2","score":2,"quote":"提供咨询","reason":"部分命中"}]}""";
    [Fact] public void Total_and_offsets_are_program_calculated()
    {
        var result=AiRubricEvidence.Parse(Good,Request(),"mock")!;
        Assert.NotNull(result);Assert.Equal(7,result.Score);
        Assert.Equal("covered",result.Evidence![0].Status);
        Assert.Equal("partial",result.Evidence[1].Status);
        Assert.Equal("建立服务站",Request().UserAnswer[result.Evidence[0].Start..result.Evidence[0].End]);
        Assert.Equal(64,result.RubricVersion!.Length);
    }
    [Theory]
    [InlineData("建立服务站","捏造证据")]
    [InlineData("\"score\":5","\"score\":6")]
    [InlineData("\"id\":\"p2\"","\"id\":\"p1\"")]
    [InlineData("\"id\":\"p2\"","\"id\":\"unknown\"")]
    [InlineData("\"quote\":\"提供咨询\"","\"quote\":\"\"")]
    public void Invalid_points_never_become_score(string from,string to)=>Assert.Null(AiRubricEvidence.Parse(Good.Replace(from,to),Request(),"mock"));
    [Fact] public void Rubric_must_sum_to_question_full_score()=>Assert.Null(AiRubricEvidence.Read(Request() with {FullScore=9}));
}
