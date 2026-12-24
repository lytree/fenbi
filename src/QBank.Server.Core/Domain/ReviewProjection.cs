using System.Text.Json;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

/// <summary>与 Android / Web 同口径的复习投影：只重放事件，不依赖上一次的派生状态。</summary>
public static class ReviewProjection
{
    public static readonly int[] Intervals = { 1, 2, 4, 7, 15, 30 };

    public sealed record State(
        string QuestionGid,
        int Box,
        long DueAt,
        string Status,
        string LastOutcome,
        long LastReviewedAt,
        string RecordGid,
        string SourceType);

    private static readonly State Blank = new("", 0, 0, "active", "", 0, "", "");

    /// <summary>按 accountSeq（同序号按事件 id）重放；被 withdraw 的 record+question 结果整体剔除。</summary>
    public static Dictionary<string, State> Project(IEnumerable<ReviewEventRow> events)
    {
        var list = events.OrderBy(e => e.AccountSeq).ThenBy(e => e.Id).ToList();
        var withdrawn = new HashSet<string>(
            list.Where(e => e.EventType == "withdrawn")
                .Select(e => Pair(e.RecordGid, e.QuestionGid)));
        return ProjectOrdered(list, withdrawn);
    }

    /// <summary>
    /// 数据库已按 AccountSeq、Id 排序时的流式投影。撤回键由调用方先单独读取，
    /// 因而无需把全部事件（包括 PayloadJson）保留在 List 中。
    /// </summary>
    public static Dictionary<string, State> ProjectOrdered(
        IEnumerable<ReviewEventRow> orderedEvents,
        ISet<string> withdrawn)
    {
        var states = new Dictionary<string, State>(StringComparer.Ordinal);
        foreach (var row in orderedEvents) Replay(states, row, withdrawn);
        return states;
    }

    /// <summary>EF Core 异步流式读取版本；调用方保证事件已按 AccountSeq、Id 排序。</summary>
    public static async Task<Dictionary<string, State>> ProjectOrderedAsync(
        IAsyncEnumerable<ReviewEventRow> orderedEvents,
        ISet<string> withdrawn,
        CancellationToken cancellationToken = default)
    {
        var states = new Dictionary<string, State>(StringComparer.Ordinal);
        await foreach (var row in orderedEvents.WithCancellation(cancellationToken))
            Replay(states, row, withdrawn);
        return states;
    }

    private static void Replay(Dictionary<string, State> states, ReviewEventRow row, ISet<string> withdrawn)
    {
        if (row.EventType == "withdrawn") return;
        // 删除来源记录时，该 record+question 的结果与挂载的手动动作一起撤回。
        if (withdrawn.Contains(Pair(row.RecordGid, row.QuestionGid))) return;
        if (row.QuestionGid.Length == 0) return;
        var current = states.TryGetValue(row.QuestionGid, out var existing)
            ? existing
            : Blank with { QuestionGid = row.QuestionGid };
        states[row.QuestionGid] = ApplyEvent(current, row);
    }

    /// <summary>撤回集合只需要两个短字符串，不必把撤回事件的完整 JSON 读入内存。</summary>
    public static string WithdrawalKey(string recordGid, string questionGid) => Pair(recordGid, questionGid);

    private static string Pair(string recordGid, string questionGid) => $"{recordGid}\u0000{questionGid}";

    private static string ReadAction(ReviewEventRow row, out string source, out string timeZone)
    {
        var action = row.EventType == "manual_override" ? "manual_fuzzy" : "result";
        source = "paper";
        timeZone = "";
        if (string.IsNullOrWhiteSpace(row.PayloadJson)) return action;
        try
        {
            using var doc = JsonDocument.Parse(row.PayloadJson);
            var root = doc.RootElement;
            if (root.TryGetProperty("action", out var actionNode) && actionNode.ValueKind == JsonValueKind.String)
            {
                action = actionNode.GetString() ?? action;
            }

            if (root.TryGetProperty("source", out var sourceNode) && sourceNode.ValueKind == JsonValueKind.String)
            {
                source = sourceNode.GetString() ?? source;
            }

            if (root.TryGetProperty("timeZone", out var zoneNode) && zoneNode.ValueKind == JsonValueKind.String)
            {
                timeZone = zoneNode.GetString() ?? "";
            }
        }
        catch (JsonException)
        {
            // 坏 payload 不影响结构字段的投影。
        }

        return action;
    }

