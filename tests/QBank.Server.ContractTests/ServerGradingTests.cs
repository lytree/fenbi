#if QBANK_CONTRACT_TESTS
using System.Text.Json;
using System.Text.Json.Nodes;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>Task 3：直接执行共享 answer-vectors.json，并补充异常输入、人工确认和记录汇总。</summary>
public sealed class ServerGradingTests
{
    public static IEnumerable<object[]> AnswerVectorCases()
    {
        var path = Path.Combine(FindRepositoryRoot(), "tools", "contracts", "answer-vectors.json");
        var catalog = JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        foreach (var item in catalog["cases"]!.AsArray())
        {
            var testCase = item!.AsObject();
            yield return [Text(testCase, "id"), testCase.ToJsonString()];
        }
    }

    [Theory]
    [MemberData(nameof(AnswerVectorCases))]
    public void Shared_answer_vector_matches_csharp_judge(string id, string caseJson)
    {
        var testCase = JsonNode.Parse(caseJson)!.AsObject();
        var question = testCase["question"]!.AsObject();
        var response = testCase["response"]!.AsObject();
        var policyJson = testCase["policy"]?.AsObject();
        var input = new GradingInput
        {
            QuestionGid = id,
            QuestionType = Text(question, "type"),
            Answer = Text(question, "answer"),
            Score = Number(question, "score"),
            ResponseJson = JsonFieldText(question, "responseJson"),
            GradingJson = JsonFieldText(question, "gradingJson"),
            Keywords = Text(question, "keywords"),
            UserAnswer = response["summary"] is null
                ? Text(response, "text")
                : Text(response, "summary"),
            AnswerStateJson = response.ToJsonString(),
        };
        var policy = new GradingPolicy
        {
            MultiPartial = Bool(policyJson, "multiPartial", false),
            UncertainPartial = Bool(policyJson, "uncertainPartial", true),
            UncertainPartialRatio = Number(policyJson, "uncertainPartialRatio", 0.5),
            FillPartial = Bool(policyJson, "fillPartial", true),
            JudgeLenient = Bool(policyJson, "judgeLenient", true),
            MatchPartial = Bool(policyJson, "matchPartial", false),
            OrderPartial = Bool(policyJson, "orderPartial", false),
        };

        var result = ServerGradingEngine.Grade(input, policy);
        var expected = testCase["expected"]!.AsObject();

        Assert.Equal(Text(expected, "status"), result.Status);
        Assert.Equal(Bool(expected, "correct"), result.Correct);
        Assert.Equal(Bool(expected, "partial"), result.Partial);
        Assert.Equal(Bool(expected, "pending"), result.Pending);
        Assert.Equal(Bool(expected, "pendingReview"), result.PendingReview);
        Assert.Equal(Number(expected, "earned"), result.Earned, 6);
        Assert.Equal(input.UserAnswer, result.UserAnswer);
    }

    [Fact]
    public void Unanswered_choice_is_blank_and_multi_wrong_selection_gets_no_partial_credit()
    {
        var blank = Judge("single", "A", userAnswer: "");
        Assert.Equal(GradingStatuses.Blank, blank.Status);
        Assert.False(blank.Correct);
        Assert.Equal(0, blank.Earned);
        Assert.False(blank.PendingReview);

        var wrong = Judge("multi", "A,B,C", userAnswer: "A,D",
            policy: new GradingPolicy { MultiPartial = true });
        Assert.Equal(GradingStatuses.Wrong, wrong.Status);
        Assert.Equal(0, wrong.Earned);
        Assert.False(wrong.Partial);

        var unknown = Judge("single", "A", userAnswer: "Z");
        Assert.False(unknown.Correct);
        Assert.Equal(GradingStatuses.Wrong, unknown.Status);
    }

    [Fact]
    public void Fill_all_wrong_is_zero_and_structured_blanks_do_not_fall_back_to_text()
    {
        var result = Judge("fill", "甲||乙", userAnswer: "甲",
            answerStateJson: State("blanks", new[] { "丙", "丁" }), score: 6);
        Assert.Equal(GradingStatuses.Wrong, result.Status);
        Assert.Equal(0, result.Earned);
        Assert.False(result.Partial);

        var empty = Judge("fill", "甲||乙", userAnswer: "",
            answerStateJson: State("blanks", new[] { "", "" }), score: 6);
        Assert.Equal(GradingStatuses.Blank, empty.Status);
        Assert.Equal(0, empty.Earned);
    }

