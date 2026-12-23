using QBank.Server.Endpoints.Support;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AiGradingTests
{
    [Fact]
    public void Legacy_advice_is_not_a_current_suggestion() => Assert.False(AiRubricEvidence.IsCurrentSuggestion("""{"score":5,"status":"suggested"}"""));

    [Fact]
    public void Missing_configuration_is_non_blocking()
    {
        // 只验证默认空配置语义；不读取或输出真实环境变量/密钥。
        var grader = new NullAiGrader();
        Assert.False(grader.IsConfigured);
    }
}
