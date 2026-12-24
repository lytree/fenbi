#if QBANK_CONTRACT_TESTS
using System.Reflection;
using System.Text.Json.Nodes;
using QBank.Server.Contracts;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class SessionContractTests
{
    public static IEnumerable<object[]> EnumMembers
    {
        get
        {
            yield return new object[] { "paperKinds", nameof(SessionContract.PaperKinds) };
            yield return new object[] { "sessionModes", nameof(SessionContract.SessionModes) };
            yield return new object[] { "sourceTypes", nameof(SessionContract.SourceTypes) };
            yield return new object[] { "recordStatuses", nameof(SessionContract.RecordStatuses) };
            yield return new object[] { "gradingStatuses", nameof(SessionContract.GradingStatuses) };
            yield return new object[] { "reviewEventTypes", nameof(SessionContract.ReviewEventTypes) };
        }
    }

    [Theory]
    [MemberData(nameof(EnumMembers))]
    public void Constants_match_enums_json_in_order(string jsonProperty, string contractProperty)
    {
        var enums = ContractFixtures.LoadEnums();
        var expected = enums[jsonProperty]!.AsArray()
            .Select(value => value!.GetValue<string>())
            .ToArray();
        var actual = (IReadOnlyList<string>)typeof(SessionContract)
            .GetField(contractProperty, BindingFlags.Public | BindingFlags.Static)!
            .GetValue(null)!;

        Assert.Equal(expected, actual);
        Assert.Equal(expected.Distinct(StringComparer.Ordinal).Count(), actual.Count);
    }

    [Theory]
    [InlineData("REAL", "real")]
    [InlineData(" real ", "real")]
    [InlineData("exercise", "exercise")]
    [InlineData(null, "other")]
    [InlineData("", null)]
    [InlineData("unknown", null)]
    public void Paper_kind_normalization_is_lower_case_and_never_guesses(string? raw, string? expected)
    {
        Assert.Equal(expected, SessionContract.NormalizePaperKind(raw));
    }

    [Theory]
    [InlineData("truefalse", "judge")]
    [InlineData("true_false", "judge")]
    [InlineData("JUDGE", "judge")]
    [InlineData("判断", "judge")]
    [InlineData("unknown", null)]
    public void Question_type_aliases_canonicalize_to_judge(string raw, string? expected)
    {
        Assert.Equal(expected, SessionContract.NormalizeQuestionType(raw));
    }

    [Theory]
    [InlineData("right", "correct")]
    [InlineData("correct", "correct")]
    [InlineData("wrong", "wrong")]
    [InlineData("pending_review", "pending_review")]
    public void Answer_status_only_maps_legacy_right_to_correct(string raw, string expected)
    {
        Assert.Equal(expected, SessionContract.NormalizeAnswerStatus(raw));
    }

    [Fact]
    public void Session_normalization_preserves_unknown_future_fields_after_serialization()
    {
        var session = ContractFixtures.ValidSession();
        session["unknownFutureField"] = new JsonObject
        {
            ["futureValue"] = 42,
            ["nested"] = new JsonArray("keep", true, null),
        };
        session["settings"]!["futureSetting"] = "do-not-drop";

        var normalized = SessionContract.NormalizeSession(session);
        var roundTripped = JsonNode.Parse(normalized.ToJsonString())!.AsObject();

        Assert.Equal("real", roundTripped["paperKindSnapshot"]!.GetValue<string>());
        Assert.Equal(42, roundTripped["unknownFutureField"]!["futureValue"]!.GetValue<int>());
        Assert.Equal("keep", roundTripped["unknownFutureField"]!["nested"]![0]!.GetValue<string>());
        Assert.Equal("do-not-drop", roundTripped["settings"]!["futureSetting"]!.GetValue<string>());
        Assert.True(JsonNode.DeepEquals(session["unknownFutureField"], roundTripped["unknownFutureField"]));
    }

    [Fact]
    public void Record_normalization_preserves_record_session_answer_and_state_extensions()
    {
        var record = new JsonObject
        {
            ["schemaVersion"] = 1,
            ["status"] = "done",
            ["gradingStatus"] = "complete",
            ["unknownFutureField"] = new JsonObject { ["trace"] = "record" },
            ["session"] = ContractFixtures.ValidSession(),
            ["answers"] = new JsonArray
            {
                new JsonObject
                {
                    ["questionGid"] = "q1",
                    ["type"] = "true_false",
                    ["status"] = "right",
                    ["earned"] = 7.5,
                    ["full"] = 10d,
                    ["unknownFutureField"] = "answer-extension",
                    ["answerState"] = new JsonObject
                    {
                        ["answer"] = new JsonArray("A"),
                        ["futureAnswerField"] = true,
                    },
                },
            },
        };

        var normalized = SessionContract.NormalizeRecord(record);
        var roundTripped = JsonNode.Parse(normalized.ToJsonString())!.AsObject();
        var answer = roundTripped["answers"]![0]!.AsObject();

        Assert.Equal("record", roundTripped["unknownFutureField"]!["trace"]!.GetValue<string>());
        Assert.Equal("client-1", roundTripped["session"]!["clientSessionId"]!.GetValue<string>());
        Assert.Equal("answer-extension", answer["unknownFutureField"]!.GetValue<string>());
        Assert.True(answer["answerState"]!["futureAnswerField"]!.GetValue<bool>());
        Assert.Equal("judge", answer["type"]!.GetValue<string>());
        Assert.Equal("correct", answer["status"]!.GetValue<string>());
        Assert.Equal(7.5, answer["earned"]!.GetValue<double>());
        Assert.Equal(10, answer["full"]!.GetValue<double>());
    }

    [Fact]
    public void Invalid_paper_kind_is_rejected_with_field_name()
    {
        var session = ContractFixtures.ValidSession();
        session["paperKindSnapshot"] = "guessed-real";

        var exception = Assert.Throws<ContractValidationException>(
            () => SessionContract.NormalizeSession(session));
        Assert.Equal("paperKindSnapshot", exception.Field);
    }

    [Fact]
    public void Invalid_session_mode_is_rejected_with_field_name()
    {
        var session = ContractFixtures.ValidSession();
        session["sessionMode"] = "submitted";

        var exception = Assert.Throws<ContractValidationException>(
            () => SessionContract.NormalizeSession(session));
        Assert.Equal("sessionMode", exception.Field);
    }

    [Fact]
    public void Negative_review_occurred_at_is_rejected_with_field_name()
    {
        var reviewEvent = ContractFixtures.ValidReviewEvent();
        reviewEvent["occurredAt"] = -1;

        var exception = Assert.Throws<ContractValidationException>(
            () => SessionContract.NormalizeReviewEvent(reviewEvent));
        Assert.Equal("occurredAt", exception.Field);
    }

    [Theory]
    [InlineData("schemaVersion", 2)]
    [InlineData("clientSessionId", "")]
    [InlineData("settings", null)]
    public void Wrong_version_and_required_session_values_are_rejected(string property, object? value)
    {
        var session = ContractFixtures.ValidSession();
        if (value is null) session.Remove(property);
        else session[property] = JsonValue.Create(value);

        var exception = Assert.Throws<ContractValidationException>(
            () => SessionContract.NormalizeSession(session));
        Assert.Equal(property, exception.Field);
    }

    [Theory]
    [InlineData("r1", "q1", 1L, "result:r1:q1:1")]
    [InlineData("r1", "q2", 1L, "result:r1:q2:1")]
    [InlineData("r1", "q1", 2L, "result:r1:q1:2")]
    [InlineData("r1", "q1", null, "withdraw:r1:q1")]
    public void Review_dedupe_key_includes_question_revision_and_withdrawal(
        string recordGid, string questionGid, long? answerRev, string expected)
    {
        var eventType = answerRev.HasValue
            ? SessionContract.ReviewEventTypeResult
            : SessionContract.ReviewEventTypeWithdrawn;

        Assert.Equal(expected, SessionContract.ReviewDedupeKey(
            eventType, recordGid, questionGid, answerRev));
    }

    [Fact]
    public void Same_submission_different_questions_and_answer_revisions_do_not_collide()
    {
        var firstQuestion = SessionContract.ReviewDedupeKey("result", "r1", "q1", 1);
        var secondQuestion = SessionContract.ReviewDedupeKey("result", "r1", "q2", 1);
        var revisedAnswer = SessionContract.ReviewDedupeKey("result", "r1", "q1", 2);
        var withdrawal = SessionContract.ReviewDedupeKey("withdrawn", "r1", "q1");

        Assert.NotEqual(firstQuestion, secondQuestion);
        Assert.NotEqual(firstQuestion, revisedAnswer);
        Assert.Equal("withdraw:r1:q1", withdrawal);
        Assert.Equal("manual:r1:q1:action-9", SessionContract.ReviewDedupeKey(
            "manual_override", "r1", "q1", actionId: "action-9"));
    }

    [Fact]
    public void Review_event_validation_checks_dedupe_key_and_preserves_payload()
    {
        var reviewEvent = ContractFixtures.ValidReviewEvent();
        reviewEvent["payload"] = new JsonObject { ["future"] = "preserved" };

        var normalized = SessionContract.NormalizeReviewEvent(reviewEvent);
        Assert.Equal("preserved", normalized["payload"]!["future"]!.GetValue<string>());

        reviewEvent["dedupeKey"] = "result:r1:q2:1";
        var exception = Assert.Throws<ContractValidationException>(
            () => SessionContract.NormalizeReviewEvent(reviewEvent));
        Assert.Equal("dedupeKey", exception.Field);
    }

    [Fact]
    public void Server_contract_does_not_rejudge_or_rewrite_score_fields()
    {
        var answer = new JsonObject
        {
            ["status"] = "right",
            ["earned"] = 3.25,
            ["selfEarned"] = 0d,
            ["correct"] = false,
            ["partial"] = true,
            ["pendingReview"] = true,
        };

        var normalized = SessionContract.NormalizeRecordAnswer(answer);

        Assert.Equal("correct", normalized["status"]!.GetValue<string>());
        Assert.Equal(3.25, normalized["earned"]!.GetValue<double>());
        Assert.Equal(0, normalized["selfEarned"]!.GetValue<double>());
        Assert.False(normalized["correct"]!.GetValue<bool>());
        Assert.True(normalized["partial"]!.GetValue<bool>());
        Assert.True(normalized["pendingReview"]!.GetValue<bool>());
    }
}
#endif
