using System.Text.Json;

namespace QBank.Server.Grading;

/// <summary>
/// 无 EF / HTTP / AI / 文件系统依赖的权威判分规则。
/// 正常题型分支逐项对齐 Android Judge；调用方负责题目快照、题集筛选和持久化。
/// </summary>
public static class ServerGradingEngine
{
    public const string GraderVersion = "csharp-judge-1";
    private const double ScoreEpsilon = 1e-9;

    public static GradingResult Grade(
        GradingInput input, GradingPolicy? policy = null)
    {
        ArgumentNullException.ThrowIfNull(input);
        policy ??= new GradingPolicy();

        var full = double.IsFinite(input.Score) ? Math.Max(0.0, input.Score) : 0.0;
        var type = NormalizeQuestionType(input.QuestionType);
        var state = GradingJson.ParseAnswerState(input);
        var response = GradingJson.ParseResponse(input.ResponseJson);
        var userAnswer = input.UserAnswer ?? "";
        var compatible = state.CompatibleText(userAnswer);

        var baseResult = new GradingResult
        {
            QuestionGid = input.QuestionGid,
            Position = input.Position,
            QuestionType = type ?? input.QuestionType ?? "",
            UserAnswer = userAnswer,
            EffectiveAnswerText = compatible,
            Full = full,
            RubricScoresJson = input.RubricScoresJson,
            AiSuggestionJson = input.AiSuggestionJson,
            HasStructuredAnswer = StateHasContent(state),
        };

        if (type is null)
        {
            // 未识别题型不能被当成选择/填空猜对；即使有标准答案也先交人工判定。
            return Review(baseResult, pendingReview: true);
        }

        var hasStandard = HasScoringBasis(type, input.Answer, input.Keywords, input.GradingJson, full);
        if (!hasStandard)
        {
            return baseResult with
            {
                Pending = true,
                PendingReview = false,
                ReviewStatus = null,
                SelfEarned = null,
                Earned = 0.0,
                Correct = false,
                Partial = false,
            };
        }

        if (state.InvalidStructure)
        {
            return Review(baseResult, pendingReview: true);
        }

        return type switch
        {
            "single" => GradeChoice(baseResult, input, state, compatible, response, policy, ChoiceKind.Single),
            "multi" => GradeChoice(baseResult, input, state, compatible, response, policy, ChoiceKind.Multi),
            "uncertain" => GradeChoice(baseResult, input, state, compatible, response, policy, ChoiceKind.Uncertain),
            "judge" => GradeTrueFalse(baseResult, input, state, compatible, policy),
            "fill" => GradeFill(baseResult, input, state, compatible, response, policy),
            "subjective" => GradeSubjective(baseResult, input, state.Text ?? compatible, policy),
            "match" => GradeMatch(baseResult, input, state, compatible, policy),
            "order" => GradeOrder(baseResult, input, state, compatible, policy),
            _ => Review(baseResult, pendingReview: true),
        };
    }

    public static bool HasScoringBasis(string? type, string? answer, string? keywords, string? gradingJson, double fullScore) =>
        !string.IsNullOrWhiteSpace(answer) || (NormalizeQuestionType(type) == "subjective" &&
            (!string.IsNullOrWhiteSpace(keywords) || AiRubricEvidence.Read(gradingJson, fullScore) is { Count: > 0 }));

    public static IReadOnlyList<GradingResult> GradeMany(
        IEnumerable<GradingInput> inputs, GradingPolicy? policy = null) =>
        inputs.Select(x => Grade(x, policy)).ToList();

