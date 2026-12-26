using System.Text;
using System.Text.Json;

namespace QBank.Server.Contracts;

/// <summary>
/// M4 wire validation only. No capability is advertised and no persistence or grading is
/// performed here. Callers must supply an account-authorized parent record snapshot before
/// accepting a new result; results must be stored immutably under a unique (account,recordGid).
/// </summary>
public static class StudyPaceContract
{
    public const string ProfileEntity = "pace_profile";
    public const string ResultEntity = "pace_result";
    public const int SchemaVersion = 1;
    public const int MaxItems = 1000;
    public const int MaxIdentifierLength = 160;
    private const long MaxSafeInteger = 9_007_199_254_740_991;
    private const long MaxUtcMillis = 253_402_300_799_999;

    /// <summary>Wire field validation; unknown extensions are not changed. No answer content is returned.</summary>
    public static string? Validate(string entity, string? gid, JsonElement payload)
    {
        if (entity is not (ProfileEntity or ResultEntity)) return "entity";
        if (!StudySessionContract.IsGid(gid)) return "gid";
        if (!Object(payload) || Encoding.UTF8.GetByteCount(payload.GetRawText()) > 1024 * 1024 || !UniqueFields(payload))
            return "payload";
        if (!Integer(payload, "schemaVersion", SchemaVersion, SchemaVersion, out _)) return "schemaVersion";
        if (payload.TryGetProperty("deletedAt", out var deleted))
            return Integer(deleted, 1, MaxUtcMillis, out _) && payload.EnumerateObject().Count() == 2
                ? null : "deletedAt";

        if (entity == ProfileEntity) return ValidateProfile(payload);
        if (!Text(payload, "recordGid", out var recordGid)) return "recordGid";
        // A new result has its own stable UUID; the parent identifier may be a Web string.
        if (Guid.TryParseExact(recordGid, "D", out var recordId) && recordId == Guid.Parse(gid!)) return "gid";

        if (!payload.TryGetProperty("profileSnapshot", out var snapshot) || !Object(snapshot))
            return "profileSnapshot";
        if (ValidateProfile(snapshot) is { } invalid) return "profileSnapshot." + invalid;
        // Manual grouping has no source template. When a source is included, keep the original identity/version.
        var hasProfileGid = snapshot.TryGetProperty("profileGid", out var profileGid);
        var hasProfileRev = snapshot.TryGetProperty("profileRev", out var profileRev);
        if (hasProfileGid != hasProfileRev ||
            (hasProfileGid && (profileGid.ValueKind != JsonValueKind.String ||
                !StudySessionContract.IsGid(profileGid.GetString()) || !Integer(profileRev, 1, int.MaxValue, out _))))
            return "profileSnapshot.profileGid";

        var sections = snapshot.GetProperty("sections").EnumerateArray()
            .Select(s => s.GetProperty("key").GetString()!).ToHashSet(StringComparer.Ordinal);
        if (!Array(payload, "questionMap", out var questionMap)) return "questionMap";
        var mapped = new Dictionary<int, string>();
        var usedSections = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in questionMap.EnumerateArray())
        {
            if (!Object(item)) return "questionMap";
            if (!Integer(item, "position", 0, questionMap.GetArrayLength() - 1, out var position) ||
                mapped.ContainsKey((int)position)) return "questionMap.position";
            if (!Text(item, "questionGid", out var questionGid)) return "questionMap.questionGid";
            if (!Text(item, "sectionKey", out var sectionKey) || !sections.Contains(sectionKey))
                return "questionMap.sectionKey";
            mapped.Add((int)position, questionGid);
            usedSections.Add(sectionKey);
        }
        // Distinct positions in [0,N) imply contiguous coverage. An empty module is never permitted.
        if (!usedSections.SetEquals(sections)) return "questionMap.sectionKey";
        if (!Array(payload, "itemTimes", out var itemTimes) || itemTimes.GetArrayLength() != mapped.Count)
            return "itemTimes";

