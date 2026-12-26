using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>
/// M5-01: read-only projection over the account's single current recite source.
/// Never migrates, edits or falls back from an enabled workspace to its old document.
/// A stable spaceId is supplied by the trusted host (not by request payload).
/// </summary>
public static class StudyContrastContent
{
    private const string Marker = "对比辨析";
    private const string Legacy = "legacy";
    private const string Workspace = "workspace";

    public sealed record Member(string WordId, string SourceItemId, string Word, string Meaning,
        string Comparison, string Collocation, string? Example);
    public sealed record Group(string GroupGid, long ContentRev, string ContentHash, string Source,
        string Library, IReadOnlyList<string> Path, IReadOnlyList<Member> Members);
    public sealed record Catalog(string Source, long ContentRev, string Status, IReadOnlyList<Group> Groups,
        int UnmappedCount = 0);
    public sealed record WorkspaceInfo(string Id, string Kind, string Name, bool Archived);
    public sealed record FolderInfo(string Id, string WorkspaceId, string? ParentId, string Name);
    public sealed record LabelInfo(string Id, string WorkspaceId, string Name);
    public sealed record EntryInfo(string Id, string WorkspaceId, string DirectoryId, string Title,
        string Body, bool Hidden);
    public sealed record TagInfo(string ItemId, string TagId);
    public sealed record MigrationInfo(string Source, string TargetId);
    public sealed record ChoiceOption(string WordId, string Text);
    public sealed record ChoiceSnapshot(string GroupGid, long ContentRev, string ContentHash, string Source,
        string WordId, string Stem, IReadOnlyList<ChoiceOption> Options, string CorrectId, string Explanation);
    public sealed record SelfAssessmentSnapshot(string GroupGid, long ContentRev, string ContentHash, string Source,
        string WordId, string Word, Member Reveal, string Value);

    private sealed record Candidate(string GroupKey, string Library, string[] Path, Member Member);