    /// <summary>
    /// 汇总已由调用方按 record_items 限定为题集的结果；options 可排除隐藏、不计分和重复项。
    /// 缺答案 pendingKey 完全排除出 score/fullScore/correctRate；待评保留满分但不判对错。
    /// </summary>
    public static RecordSummary Summarize(
        IEnumerable<GradingResult> results, RecordSummaryOptions? options = null)
    {
        ArgumentNullException.ThrowIfNull(results);
        options ??= new RecordSummaryOptions();

        IEnumerable<GradingResult> query = results;
        if (options.ExcludedQuestionGids is { Count: > 0 } excluded)
        {
            var set = new HashSet<string>(excluded, StringComparer.Ordinal);
            query = query.Where(x => x.QuestionGid.Length == 0 || !set.Contains(x.QuestionGid));
        }
        if (options.Include is not null) query = query.Where(options.Include);

        var items = query.ToList();
        var pendingKey = items.Count(x => x.Pending);
        var scored = items.Where(x => !x.Pending).ToList();
        var pendingReview = scored.Count(x => x.PendingReview);
        var answered = scored.Count(x => x.IsAnswered);
        var correct = scored.Count(x => x.Correct && !x.PendingReview);
        var partial = scored.Count(x => x.Partial && !x.Correct && !x.PendingReview);
        var blank = scored.Count(x => !x.IsAnswered);
        var wrong = scored.Count(x =>
            !x.PendingReview && x.IsAnswered && !x.Correct && !x.Partial);

        // 未确认主观题即使带有客户端暂计分也不进入总分；确认后才使用 effectiveEarned。
        var score = scored.Sum(x => x.PendingReview ? 0.0 : x.EffectiveEarned);
        var full = scored.Sum(x => x.Full);
        var rateDenominator = correct + partial + wrong;
        var correctRate = rateDenominator == 0
            ? 0.0
            : (double)correct / rateDenominator;
        var confirmedSubjective = scored
            .Where(x => x.QuestionType == "subjective"
                && x.ReviewStatus == GradingReviewStatus.Confirmed
                && x.SelfEarned.HasValue)
            .Sum(x => x.EffectiveEarned);

        var provisional = options.ForceProvisional || pendingKey > 0 || pendingReview > 0;
        var status = !options.GradingRequired
            ? GradingStatuses.RecordNotRequired
            : provisional
                ? GradingStatuses.RecordPendingReview
                : GradingStatuses.RecordComplete;

        return new RecordSummary
        {
            Total = items.Count,
            Answered = answered,
            Correct = correct,
            Partial = partial,
            Wrong = wrong,
            Blank = blank,
            Pending = pendingKey,
            PendingReview = pendingReview,
            // blank 已有确定的 0 分判定；pendingReview 和 pendingKey 不算已完成评分。
            GradedCount = scored.Count - pendingReview,
            ScoredCount = scored.Count,
            Score = score,
            FullScore = full,
            CorrectRate = correctRate,
            ScoreRate = full > 0 ? score / full : 0.0,
            ConfirmedSubjectiveScore = confirmedSubjective,
            ProvisionalScore = score,
            ScoredFullScore = full,
            FinalScore = provisional ? null : score,
            GradingStatus = status,
            Provisional = provisional,
        };
    }

    /// <summary>
    /// 保存人工确认分：0 是合法值，必须显式传入；不修改 UserAnswer/AnswerState。
    /// 越界、NaN/Infinity 直接拒绝，步长与 rubric 总量由 Task 7 的批改请求校验负责。
    /// </summary>
    public static GradingResult ConfirmReview(
        GradingResult result, double score, string? rubricScoresJson = null)
    {
        ArgumentNullException.ThrowIfNull(result);
        if (!double.IsFinite(score) || score < 0.0 || score > result.Full + ScoreEpsilon)
        {
            throw new ArgumentOutOfRangeException(nameof(score),
                "Confirmed score must be finite and within 0..full.");
        }

        var clamped = Math.Clamp(score, 0.0, result.Full);
        var correct = result.Full > 0.0 && clamped >= result.Full - ScoreEpsilon;
        var partial = clamped > 0.0 && clamped < result.Full - ScoreEpsilon;
        return result with
        {
            Earned = clamped,
            SelfEarned = clamped,
            PendingReview = false,
            ReviewStatus = GradingReviewStatus.Confirmed,
            Correct = correct,
            Partial = partial,
            RubricScoresJson = rubricScoresJson ?? result.RubricScoresJson,
        };
    }

    public static string? NormalizeQuestionType(string? raw)
    {
        var value = raw?.Trim().ToLowerInvariant().Replace(" ", "") ?? "";
        return value switch
        {
            "single" or "单选" or "单选题" or "选择" or "选择题"
                or "singlechoice" or "1" => "single",
            "multi" or "多选" or "多选题" or "多项选择"
                or "multiple" or "multiplechoice" or "2" => "multi",
            "uncertain" or "不定项" or "不定项选择题" or "不定项选择"
                or "partial" or "3" => "uncertain",
            "judge" or "truefalse" or "true_false" or "判断" or "判断题"
                or "tf" or "bool" or "boolean" or "4" => "judge",
            "fill" or "填空" or "填空题" or "blank" or "cloze"
                or "numeric" or "5" => "fill",
            "subjective" or "主观" or "主观题" or "简答" or "申论"
                or "材料分析" or "论述" or "essay" or "6" => "subjective",
            "match" or "matching" or "配对" or "配对题" or "连线" or "连线题" or "7" => "match",
            "order" or "ordering" or "sort" or "排序" or "排序题"
                or "语句排序" or "8" => "order",
            _ => null,
        };
    }

    private enum ChoiceKind { Single, Multi, Uncertain }