        if (!NullableDuration(payload, "activeMs", out var activeMs)) return "activeMs";
        if (!NullableDuration(payload, "navigationMs", out var navigationMs)) return "navigationMs";
        long known = navigationMs ?? 0;
        bool allKnown = navigationMs.HasValue;
        var timedPositions = new HashSet<int>();
        foreach (var item in itemTimes.EnumerateArray())
        {
            if (!Object(item)) return "itemTimes";
            if (!Integer(item, "position", 0, mapped.Count - 1, out var position) ||
                !timedPositions.Add((int)position)) return "itemTimes.position";
            if (!Text(item, "questionGid", out var questionGid) || mapped[(int)position] != questionGid)
                return "itemTimes.questionGid";
            if (!NullableDuration(item, "durationMs", out var duration)) return "itemTimes.durationMs";
            if (duration.HasValue)
            {
                if (known > MaxSafeInteger - duration.Value) return "activeMs";
                known += duration.Value;
            }
            else allKnown = false;
        }

        // New complete results conserve all milliseconds. A historical partial result may have a
        // known total but unknown item detail; the total cannot undercut known contributions.
        // Do not distribute the difference across unknown questions.
        if (allKnown ? activeMs != known : activeMs.HasValue && activeMs.Value < known)
            return "activeMs";
        return null;
    }

    /// <summary>
    /// Pure parent linkage preflight. Parent must be the exact submitted record in the authenticated
    /// account, with the frozen final question order. Never trust owner or parent data from the payload.
    /// A tombstone uses the existing stored relationship, not this creation path.
    /// </summary>
    public static string? ValidateResultAgainstParent(string gid, JsonElement payload, string accountId, ParentRecord? parent)
    {
        if (Validate(ResultEntity, gid, payload) is { } invalid) return invalid;
        if (payload.TryGetProperty("deletedAt", out _) || parent is null ||
            parent.Deleted || parent.AccountId != accountId || string.IsNullOrWhiteSpace(accountId) ||
            parent.RecordGid != payload.GetProperty("recordGid").GetString() ||
            parent.Status != SessionContract.RecordStatusDone || parent.SubmittedAt <= 0)
            return "recordGid";
        var map = payload.GetProperty("questionMap");
        if (parent.Items.Count != map.GetArrayLength()) return "questionMap";
        var expected = new Dictionary<int, string>();
        foreach (var item in parent.Items)
            if (item.Position < 0 || item.Position >= parent.Items.Count || string.IsNullOrWhiteSpace(item.QuestionGid) ||
                !expected.TryAdd(item.Position, item.QuestionGid)) return "questionMap";
        foreach (var item in map.EnumerateArray())
        {
            Integer(item, "position", 0, map.GetArrayLength() - 1, out var position);
            if (expected[(int)position] != item.GetProperty("questionGid").GetString()) return "questionMap.questionGid";
        }
        if (parent.ExamBudgetSec is { } examBudget)
        {
            long total = 0;
            foreach (var section in payload.GetProperty("profileSnapshot").GetProperty("sections").EnumerateArray())
            {
                Integer(section, "budgetSec", 1, int.MaxValue, out var budget);
                total += budget;
            }
            if (examBudget <= 0 || total > examBudget) return "profileSnapshot.sections.budgetSec";
        }
        return null;
    }

    /// <summary>Derived report timings. A module with an unknown item stays unknown, rather than zero.</summary>
    public static IReadOnlyDictionary<string, long?> SectionTotals(JsonElement validResult)
    {
        var totals = validResult.GetProperty("profileSnapshot").GetProperty("sections").EnumerateArray()
            .ToDictionary(s => s.GetProperty("key").GetString()!, _ => (long?)0, StringComparer.Ordinal);
        var map = validResult.GetProperty("questionMap").EnumerateArray().ToDictionary(
            p => { Integer(p, "position", 0, int.MaxValue, out var pos); return (int)pos; },
            p => p.GetProperty("sectionKey").GetString()!);
        foreach (var item in validResult.GetProperty("itemTimes").EnumerateArray())
        {
            Integer(item, "position", 0, int.MaxValue, out var pos);
            NullableDuration(item, "durationMs", out var duration);
            var key = map[(int)pos];
            // Nullable addition preserves unknown information; no averaging is allowed.
            totals[key] += duration;
        }
        return totals;
    }

    /// <summary>Exact rational comparison. Equality with a target is not overtime.</summary>
    public static bool? IsOverTarget(long? durationMs, int budgetSec, int questionCount)
    {
        if (!durationMs.HasValue || durationMs.Value < 0 || durationMs.Value > MaxSafeInteger ||
            budgetSec <= 0 || questionCount <= 0 || questionCount > MaxItems) return null;
        return (decimal)durationMs.Value * questionCount > (decimal)budgetSec * 1000;
    }

    /// <summary>Computed once per edge; if crossing both thresholds at once, report only zero.</summary>
    public static (string? Alarm, bool WarningSeen, bool ZeroSeen) Warning(
        long previousRemainingMs, long remainingMs, int budgetSec, int warningSec, bool warningSeen, bool zeroSeen)
    {
        if (budgetSec <= 0 || warningSec < 0 || zeroSeen) return (null, warningSeen, zeroSeen);
        if (previousRemainingMs > 0 && remainingMs <= 0) return ("zero", true, true);
        var threshold = (long)warningSec * 1000;
        if (!warningSeen && warningSec > 0 && warningSec < budgetSec &&
            previousRemainingMs > threshold && remainingMs <= threshold && remainingMs > 0)
            return ("warning", true, false);
        return (null, warningSeen, zeroSeen);
    }

    private static string? ValidateProfile(JsonElement profile)
    {
        if (profile.TryGetProperty("deletedAt", out _)) return "deletedAt";
        if (!Integer(profile, "schemaVersion", SchemaVersion, SchemaVersion, out _)) return "schemaVersion";
        if (!Text(profile, "name", out _)) return "name";
        // Equal/larger than a module budget is allowed (that module has no pre-warning).
        if (!Integer(profile, "warningSec", 0, int.MaxValue, out _)) return "warningSec";
        if (!Array(profile, "sections", out var sections)) return "sections";
        var keys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var section in sections.EnumerateArray())
        {
            if (!Object(section)) return "sections";
            if (!Text(section, "key", out var key) || !keys.Add(key)) return "sections.key";
            if (!Text(section, "name", out _)) return "sections.name";
            if (!Integer(section, "budgetSec", 1, int.MaxValue, out _)) return "sections.budgetSec";
        }
        return null;
    }

    private static bool Object(JsonElement value) => value.ValueKind == JsonValueKind.Object;
    private static bool Text(JsonElement element, string field, out string value)
    {
        value = "";
        if (!element.TryGetProperty(field, out var raw) || raw.ValueKind != JsonValueKind.String ||
            raw.GetString() is not { Length: > 0 } text || text.Length > MaxIdentifierLength ||
            string.IsNullOrWhiteSpace(text)) return false;
        value = text;
        return true;
    }

    private static bool Integer(JsonElement element, string field, long min, long max, out long number)
    {
        number = 0;
        return element.TryGetProperty(field, out var raw) && Integer(raw, min, max, out number);
    }

    // Mathematical integers (e.g. 1.0 or 1e3) are accepted like study-v1.
    private static bool Integer(JsonElement raw, long min, long max, out long number)
    {
        number = 0;
        if (raw.ValueKind != JsonValueKind.Number || !raw.TryGetDecimal(out var value) ||
            value != decimal.Truncate(value) || value < min || value > max) return false;
        number = (long)value;
        return true;
    }

    private static bool NullableDuration(JsonElement element, string field, out long? number)
    {
        number = null;
        if (!element.TryGetProperty(field, out var raw)) return false;
        if (raw.ValueKind == JsonValueKind.Null) return true;
        if (!Integer(raw, 0, MaxSafeInteger, out var value)) return false;
        number = value;
        return true;
    }

    private static bool Array(JsonElement element, string field, out JsonElement array) =>
        element.TryGetProperty(field, out array) && array.ValueKind == JsonValueKind.Array &&
        array.GetArrayLength() is >= 1 and <= MaxItems;

    private static bool UniqueFields(JsonElement value)
    {
        if (Object(value))
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            return value.EnumerateObject().All(p => names.Add(p.Name) && UniqueFields(p.Value));
        }
        return value.ValueKind != JsonValueKind.Array || value.EnumerateArray().All(UniqueFields);
    }

    public sealed record ParentItem(int Position, string QuestionGid);
    public sealed record ParentRecord(string AccountId, string RecordGid, string Status, long SubmittedAt,
        bool Deleted, IReadOnlyList<ParentItem> Items, int? ExamBudgetSec = null);
}