    [Fact]
    public void Numeric_tolerance_unit_and_invalid_values_follow_android_parser()
    {
        const string response = """
            {"version":1,"kind":"number","expectedCount":1,"number":{
              "toleranceAbs":0.01,"toleranceRel":0.001,"toleranceMode":"abs_or_rel",
              "unit":"m","unitRequired":true,"unitAliases":{"米":"m"}}}
            """;

        Assert.True(Judge("fill", "10.00", userAnswer: "１０．００５m",
            responseJson: response).Correct);
        Assert.True(Judge("fill", "10.00", userAnswer: "10.005米",
            responseJson: response).Correct);

        var outside = Judge("fill", "10.00", userAnswer: "10.02m", responseJson: response);
        Assert.False(outside.Correct);
        Assert.Equal(0, outside.Earned);

        Assert.False(Judge("fill", "10.00", userAnswer: "10.00",
            responseJson: response).Correct, "缺必需单位");
        Assert.False(Judge("fill", "10.00", userAnswer: "NaN m",
            responseJson: response).Correct);
        Assert.False(Judge("fill", "1/2", userAnswer: "1/0",
            responseJson: response).Correct);
        Assert.True(Judge("fill", "1/2", userAnswer: "0.5",
            responseJson: """{"kind":"number","expectedCount":1}""").Correct);
    }

    [Fact]
    public void Match_partial_requires_unique_rights_and_order_partial_uses_positions()
    {
        const string matchAnswer = "l1=r1;l2=r2;l3=r3";
        var oneWrong = Judge("match", matchAnswer,
            answerStateJson: State("match", new Dictionary<string, string>
            {
                ["l1"] = "r1", ["l2"] = "r9", ["l3"] = "r3",
            }), score: 6, policy: new GradingPolicy { MatchPartial = true });
        Assert.True(oneWrong.Partial);
        Assert.Equal(4, oneWrong.Earned, 6);

        var duplicateRight = Judge("match", matchAnswer,
            answerStateJson: State("match", new Dictionary<string, string>
            {
                ["l1"] = "r1", ["l2"] = "r1",
            }), score: 6, policy: new GradingPolicy { MatchPartial = true });
        Assert.Equal(0, duplicateRight.Earned);
        Assert.False(duplicateRight.Partial);

        const string orderAnswer = "a,b,c,d";
        var twoPositions = Judge("order", orderAnswer,
            answerStateJson: State("order", new[] { "a", "c", "b", "d" }),
            score: 8, policy: new GradingPolicy { OrderPartial = true });
        Assert.Equal(4, twoPositions.Earned, 6);
        Assert.True(twoPositions.Partial);

        var duplicate = Judge("order", orderAnswer,
            answerStateJson: State("order", new[] { "a", "a", "c", "d" }),
            score: 8, policy: new GradingPolicy { OrderPartial = true });
        Assert.Equal(0, duplicate.Earned);

        var unknown = Judge("order", orderAnswer,
            answerStateJson: State("order", new[] { "a", "b", "c", "x" }), score: 8);
        Assert.False(unknown.Correct);
        Assert.Equal(0, unknown.Earned);
    }

    [Fact]
    public void Subjective_blank_is_not_pending_review_but_answered_is()
    {
        var blank = Judge("subjective", "参考答案", userAnswer: "   ", score: 20);
        Assert.Equal(GradingStatuses.Blank, blank.Status);
        Assert.False(blank.PendingReview);
        Assert.Null(blank.ReviewStatus);
        Assert.Equal(0, blank.Earned);

        const string original = "  我的作答包含要点  ";
        var pending = Judge("subjective", "参考答案", userAnswer: original,
            keywords: "要点", score: 20);
        Assert.Equal(GradingStatuses.PendingReview, pending.Status);
        Assert.True(pending.PendingReview);
        Assert.Equal(GradingReviewStatus.PendingReview, pending.ReviewStatus);
        Assert.Null(pending.SelfEarned);
        Assert.Equal(original, pending.UserAnswer);
        Assert.Equal(0, pending.EffectiveEarned);
    }

    [Fact]
    public void Missing_standard_is_pending_key_and_unknown_or_malformed_answers_need_review()
    {
        var missing = Judge("single", "", userAnswer: "A", score: 2);
        Assert.True(missing.Pending);
        Assert.True(missing.PendingKey);
        Assert.Equal(GradingStatuses.PendingKey, missing.Status);
        Assert.Null(missing.ReviewStatus);

        var missingSubjective = Judge("subjective", "", userAnswer: "作答");
        Assert.True(missingSubjective.Pending);
        Assert.False(missingSubjective.PendingReview);

        var unknownType = Judge("future_type", "A", userAnswer: "A");
        Assert.True(unknownType.PendingReview);
        Assert.False(unknownType.Correct);

        var malformedState = Judge("single", "A", userAnswer: "A",
            answerStateJson: "{\"payload\":");
        Assert.True(malformedState.PendingReview);
        Assert.False(malformedState.Correct);
    }