    private static GradingResult GradeChoice(
        GradingResult baseResult,
        GradingInput input,
        AnswerStateData state,
        string compatible,
        ResponseSpecData response,
        GradingPolicy policy,
        ChoiceKind kind)
    {
        // response 参数保留给未来选项级配置；当前选择/判断只使用 answer 键和策略。
        _ = response;
        var expected = AnswerText.ChoiceKeys(input.Answer);
        var raw = state.Text ?? compatible;
        var actual = AnswerText.ChoiceKeys(raw);
        var ok = actual.Count > 0 && actual.SetEquals(expected);
        var subsetWithoutWrong = actual.Count > 0 && expected.IsSupersetOf(actual)
            && actual.All(expected.Contains);

        var partial = false;
        var earned = 0.0;
        if (ok)
        {
            earned = baseResult.Full;
        }
        else if (subsetWithoutWrong)
        {
            if (kind == ChoiceKind.Multi && policy.MultiPartial)
            {
                partial = true;
                earned = expected.Count == 0
                    ? 0.0
                    : baseResult.Full * actual.Count / expected.Count;
            }
            else if (kind == ChoiceKind.Uncertain && policy.UncertainPartial)
            {
                partial = true;
                var ratio = double.IsFinite(policy.UncertainPartialRatio)
                    ? Math.Clamp(policy.UncertainPartialRatio, 0.0, 1.0)
                    : 0.0;
                earned = baseResult.Full * ratio;
            }
        }

        return baseResult with
        {
            Earned = earned,
            Correct = ok,
            Partial = partial,
        };
    }

    private static GradingResult GradeTrueFalse(
        GradingResult baseResult,
        GradingInput input,
        AnswerStateData state,
        string compatible,
        GradingPolicy policy)
    {
        var expected = AnswerText.NormalizeJudge(
            AnswerText.ChoiceKeys(input.Answer), policy.JudgeLenient);
        var actual = AnswerText.NormalizeJudge(
            AnswerText.ChoiceKeys(state.Text ?? compatible), policy.JudgeLenient);
        var ok = actual.Count > 0 && actual.SetEquals(expected);
        return baseResult with
        {
            Earned = ok ? baseResult.Full : 0.0,
            Correct = ok,
            Partial = false,
        };
    }

    private static GradingResult GradeFill(
        GradingResult baseResult,
        GradingInput input,
        AnswerStateData state,
        string compatible,
        ResponseSpecData response,
        GradingPolicy policy)
    {
        var standard = AnswerText.SplitStandardBlanks(input.Answer);
        if (standard.Count == 0 || standard.All(x => x.Count == 0))
        {
            return baseResult with { Pending = true, ReviewStatus = null, SelfEarned = null };
        }

        var mine = ResolveFillAnswers(state, compatible, response, standard.Count);
        var hits = new List<bool>(standard.Count);
        if (response.IsNumber)
        {
            var spec = response.Number ?? new NumberSpecData(
                0.0, 0.0, "abs_or_rel", "", false,
                new Dictionary<string, string>());
            foreach (var accepted in standard)
            {
                var raw = mine.Count > hits.Count ? mine[hits.Count] : "";
                if (string.IsNullOrWhiteSpace(raw))
                {
                    hits.Add(false);
                    continue;
                }

                var actual = AnswerText.ParseNumber(raw);
                var expectedValues = accepted
                    .Select(AnswerText.ParseNumber)
                    .Where(x => x.HasValue)
                    .Select(x => x!.Value)
                    .ToList();
                hits.Add(actual is { } parsed && expectedValues.Any(expected =>
                    AnswerText.NumberEquals(parsed.Value, expected.Value, spec)
                    && AnswerText.UnitMatches(parsed.Unit, spec)));
            }
        }
        else
        {
            for (var i = 0; i < standard.Count; i++)
            {
                var actual = i < mine.Count ? mine[i].Trim() : "";
                hits.Add(actual.Length > 0
                    && standard[i].Any(accepted =>
                        AnswerText.MatchesText(actual, accepted, response)));
            }
        }

        var hitCount = hits.Count(x => x);
        var partialAllowed = response.IsNumber || policy.FillPartial;
        return Proportional(baseResult, hitCount, standard.Count, partialAllowed);
    }

    private static List<string> ResolveFillAnswers(
        AnswerStateData state,
        string compatible,
        ResponseSpecData response,
        int standardCount)
    {
        if (state.Items is not null) return state.Items.ToList();
        if (response.ExpectedCount == 1 || standardCount == 1)
        {
            return [state.Text ?? compatible];
        }
        if (compatible.Contains("||", StringComparison.Ordinal))
        {
            return compatible.Split("||").Select(x => x.Trim()).ToList();
        }
        // 旧数据使用 |/;/换行分隔；新数据优先 ||，避免同一空的备选答案被当成多个空。
        return compatible.Split(['|', '；', ';', '\n'])
            .Select(x => x.Trim()).ToList();
    }