    public static State ApplyEvent(State state, ReviewEventRow row)
    {
        var action = ReadAction(row, out var source, out var timeZone);
        var status = state.Status;
        long? dueAt = null;
        if (action == "suspend") status = "suspended";
        else if (action is "resume" or "restore") status = "active";
        else if (action == "master")
        {
            status = "mastered";
            dueAt = 0;
        }

        if (action is "skip_today" or "suspend" or "resume" or "master" or "restore")
        {
            return state with { Status = status, DueAt = dueAt ?? state.DueAt };
        }
        if (string.IsNullOrEmpty(row.Outcome)) return state with { Status = status };

        var next = state with
        {
            Status = status,
            LastReviewedAt = row.OccurredAt,
            RecordGid = row.RecordGid,
            SourceType = source,
        };

        if (row.Outcome == "wrong" || action == "manual_fuzzy")
        {
            return next with
            {
                Box = 0,
                DueAt = DueAfterDays(row.OccurredAt, Intervals[0], timeZone),
                LastOutcome = "wrong",
            };
        }

        if (row.Outcome == "partial")
        {
            var box = Math.Max(0, state.Box - 1);
            return next with
            {
                Box = box,
                DueAt = DueAfterDays(row.OccurredAt, Intervals[box], timeZone),
                LastOutcome = "partial",
            };
        }

        if (row.Outcome != "correct") return next with { Status = status };

        if (source == "review_due")
        {
            if (state.Box >= Intervals.Length - 1)
            {
                return next with
                {
                    Box = Intervals.Length - 1,
                    DueAt = 0,
                    Status = status == "suspended" ? "suspended" : "mastered",
                    LastOutcome = "correct",
                };
            }

            var box = state.Box + 1;
            return next with
            {
                Box = box,
                DueAt = DueAfterDays(row.OccurredAt, Intervals[box], timeZone),
                LastOutcome = "correct",
            };
        }

        // 普通试卷答对只记录最近结果，不推进阶梯。
        return next with { LastOutcome = "correct" };
    }

    /// <summary>按事件发生时区加天；时区缺失时用 UTC，跨 DST 保持墙体时间。</summary>
    public static long DueAfterDays(long atMillis, int days, string timeZone)
    {
        var zone = ResolveZone(timeZone);
        var utc = DateTimeOffset.FromUnixTimeMilliseconds(atMillis).UtcDateTime;
        var local = TimeZoneInfo.ConvertTimeFromUtc(utc, zone);
        var next = local.AddDays(days);
        var offset = zone.GetUtcOffset(next);
        return new DateTimeOffset(next, offset).ToUnixTimeMilliseconds();
    }

    private static TimeZoneInfo ResolveZone(string timeZone)
    {
        if (string.IsNullOrWhiteSpace(timeZone)) return TimeZoneInfo.Utc;
        try
        {
            return TimeZoneInfo.FindSystemTimeZoneById(timeZone);
        }
        catch (TimeZoneNotFoundException)
        {
            return TimeZoneInfo.Utc;
        }
        catch (InvalidTimeZoneException)
        {
            return TimeZoneInfo.Utc;
        }
    }

    public static List<State> Queue(
        IEnumerable<ReviewEventRow> events,
        IEnumerable<string> favorites,
        string view,
        long now,
        bool includePartial) =>
        QueueStates(Project(events), favorites, view, now, includePartial);

    public static List<State> QueueStates(
        IReadOnlyDictionary<string, State> states,
        IEnumerable<string> favorites,
        string view,
        long now,
        bool includePartial)
    {
        if (view == "favorite")
        {
            return favorites
                .Distinct(StringComparer.Ordinal)
                .Where(g => g.Length > 0)
                .Select(g => states.TryGetValue(g, out var s) ? s : Blank with { QuestionGid = g })
                .ToList();
        }

        var rows = states.Values.Where(s => view switch
        {
            "due" => s.Status == "active" && s.DueAt > 0 && s.DueAt <= now,
            "weak" => s.Status == "active"
                && (s.LastOutcome == "wrong" || (includePartial && s.LastOutcome == "partial")),
            "mastered" => s.Status == "mastered",
            "suspended" => s.Status == "suspended",
            _ => false,
        });
        return (view == "due"
            ? rows.OrderBy(s => s.DueAt).ThenByDescending(s => s.LastReviewedAt)
            : rows.OrderByDescending(s => s.LastReviewedAt).ThenBy(s => s.QuestionGid, StringComparer.Ordinal))
            .ToList();
    }
}
