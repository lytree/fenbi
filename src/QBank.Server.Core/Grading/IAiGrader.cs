namespace QBank.Server.Grading;

public sealed record AiGradingRequest(
    string QuestionType,
    string Stem,
    string ReferenceAnswer,
    string Analysis,
    string Rubric,
    string UserAnswer,
    double FullScore,
    string GradingJson = "",
    string ResponseJson = "",
    string? Material = null);

public sealed record AiGradingSuggestion(
    double Score,
    double Confidence,
    string Reason,
    IReadOnlyList<string> RubricHits,
    string Model,
    string PromptVersion,
    string RawJson,
    IReadOnlyList<AiPointEvidence>? Evidence = null,
    string? RubricVersion = null);

public interface IAiGrader
{
    bool IsConfigured { get; }
    /// <summary>失败、超时或无效输出统一返回 null；不得抛上游异常给 API 客户端。</summary>
    Task<AiGradingSuggestion?> SuggestAsync(AiGradingRequest request, CancellationToken ct);
}

public sealed class NullAiGrader : IAiGrader
{
    public bool IsConfigured => false;
    public Task<AiGradingSuggestion?> SuggestAsync(AiGradingRequest request, CancellationToken ct) =>
        Task.FromResult<AiGradingSuggestion?>(null);
}