    [Fact]
    public void Human_confirmation_supports_zero_full_and_revision_without_touching_answer()
    {
        const string original = "考生原文";
        var pending = Judge("subjective", "参考", userAnswer: original, score: 20);

        var partial = ServerGradingEngine.ConfirmReview(pending, 12, "{\"k1\":12}");
        Assert.False(partial.PendingReview);
        Assert.Equal(GradingReviewStatus.Confirmed, partial.ReviewStatus);
        Assert.Equal(12, partial.SelfEarned);
        Assert.Equal(12, partial.EffectiveEarned);
        Assert.Equal(12, partial.Earned);
        Assert.True(partial.Partial);
        Assert.False(partial.Correct);
        Assert.Equal("{\"k1\":12}", partial.RubricScoresJson);

        var full = ServerGradingEngine.ConfirmReview(partial, 20);
        Assert.True(full.Correct);
        Assert.False(full.Partial);

        var zero = ServerGradingEngine.ConfirmReview(full, 0);
        Assert.Equal(0, zero.SelfEarned);
        Assert.Equal(0, zero.EffectiveEarned);
        Assert.False(zero.Correct);
        Assert.False(zero.Partial);
        Assert.Equal(original, zero.UserAnswer);

        Assert.Throws<ArgumentOutOfRangeException>(() =>
            ServerGradingEngine.ConfirmReview(pending, 20.01));
        Assert.Throws<ArgumentOutOfRangeException>(() =>
            ServerGradingEngine.ConfirmReview(pending, double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() =>
            ServerGradingEngine.ConfirmReview(pending, -1));
    }

    [Fact]
    public void Summary_excludes_pending_key_from_score_full_and_correct_rate()
    {
        var correct = WithId(Judge("single", "A", userAnswer: "A", score: 10), "c");
        var partial = WithId(Judge("multi", "A,B,C", userAnswer: "A,B", score: 9,
            policy: new GradingPolicy { MultiPartial = true }), "p");
        var wrong = WithId(Judge("single", "B", userAnswer: "C", score: 2), "w");
        var blank = WithId(Judge("single", "A", userAnswer: "", score: 5), "b");
        var missing = WithId(Judge("single", "", userAnswer: "A", score: 30), "missing");
        var review = WithId(Judge("subjective", "参考", userAnswer: "主观答案", score: 20), "s")
            with { Earned = 99 };
        var items = new[] { correct, partial, wrong, blank, missing, review };

        var summary = ServerGradingEngine.Summarize(items);

        Assert.Equal(6, summary.Total);
        Assert.Equal(4, summary.Answered);
        Assert.Equal(1, summary.Correct);
        Assert.Equal(1, summary.Partial);
        Assert.Equal(1, summary.Wrong);
        Assert.Equal(1, summary.Blank);
        Assert.Equal(1, summary.Pending);
        Assert.Equal(1, summary.PendingReview);
        Assert.Equal(4, summary.GradedCount);
        Assert.Equal(5, summary.ScoredCount);
        Assert.Equal(16, summary.Score, 6);
        Assert.Equal(46, summary.FullScore, 6);
        Assert.Equal(1.0 / 3.0, summary.CorrectRate, 6);
        Assert.True(summary.Provisional);
        Assert.Null(summary.FinalScore);
        Assert.Equal(GradingStatuses.RecordPendingReview, summary.GradingStatus);

        var confirmed = ServerGradingEngine.ConfirmReview(review, 12);
        var afterReview = ServerGradingEngine.Summarize(
            items.Select(x => x.QuestionGid == "s" ? confirmed : x));
        Assert.Equal(0, afterReview.PendingReview);
        Assert.Equal(5, afterReview.GradedCount);
        Assert.Equal(28, afterReview.Score, 6);
        Assert.Equal(0.25, afterReview.CorrectRate, 6);
        Assert.True(afterReview.Provisional, "仍有 pendingKey，不能把记录视为最终 complete");
        Assert.Null(afterReview.FinalScore);
    }

    [Fact]
    public void Summary_becomes_complete_only_after_review_and_human_revision_recomputes()
    {
        var objective = Judge("single", "A", userAnswer: "A", score: 10);
        var subjective = Judge("subjective", "参考", userAnswer: "作答", score: 20);
        var initial = ServerGradingEngine.Summarize([objective, subjective]);

        Assert.Equal(1, initial.Correct);
        Assert.Equal(0, initial.Wrong);
        Assert.Equal(1, initial.PendingReview);
        Assert.Equal(1, initial.GradedCount);
        Assert.Equal(10, initial.Score, 6);
        Assert.Equal(30, initial.FullScore, 6);
        // 待评不进 correctRate 的分母。
        Assert.Equal(1.0, initial.CorrectRate, 6);
        Assert.Equal(GradingStatuses.RecordPendingReview, initial.GradingStatus);
        Assert.True(initial.Provisional);
        Assert.Null(initial.FinalScore);

        var confirmed = ServerGradingEngine.ConfirmReview(subjective, 12);
        var done = ServerGradingEngine.Summarize([objective, confirmed]);
        Assert.Equal(1, done.Correct);
        Assert.Equal(1, done.Partial);
        Assert.Equal(0, done.PendingReview);
        Assert.Equal(2, done.GradedCount);
        Assert.Equal(22, done.Score, 6);
        Assert.Equal(0.5, done.CorrectRate, 6);
        Assert.False(done.Provisional);
        Assert.Equal(GradingStatuses.RecordComplete, done.GradingStatus);
        Assert.Equal(22, done.FinalScore!.Value, 6);

        var revisedDown = ServerGradingEngine.ConfirmReview(confirmed, 0);
        var revised = ServerGradingEngine.Summarize([objective, revisedDown]);
        Assert.Equal(1, revised.Correct);
        Assert.Equal(0, revised.Partial);
        Assert.Equal(1, revised.Wrong);
        Assert.Equal(10, revised.Score, 6);
        Assert.Equal(0.5, revised.CorrectRate, 6);
        Assert.Equal(10, revised.FinalScore!.Value, 6);
    }

    [Fact]
    public void Summary_options_exclude_hidden_unscored_and_duplicate_record_items()
    {
        var first = WithId(Judge("single", "A", userAnswer: "A", score: 10), "dup");
        var duplicate = first with { Position = 1 };
        var hidden = WithId(Judge("single", "A", userAnswer: "A", score: 100), "hidden");
        var included = WithId(Judge("judge", "T", userAnswer: "正确", score: 4), "judge");
        included = included with { Position = 0 };

        var summary = ServerGradingEngine.Summarize([first, duplicate, hidden, included],
            new RecordSummaryOptions
            {
                ExcludedQuestionGids = ["hidden"],
                Include = x => x.Position == 0,
            });

        Assert.Equal(2, summary.Total);
        Assert.Equal(14, summary.FullScore, 6);
        Assert.Equal(14, summary.Score, 6);
        Assert.Equal(2, summary.Correct);

        var notRequired = ServerGradingEngine.Summarize([first],
            new RecordSummaryOptions { GradingRequired = false });
        Assert.Equal(GradingStatuses.RecordNotRequired, notRequired.GradingStatus);
    }

    [Fact]
    public void Invalid_response_config_falls_back_without_throwing()
    {
        var result = Judge("fill", "A", userAnswer: "A", responseJson: "{broken");
        Assert.True(result.Correct);
        Assert.Equal(10, result.Earned);

        var invalidGrading = Judge("subjective", "参考", userAnswer: "作答",
            gradingJson: "{broken");
        Assert.True(invalidGrading.PendingReview);
    }

    private static GradingResult Judge(
        string type,
        string answer,
        string userAnswer = "",
        double score = 10,
        string? responseJson = null,
        string? gradingJson = null,
        string keywords = "",
        string? answerStateJson = null,
        GradingPolicy? policy = null) =>
        ServerGradingEngine.Grade(new GradingInput
        {
            QuestionGid = "q",
            QuestionType = type,
            Answer = answer,
            UserAnswer = userAnswer,
            Score = score,
            ResponseJson = responseJson ?? "",
            GradingJson = gradingJson ?? "",
            Keywords = keywords,
            AnswerStateJson = answerStateJson,
        }, policy);

    private static GradingResult WithId(GradingResult result, string id) =>
        result with { QuestionGid = id };

    private static string State(string kind, object payload, string summary = "") =>
        JsonSerializer.Serialize(new { version = 1, kind, payload, summary });

    private static string JsonFieldText(JsonObject o, string name)
    {
        var node = o[name];
        if (node is null) return "";
        return node is JsonValue value && value.TryGetValue<string>(out var text)
            ? text
            : node.ToJsonString();
    }

    private static string Text(JsonObject? o, string name, string fallback = "") =>
        o?[name]?.GetValue<string>() ?? fallback;

    private static double Number(JsonObject? o, string name, double fallback = 0) =>
        o?[name]?.GetValue<double>() ?? fallback;

    private static bool Bool(JsonObject? o, string name, bool fallback = false) =>
        o?[name]?.GetValue<bool>() ?? fallback;

    private static string FindRepositoryRoot()
    {
        foreach (var start in new[] { AppContext.BaseDirectory, Directory.GetCurrentDirectory() })
        {
            var directory = new DirectoryInfo(start);
            while (directory is not null)
            {
                if (Directory.Exists(Path.Combine(directory.FullName, "tools", "contracts")))
                {
                    return directory.FullName;
                }
                directory = directory.Parent;
            }
        }
        throw new DirectoryNotFoundException("找不到包含 tools/contracts 的仓库根目录。");
    }
}
#endif
