using QBank.Server.Endpoints.Support;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AiGradingTests
{
    [Theory]
    [InlineData("""{"score":8,"confidence":0.7,"reason":"要点完整","rubricHits":["a","b"]}""", 10, 8.0)]
    [InlineData("```json\n{\"score\":0,\"reason\":\"未作答\"}\n```", 10, null)] // 不接受 fence，要求供应商遵循 JSON object
    [InlineData("""{"score":11}""", 10, null)]
    [InlineData("""{"score":-1}""", 10, null)]
    [InlineData("""{"score":"8"}""", 10, null)]
    [InlineData("not-json", 10, null)]
    [InlineData("""[]""", 10, null)]
    public void Suggestion_json_is_strictly_bounded(string content, double full, double? expected)
    {
        var result = OpenAiCompatibleGrader.ParseSuggestion(content, full, "test-model");
        if (expected is null) Assert.Null(result);
        else Assert.Equal(expected.Value, result!.Score, 3);
    }

    [Fact]
    public void Missing_configuration_is_non_blocking()
    {
        // 只验证默认空配置语义；不读取或输出真实环境变量/密钥。
        var grader = new NullAiGrader();
        Assert.False(grader.IsConfigured);
    }
}