    private static string Key(params string[] pieces) => JsonSerializer.Serialize(pieces);
    private static string Id(params string[] pieces)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(Key(pieces)))[..16];
        // Stable UUIDv8 (application-defined SHA-256 truncated identity), RFC4122 variant.
        bytes[6] = (byte)((bytes[6] & 0x0f) | 0x80);
        bytes[8] = (byte)((bytes[8] & 0x3f) | 0x80);
        return new Guid(bytes, bigEndian: true).ToString("D");
    }
    private static string String(JsonObject row, string key) =>
        row[key] is JsonValue value && value.TryGetValue<string>(out var text) ? text.Trim() : "";
    private static string SourceId(JsonObject row)
    {
        if (row["id"] is not JsonValue v) return "";
        if (v.TryGetValue<string>(out var id)) return id.Trim();
        if (v.TryGetValue<long>(out var number) && number > 0) return number.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return "";
    }

    private static string[]? LegacyPath(JsonObject row)
    {
        // A naked generic label has lost membership information. Do not guess the pair from
        // prose, or join all rows sharing "对比辨析". Keep all child segments and their order.
        var path = ReciteContent.NormalizeTag(String(row, "tag")).Split('·',
            StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var marker = Array.IndexOf(path, Marker);
        return marker >= 0 && marker < path.Length - 1 ? path : null;
    }

    private static Member ToMember(string id, string sourceItemId, string word, JsonObject row) =>
        new(id, sourceItemId, word, String(row, "meaning"), String(row, "comparison"),
            String(row, "collocation"), String(row, "example") is { Length: > 0 } example ? example : null);

    private static Catalog Complete(string source, long rev, IEnumerable<Candidate> candidates, int unmapped)
    {
        var groups = new List<Group>();
        foreach (var group in candidates.GroupBy(c => c.GroupKey, StringComparer.Ordinal).OrderBy(g => g.Key, StringComparer.Ordinal))
        {
            var first = group.First();
            var members = group.Select(x => x.Member).DistinctBy(x => x.WordId, StringComparer.Ordinal)
                .OrderBy(x => x.WordId, StringComparer.Ordinal).ToArray();
            if (members.Length < 2) continue;
            var hash = ContentVersioning.DocumentHash(JsonSerializer.Serialize(new { first.Library, first.Path, members },
                JsonSerializerOptions.Web));
            groups.Add(new(group.Key, rev, hash, source, first.Library, Array.AsReadOnly(first.Path),
                Array.AsReadOnly(members)));
        }
        return new(source, rev, groups.Count == 0 ? "empty" : "ready", groups.AsReadOnly(), unmapped);
    }

    /// <summary>
    /// Legacy grouping uses the actual library/source and full tag path. Built-in document
    /// IDs are generated by CSV order, so use complete row identity rather than mutable ordinal.
    /// For overrides (rev>0), retain their persistent row ID. Unmapped rows without a stable
    /// native ID must be resolved by the future explicit import/mapping step, not at read time.
    /// </summary>
    public static Catalog ProjectLegacy(string spaceId, string accountId, long contentRev, JsonObject document)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(spaceId);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        if (contentRev < 0) throw new ArgumentOutOfRangeException(nameof(contentRev));
        if (document["words"] is not JsonArray rows)
            return new(Legacy, contentRev, "unavailable", Array.Empty<Group>());

        var candidates = new List<Candidate>();
        var sourceRows = rows.OfType<JsonObject>().Where(row => row["deletedAt"] is null).ToArray();
        var duplicateIds = sourceRows.Select(SourceId).Where(id => id.Length > 0)
            .GroupBy(id => id, StringComparer.Ordinal).Where(g => g.Count() > 1)
            .Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
        var unmapped = 0;
        foreach (var row in sourceRows)
        {
            if (String(row, "category") is not ("word" or "实词")) continue;
            var path = LegacyPath(row);
            var word = String(row, "text");
            if (path is null || word.Length == 0 || String(row, "meaning").Length == 0) continue;
            var library = String(row, "source") is { Length: > 0 } source ? source : "words";
            var native = SourceId(row);
            if (contentRev > 0 && (native.Length == 0 || duplicateIds.Contains(native)))
            {
                unmapped++;
                continue;
            }
            // No ID-by-word guess: same spelling with another sense/source remains different.
            // CSV replacement changes identity when content changes, rather than accidentally
            // reassigning old results to the row that now occupies the old ordinal.
            var identity = contentRev == 0
                ? ContentVersioning.DocumentHash(JsonSerializer.Serialize(new
                {
                    library, path, word, Meaning = String(row, "meaning"),
                    Comparison = String(row, "comparison"), Collocation = String(row, "collocation"),
                    Example = String(row, "example"), Pinyin = String(row, "pinyin")
                }, JsonSerializerOptions.Web))
                : native;
            var groupKey = Id("contrast/group", spaceId, accountId, Legacy, library, "word", Key(path));
            var wordId = Id("contrast/word", spaceId, accountId, Legacy, identity);
            candidates.Add(new(groupKey, library, path, ToMember(wordId, identity, word, row)));
        }
        return Complete(Legacy, contentRev, candidates, unmapped);
    }

    /// <summary>Same stable word DTO used by the explicit group editor and inferred workspace groups.</summary>
    public static Member? ProjectWorkspaceMember(string spaceId, string accountId, EntryInfo entry)
    {
        var body = ParseBody(entry.Body);
        if (entry.Hidden || body is null || string.IsNullOrWhiteSpace(entry.Id) ||
            string.IsNullOrWhiteSpace(entry.Title) || String(body, "meaning").Length == 0 ||
            String(body, "category") is "idiom" or "成语") return null;
        return ToMember(Id("contrast/word", spaceId, accountId, Workspace, entry.WorkspaceId, entry.Id),
            entry.Id, entry.Title.Trim(), body);
    }
    private static JsonObject? ParseBody(string json)
    {
        try { return JsonNode.Parse(json) as JsonObject; }
        catch (JsonException) { return null; }
    }

    private static IEnumerable<string> Directories(EntryInfo entry, JsonObject body)
    {
        yield return entry.DirectoryId;
        if (body["additionalDirectoryIds"] is JsonArray additional)
            foreach (var value in additional.OfType<JsonValue>())
                if (value.TryGetValue<string>(out var id) && !string.IsNullOrWhiteSpace(id))
                    yield return id;
    }

    private static string[]? FolderPath(string? id, IReadOnlyDictionary<string, FolderInfo> folders)
    {
        var path = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        while (id is not null)
        {
            if (!seen.Add(id) || !folders.TryGetValue(id, out var folder) ||
                string.IsNullOrWhiteSpace(folder.Name)) return null;
            path.Add(folder.Name.Trim());
            id = folder.ParentId;
        }
        path.Reverse();
        var marker = path.IndexOf(Marker);
        return marker >= 0 && marker < path.Count - 1 ? path.ToArray() : null;
    }

    /// <summary>
    /// Current workspace entries/folders/label assignments are authoritative. Explicit
    /// nested folders beneath 对比辨析 define group IDs by folder ID. Migrated word rows
    /// may retain their original complete tag path only while all those labels remain
    /// assigned in the workspace. Removed labels are never reconstructed from old documents.
    /// </summary>
    public static Catalog ProjectWorkspace(string spaceId, string accountId, long contentRev,
        IEnumerable<WorkspaceInfo> workspaces, IEnumerable<FolderInfo> folders, IEnumerable<LabelInfo> labels,
        IEnumerable<EntryInfo> entries, IEnumerable<TagInfo> tags, IEnumerable<MigrationInfo> migrations)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(spaceId);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        if (contentRev < 0) throw new ArgumentOutOfRangeException(nameof(contentRev));
        var candidates = new List<Candidate>();
        var folderLookup = folders.ToLookup(f => f.WorkspaceId);
        var labelLookup = labels.ToLookup(f => f.WorkspaceId);
        var itemLookup = entries.ToLookup(e => e.WorkspaceId);
        var tagLookup = tags.ToLookup(t => t.ItemId, t => t.TagId);
        var legacyIds = migrations.Where(m => m.Source.StartsWith("words/", StringComparison.Ordinal))
            .Select(m => m.TargetId).ToHashSet(StringComparer.Ordinal);
        foreach (var space in workspaces.Where(s => !s.Archived && s.Kind == "words"))
        {
            var members = folderLookup[space.Id].ToDictionary(f => f.Id, StringComparer.Ordinal);
            var tagNames = labelLookup[space.Id].ToDictionary(t => t.Id, t => t.Name, StringComparer.Ordinal);
            foreach (var entry in itemLookup[space.Id].Where(e => !e.Hidden && !string.IsNullOrWhiteSpace(e.Id)))
            {
                var body = ParseBody(entry.Body);
                if (body is null || String(body, "meaning").Length == 0 || entry.Title.Trim().Length == 0) continue;
                // An explicit idiom is not a 实词 even if mistakenly assigned a matching tag.
                if (String(body, "category") is "idiom" or "成语") continue;
                var word = entry.Title.Trim();
                var member = ToMember(Id("contrast/word", spaceId, accountId, Workspace, space.Id, entry.Id),
                    entry.Id, word, body);
                var explicitGroup = false;
                foreach (var id in Directories(entry, body).Distinct(StringComparer.Ordinal))
                {
                    var path = FolderPath(id, members);
                    if (path is null) continue;
                    explicitGroup = true;
                    candidates.Add(new(Id("contrast/group", spaceId, accountId, Workspace, space.Id, "folder", id),
                        space.Name, path, member));
                }
                if (explicitGroup || !legacyIds.Contains(entry.Id)) continue;
                var legacyPath = LegacyPath(body);
                if (legacyPath is null) continue;
                var assigned = tagLookup[entry.Id].Where(tagNames.ContainsKey).Select(t => tagNames[t])
                    .ToHashSet(StringComparer.Ordinal);
                if (!legacyPath.All(assigned.Contains)) continue;
                var legacyLibrary = String(body, "source") is { Length: > 0 } source ? source : "words";
                candidates.Add(new(Id("contrast/group", spaceId, accountId, Workspace,
                    space.Id, "migrated", legacyLibrary, Key(legacyPath)), legacyLibrary, legacyPath, member));
            }
        }
        return Complete(Workspace, contentRev, candidates, 0);
    }

    /// <summary>Future learning-only endpoint may call this after authenticating the account.</summary>
    public static async Task<Catalog> ReadCurrentAsync(QBankDbContext db, string spaceId, string accountId,
        CancellationToken cancellation = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(spaceId);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, cancellation);
        var exists = db.Database.IsSqlite()
            ? "SELECT count(*) AS \"Value\" FROM sqlite_master WHERE type='table' AND name='recite_migrations'"
            : "SELECT count(*) AS \"Value\" FROM pg_catalog.pg_class WHERE oid=to_regclass('recite_migrations')";
        var migrated = await db.Database.SqlQueryRaw<long>(exists).SingleAsync(cancellation) > 0 &&
            await db.Database.SqlQuery<int>($"SELECT 1 AS \"Value\" FROM recite_migrations WHERE account_id={accountId} AND source='v2'")
                .AnyAsync(cancellation);
        if (!migrated)
        {
            var document = await db.ReciteDocs.AsNoTracking()
                .SingleOrDefaultAsync(d => d.AccountId == accountId && d.Subject == ReciteContent.SubjectWords,
                    cancellation);
            var payload = document is null || document.DeletedAt > 0
                ? ReciteContent.ReadOnlyDefault(ReciteContent.SubjectWords)
                : ParseBody(document.PayloadJson);
            var rev = document is null || document.DeletedAt > 0 ? 0 : document.Rev;
            var result = payload is null ? new Catalog(Legacy, rev, "unavailable", Array.Empty<Group>())
                : ProjectLegacy(spaceId, accountId, rev, payload);
            await tx.CommitAsync(cancellation);
            return result;
        }

        var cursor = await db.Database.SqlQuery<long>($"""
            SELECT COALESCE(MAX(seq),0) AS "Value" FROM recite_changes WHERE account_id={accountId}
            """).SingleAsync(cancellation);
        var spaces = await db.Database.SqlQuery<WorkspaceInfo>($"""
            SELECT w.id AS "Id",w.kind AS "Kind",w.name AS "Name",
              COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=w.account_id
                AND c.entity_id=w.id AND c.operation IN ('archive','restore') ORDER BY seq DESC LIMIT 1),'')='archive' AS "Archived"
            FROM recite_workspaces w WHERE w.account_id={accountId} AND w.kind='words'
            """).ToListAsync(cancellation);
        var workspaceIds = spaces.Where(s => !s.Archived).Select(s => s.Id).ToHashSet(StringComparer.Ordinal);
        var directories = await db.Database.SqlQuery<FolderInfo>($"""
            SELECT d.id AS "Id",d.workspace_id AS "WorkspaceId",d.parent_id AS "ParentId",d.name AS "Name"
            FROM recite_directories d JOIN recite_workspaces w ON w.account_id=d.account_id AND w.id=d.workspace_id
            WHERE d.account_id={accountId} AND w.kind='words'
            """).ToListAsync(cancellation);
        var labels = await db.Database.SqlQuery<LabelInfo>($"""
            SELECT t.id AS "Id",t.workspace_id AS "WorkspaceId",t.name AS "Name"
            FROM recite_tags t JOIN recite_workspaces w ON w.account_id=t.account_id AND w.id=t.workspace_id
            WHERE t.account_id={accountId} AND w.kind='words'
            """).ToListAsync(cancellation);
        var rows = await db.Database.SqlQuery<EntryInfo>($"""
            SELECT i.id AS "Id",i.workspace_id AS "WorkspaceId",i.directory_id AS "DirectoryId",i.title AS "Title",i.body_json AS "Body",
              COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=i.account_id
                AND c.entity_id=i.id AND c.operation IN ('hide','show') ORDER BY seq DESC LIMIT 1),'')='hide' AS "Hidden"
            FROM recite_items i JOIN recite_workspaces w ON w.account_id=i.account_id AND w.id=i.workspace_id
            WHERE i.account_id={accountId} AND w.kind='words'
            """).ToListAsync(cancellation);
        var tags = await db.Database.SqlQuery<TagInfo>($"""
            SELECT t.item_id AS "ItemId",t.tag_id AS "TagId"
            FROM recite_item_tags t JOIN recite_workspaces w ON w.account_id=t.account_id AND w.id=t.workspace_id
            WHERE t.account_id={accountId} AND w.kind='words'
            """).ToListAsync(cancellation);
        var migrations = await db.Database.SqlQuery<MigrationInfo>($"""
            SELECT source AS "Source",target_id AS "TargetId" FROM recite_migrations WHERE account_id={accountId}
            AND source LIKE 'words/%'
            """).ToListAsync(cancellation);

        var projection = ProjectWorkspace(spaceId, accountId, cursor, spaces, directories, labels,
            rows.Where(r => workspaceIds.Contains(r.WorkspaceId)), tags, migrations);
        await tx.CommitAsync(cancellation);
        return projection;
    }

    /// <summary>Only an explicitly human-confirmed question can become an objective snapshot.</summary>
    public static ChoiceSnapshot FreezeChoice(Group group, string stem, IReadOnlyList<string> optionIds,
        string correctId, string explanation, bool confirmed)
    {
        if (!confirmed) throw new ArgumentException("选词题须人工确认唯一答案", nameof(confirmed));
        if (string.IsNullOrWhiteSpace(stem) || optionIds.Count < 2 ||
            optionIds.Distinct(StringComparer.Ordinal).Count() != optionIds.Count || !optionIds.Contains(correctId))
            throw new ArgumentException("无效选词题");
        var map = group.Members.ToDictionary(member => member.WordId, StringComparer.Ordinal);
        if (optionIds.Any(id => !map.ContainsKey(id))) throw new ArgumentException("词不属于当前词组");
        var options = optionIds.Select(id => new ChoiceOption(id, map[id].Word)).ToArray();
        if (options.Select(o => o.Text).Distinct(StringComparer.Ordinal).Count() != options.Length ||
            stem.Contains(map[correctId].Word, StringComparison.Ordinal))
            throw new ArgumentException("选项重复或题干泄露答案");
        return new(group.GroupGid, group.ContentRev, group.ContentHash, group.Source,
            correctId, stem, Array.AsReadOnly(options), correctId, explanation);
    }

    public static SelfAssessmentSnapshot FreezeSelfAssessment(Group group, string wordId, string value)
    {
        if (value is not ("known" or "unsure")) throw new ArgumentException("需要主动自评", nameof(value));
        var member = group.Members.SingleOrDefault(m => m.WordId == wordId)
            ?? throw new ArgumentException("词不属于当前词组", nameof(wordId));
        return new(group.GroupGid, group.ContentRev, group.ContentHash, group.Source,
            member.WordId, member.Word, member, value);
    }
}
