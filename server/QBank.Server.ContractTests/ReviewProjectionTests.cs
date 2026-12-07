#if QBANK_CONTRACT_TESTS
using System.Text.Json.Nodes;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ReviewProjectionTests
{
    private static ReviewEventRow Event(
        long seq, string record, string question, string outcome,
        string action = "result", string source = "paper", long occurredAt = 1_000,
        string eventType = "result", string? timeZone = null, int id = 0)
    {
        var payload = new JsonObject
        {
            ["action"] = action,
            ["source"] = source,
        };
        if (timeZone is not null) payload["timeZone"] = timeZone;
        return new ReviewEventRow
        {
            Id = id,
            AccountId = "a",
            EventId = $"e{seq}",
            DedupeKey = $"k{seq}",
            RecordGid = record,
            QuestionGid = question,
            EventType = eventType,
            Outcome = outcome,
            OccurredAt = occurredAt,
            AccountSeq = seq,
            PayloadJson = payload.ToJsonString(),
            CreatedAt = occurredAt,
        };
    }

    private static ReviewProjection.State Base(long dueAt, int box = 0, string status = "active") =>
        new("q1", box, dueAt, status, "", 0, "", "");

    public static IEnumerable<object[]> Cases()
    {
        var root = ContractFixtures.LoadReviewVectors();
        foreach (var node in root["cases"]!.AsArray())
        {
            var item = node!.AsObject();
            yield return new object[] { item };
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Shared_vectors_are_replayed_identically(JsonObject vector)
    {
        var occurredAt = DateTimeOffset.Parse(vector["localDate"]!.GetValue<string>()).ToUnixTimeMilliseconds();
        var expectedDue = vector["expectedDue"]?.GetValue<string>();
        var baseDue = expectedDue is null ? 0 : DateTimeOffset.Parse(expectedDue).ToUnixTimeMilliseconds();
        var timeZone = vector["timeZone"]?.GetValue<string>();
        var row = Event(1, "r", "q1", vector["outcome"]!.GetValue<string>(),
            vector["action"]!.GetValue<string>(), vector["source"]!.GetValue<string>(),
            occurredAt, timeZone: timeZone);
        var state = ReviewProjection.ApplyEvent(
            Base(baseDue, vector["box"]!.GetValue<int>(), vector["status"]!.GetValue<string>()), row);

        Assert.Equal(vector["expectedBox"]!.GetValue<int>(), state.Box);
        Assert.Equal(vector["expectedStatus"]!.GetValue<string>(), state.Status);
        if (expectedDue is null) Assert.Equal(0, state.DueAt);
        else Assert.Equal(baseDue, state.DueAt);
    }

    [Fact]
    public void Withdraw_removes_only_that_record_and_falls_back_to_older_result()
    {
        var events = new[]
        {
            Event(1, "rec1", "q1", "correct", source: "review_due"),
            Event(2, "rec2", "q1", "wrong"),
            Event(3, "rec1", "q1", "skipped", eventType: "withdrawn"),
        };

        var state = ReviewProjection.Project(events)["q1"];
        Assert.Equal("rec2", state.RecordGid);
        Assert.Equal("wrong", state.LastOutcome);
    }

    [Fact]
    public void Standalone_manual_master_action_survives_other_record_withdrawal()
    {
        var events = new[]
        {
            Event(1, "r1", "q1", "wrong"),
            Event(2, "r1", "q1", "skipped", eventType: "withdrawn"),
            Event(3, "manual", "q1", "skipped", action: "master", eventType: "manual_override"),
        };

        var state = ReviewProjection.Project(events)["q1"];
        Assert.Equal("mastered", state.Status);
        Assert.Equal(0, state.DueAt);
        Assert.Equal("", state.LastOutcome);
    }

    [Fact]
    public void Account_seq_not_occurred_at_decides_the_latest_result()
    {
        var events = new[]
        {
            Event(2, "r", "q1", "correct", source: "review_due", occurredAt: 100),
            Event(1, "r", "q1", "wrong", source: "review_due", occurredAt: 9_999),
        };

        var state = ReviewProjection.Project(events)["q1"];
        Assert.Equal("correct", state.LastOutcome);
        Assert.Equal(1, state.Box);
    }

    [Fact]
    public void Suspended_result_does_not_resume_and_is_absent_from_weak_queue()
    {
        var events = new[]
        {
            Event(1, "r", "q1", "wrong", source: "review_due"),
            Event(2, "r", "q1", "skipped", action: "suspend"),
        };

        var state = ReviewProjection.Project(events)["q1"];
        Assert.Equal("suspended", state.Status);
        Assert.Empty(ReviewProjection.Queue(events, Array.Empty<string>(), "weak", Api.Now(), true));
        Assert.Single(ReviewProjection.Queue(events, Array.Empty<string>(), "suspended", Api.Now(), true));
    }

    [Fact]
    public void Weak_queue_respects_partial_preference_and_favorites_include_unseen_questions()
    {
        var events = new[]
        {
            Event(1, "r", "q-partial", "partial"),
            Event(2, "r", "q-wrong", "wrong"),
            Event(3, "r", "q-correct", "correct"),
        };

        var withPartial = ReviewProjection.Queue(events, Array.Empty<string>(), "weak", 10_000, true);
        Assert.Equal(new[] { "q-wrong", "q-partial" }.OrderBy(x => x), withPartial.Select(x => x.QuestionGid).OrderBy(x => x));

        var wrongOnly = ReviewProjection.Queue(events, Array.Empty<string>(), "weak", 10_000, false);
        Assert.Equal(new[] { "q-wrong" }, wrongOnly.Select(x => x.QuestionGid));

        var favorites = ReviewProjection.Queue(events, new[] { "q-fav" }, "favorite", 10_000, true);
        Assert.Equal("q-fav", favorites.Single().QuestionGid);
        Assert.Equal(0, favorites.Single().Box);
    }

    [Fact]
    public void Due_queue_uses_local_calendar_and_advanced_box()
    {
        var at = DateTimeOffset.Parse("2026-12-05T09:00:00+08:00").ToUnixTimeMilliseconds();
        var row = Event(1, "r", "q1", "correct", source: "review_due", occurredAt: at,
            timeZone: "Asia/Shanghai");
        var state = ReviewProjection.Project(new[] { row })["q1"];
        Assert.Equal(1, state.Box);
        Assert.Equal(DateTimeOffset.Parse("2026-12-07T09:00:00+08:00").ToUnixTimeMilliseconds(), state.DueAt);
        Assert.Single(ReviewProjection.Queue(new[] { row }, Array.Empty<string>(), "due",
            DateTimeOffset.Parse("2026-12-08T00:00:00+08:00").ToUnixTimeMilliseconds(), true));
    }
}
#endif
