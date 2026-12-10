using System.Text.Json;

namespace QBank.Server.Grading;

/// <summary>判分策略；默认值与 Android Judge.Policy 一致。</summary>
public sealed record GradingPolicy
{
    /// <summary>多选题：少选且无错选时按正确项比例给分；默认不得部分分。</summary>
    public bool MultiPartial { get; init; }

    /// <summary>不定项：少选且无错选时给固定比例分。</summary>
    public bool UncertainPartial { get; init; } = true;

    /// <summary>不定项少选时的得分率；Android 默认 0.5，不是题目的得分比例。</summary>
    public double UncertainPartialRatio { get; init; } = 0.5;

    /// <summary>填空题漏填是否按命中空数给分；数值填空按 Android 规则始终允许比例分。</summary>
    public bool FillPartial { get; init; } = true;

    /// <summary>仅用于题目显式 AUTO、keywordHintsOnly=false 时的关键词给分。</summary>
    public bool SubjectivePartial { get; init; }

    public bool JudgeLenient { get; init; } = true;
    public bool MatchPartial { get; init; }
    public bool OrderPartial { get; init; }
}

/// <summary>一道题判分所需的题目快照、原文作答和已有批改信息。</summary>
public sealed record GradingInput
{
    public string QuestionGid { get; init; } = "";
    public int Position { get; init; }

    /// <summary>single/multi/uncertain/judge/fill/subjective/match/order 及既有别名。</summary>
    public string QuestionType { get; init; } = "";
    public string Answer { get; init; } = "";
    public double Score { get; init; }

    /// <summary>题目快照中的 response_json；空串或坏 JSON 均回退到题型默认。</summary>
    public string ResponseJson { get; init; } = "";
    public string GradingJson { get; init; } = "";
    public string Keywords { get; init; } = "";

    /// <summary>兼容文本/可读摘要；本模块不会改写输入，也不会清空它。</summary>
    public string UserAnswer { get; init; } = "";

    /// <summary>完整 answerState envelope，或直接的 payload JSON；优先于兼容文本。</summary>
    public JsonElement? AnswerState { get; init; }

    /// <summary>answerState 的 JSON 文本；也接受普通文本 payload。</summary>
    public string? AnswerStateJson { get; init; }

    public string? RubricScoresJson { get; init; }
    public string? AiSuggestionJson { get; init; }
}

/// <summary>单题判分结果。Earned 是自动/当前题得分，人工确认分另存 SelfEarned。</summary>
public sealed record GradingResult
{
    public string QuestionGid { get; init; } = "";
    public int Position { get; init; }
    public string QuestionType { get; init; } = "";

    /// <summary>原始兼容文本，保持调用方传入的内容（包括首尾空白）。</summary>
    public string UserAnswer { get; init; } = "";

    public double Earned { get; init; }
    public double Full { get; init; }
    public bool Correct { get; init; }
    public bool Partial { get; init; }

    /// <summary>缺少可靠标准答案/题目定义，不参与记录得分、满分和正确率分母。</summary>
    public bool Pending { get; init; }

    /// <summary>pending 的显式别名，对应 status=pending_key。</summary>
    public bool PendingKey => Pending;

    public bool PendingReview { get; init; }
    public string? ReviewStatus { get; init; }
    public double? SelfEarned { get; init; }
    public string? RubricScoresJson { get; init; }
    public string? AiSuggestionJson { get; init; }

    /// <summary>结构化作答是否含有效内容；仅有兼容文本时由 UserAnswer 判定。</summary>
    public bool HasStructuredAnswer { get; init; }

    /// <summary>结构化 payload/summary 优先；UserAnswer 为空时仍能正确统计已答配对/排序题。</summary>
    public string EffectiveAnswerText { get; init; } = "";

    public bool IsAnswered =>
        HasStructuredAnswer || !string.IsNullOrWhiteSpace(EffectiveAnswerText)
        || !string.IsNullOrWhiteSpace(UserAnswer);

    public string Status => Pending
        ? GradingStatuses.PendingKey
        : PendingReview
            ? GradingStatuses.PendingReview
            : !IsAnswered
                ? GradingStatuses.Blank
                : Correct
                    ? GradingStatuses.Correct
                    : Partial
                        ? GradingStatuses.Partial
                        : GradingStatuses.Wrong;

    /// <summary>已确认且 selfEarned 非空时人工分优先；0.0 是有效确认分。</summary>
    public double EffectiveEarned
    {
        get
        {
            if (ReviewStatus == GradingReviewStatus.Confirmed && SelfEarned is { } value
                && double.IsFinite(value))
            {
                return Math.Clamp(value, 0.0, Full);
            }
            return double.IsFinite(Earned) ? Earned : 0.0;
        }
    }
}

public static class GradingReviewStatus
{
    public const string PendingReview = "pending_review";
    public const string Confirmed = "confirmed";
}

public static class GradingStatuses
{
    public const string Correct = "correct";
    public const string Partial = "partial";
    public const string Wrong = "wrong";
    public const string Blank = "blank";
    public const string PendingKey = "pending_key";
    public const string PendingReview = "pending_review";

    // 与 SessionContract.GradingStatuses 的记录头取值保持一致。
    public const string RecordNotRequired = "not_required";
    public const string RecordPendingReview = "pending_review";
    public const string RecordComplete = "complete";
}

/// <summary>记录汇总前的题集筛选。调用方应以 record_items 为题集，再排除隐藏/不计分/重复项。</summary>
public sealed record RecordSummaryOptions
{
    /// <summary>自定义过滤；可按 Position/QuestionGid 去重，或排除 hidden/unscored。</summary>
    public Func<GradingResult, bool>? Include { get; init; }

    /// <summary>便捷排除集合；QuestionGid 为空的项不会被此集合误排除。</summary>
    public IReadOnlyCollection<string>? ExcludedQuestionGids { get; init; }

    /// <summary>背题等无需评分的记录传 false，得到 not_required。</summary>
    public bool GradingRequired { get; init; } = true;

    /// <summary>旧记录评分信息不完整时强制 provisional，并保持待核对状态。</summary>
    public bool ForceProvisional { get; init; }
}

/// <summary>
/// 记录汇总。Android 口径：correctRate=correct/(correct+partial+wrong)，
/// 未答 blank、pendingReview、pendingKey 均不进分母；pendingKey 还排除出 score/fullScore。
/// </summary>
public sealed record RecordSummary
{
    public int Total { get; init; }
    public int Answered { get; init; }
    public int Correct { get; init; }
    public int Partial { get; init; }
    public int Wrong { get; init; }
    public int Blank { get; init; }
    public int Pending { get; init; }
    public int PendingKey => Pending;
    public int PendingReview { get; init; }

    /// <summary>已有最终/客观判定的题数：不含 pendingKey 和 pendingReview，含未答 blank。</summary>
    public int GradedCount { get; init; }

    /// <summary>排除 pendingKey 后的题数（含待评主观题）。</summary>
    public int ScoredCount { get; init; }

    public double Score { get; init; }
    public double FullScore { get; init; }
    public double CorrectRate { get; init; }
    public double ScoreRate { get; init; }
    public double ConfirmedSubjectiveScore { get; init; }
    public double ProvisionalScore { get; init; }
    public double ScoredFullScore { get; init; }
    public double? FinalScore { get; init; }

    public string GradingStatus { get; init; } = GradingStatuses.RecordComplete;
    public bool Provisional { get; init; }
    public bool IsFinal => !Provisional && FinalScore.HasValue;
}