    private static GradingResult GradeMatch(
        GradingResult baseResult,
        GradingInput input,
        AnswerStateData state,
        string compatible,
        GradingPolicy policy)
    {
        var expected = AnswerText.ParsePairs(input.Answer);
        if (expected.Count == 0)
        {
            return baseResult with { Pending = true, ReviewStatus = null, SelfEarned = null };
        }

        var actual = state.Map ?? AnswerText.ParsePairs(compatible);
        if (actual.Count == 0 || actual.Values.Distinct(StringComparer.Ordinal).Count() != actual.Count)
        {
            return baseResult with { Earned = 0.0, Correct = false, Partial = false };
        }

        var hit = expected.Count(pair =>
            actual.TryGetValue(pair.Key, out var right) && right == pair.Value);
        return Proportional(baseResult, hit, expected.Count, policy.MatchPartial);
    }

    private static GradingResult GradeOrder(
        GradingResult baseResult,
        GradingInput input,
        AnswerStateData state,
        string compatible,
        GradingPolicy policy)
    {
        var expected = AnswerText.ParseOrderIds(input.Answer);
        if (expected.Count == 0)
        {
            return baseResult with { Pending = true, ReviewStatus = null, SelfEarned = null };
        }

        var actual = state.Items?
            .Where(x => !string.IsNullOrWhiteSpace(x))
            .Select(x => x.Trim())
            .ToList() ?? AnswerText.ParseOrderIds(compatible);
        if (actual.Count == 0 || actual.Any(string.IsNullOrWhiteSpace)
            || actual.Distinct(StringComparer.Ordinal).Count() != actual.Count)
        {
            return baseResult with { Earned = 0.0, Correct = false, Partial = false };
        }

        // 未知 id、缺项、重复项均不能命中；只比较相同位置的稳定片段 id。
        var hit = 0;
        for (var i = 0; i < expected.Count; i++)
        {
            if (i < actual.Count && actual[i] == expected[i]) hit++;
        }
        return Proportional(baseResult, hit, expected.Count, policy.OrderPartial);
    }

    private static GradingResult GradeSubjective(
        GradingResult baseResult,
        GradingInput input,
        string answerText,
        GradingPolicy policy)
    {
        var grading = GradingJson.ParseGrading(input.GradingJson);
        var explicitKeywordAuto = grading.Mode == "auto"
            && !grading.KeywordHintsOnly && policy.SubjectivePartial;
        if (explicitKeywordAuto && !string.IsNullOrWhiteSpace(answerText))
        {
            var keywords = (input.Keywords ?? "")
                .Split([';', '；', ',', '，', '|'])
                .Select(x => x.Trim())
                .Where(x => x.Length > 0)
                .ToList();
            if (keywords.Count > 0)
            {
                var normalized = AnswerText.NormalizeText(answerText);
                var hit = keywords.Count(keyword =>
                    normalized.Contains(AnswerText.NormalizeText(keyword),
                        StringComparison.Ordinal));
                return Proportional(baseResult, hit, keywords.Count, true);
            }
        }

        if (string.IsNullOrWhiteSpace(answerText))
        {
            // Android 实测：未答主观题是 blank，不是 pending_review，也不计 wrong。
            return baseResult with
            {
                Earned = 0.0,
                Correct = false,
                Partial = false,
                PendingReview = false,
                ReviewStatus = null,
                SelfEarned = null,
            };
        }

        return Review(baseResult, pendingReview: true);
    }

    private static GradingResult Proportional(
        GradingResult baseResult, int hit, int total, bool partialAllowed)
    {
        var allHit = total > 0 && hit == total;
        var partial = !allHit && partialAllowed && hit > 0;
        var earned = allHit
            ? baseResult.Full
            : partial
                ? baseResult.Full * hit / total
                : 0.0;
        return baseResult with
        {
            Earned = earned,
            Correct = allHit,
            Partial = partial,
            PendingReview = false,
            ReviewStatus = null,
            SelfEarned = null,
        };
    }

    private static GradingResult Review(
        GradingResult baseResult, bool pendingReview) =>
        baseResult with
        {
            Earned = 0.0,
            Correct = false,
            Partial = false,
            Pending = false,
            PendingReview = pendingReview,
            ReviewStatus = pendingReview ? GradingReviewStatus.PendingReview : null,
            SelfEarned = null,
        };

    private static bool StateHasContent(AnswerStateData state)
    {
        if (state.Items is not null) return state.Items.Any(x => !string.IsNullOrWhiteSpace(x));
        if (state.Map is not null) return state.Map.Count > 0;
        if (!string.IsNullOrWhiteSpace(state.Text)) return true;
        return false;
    }
}
