using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace QBank.Server.Domain;

/// <summary>
/// 学习内容版本：paper.Rev 是整卷编辑并发版本，ContentRev 是题目/卷面配置的聚合版本。
/// 题目实体的新增、修改、删除由 DbContext 统一推进，避免各写入口漏更；绕过 ChangeTracker
/// 的 ExecuteDelete/ExecuteUpdate 必须在同一事务里显式调用 TouchPapersAsync。
/// </summary>
public static class ContentVersioning
{
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<QBankDbContext, VersionScope> Scopes = new();

    private sealed class VersionScope
    {
        public Guid? TransactionId { get; set; }
        public HashSet<string> Papers { get; } = new(StringComparer.Ordinal);
        public HashSet<string> Sets { get; } = new(StringComparer.Ordinal);
        public HashSet<string> Libraries { get; } = new(StringComparer.Ordinal);
    }

    internal static void SaveCompleted(QBankDbContext db)
    {
        // 显式事务可能分多次 SaveChanges（先写题再汇总分值），整个业务批次只推进一次；
        // 无显式事务时每次 SaveChanges 是独立工作单元，不能把下一次修改误判为重复。
        if (db.Database.CurrentTransaction is null) Scopes.Remove(db);
    }

    /// <summary>完整学习内容指纹；不包含 rev/updatedAt，也不包含编辑并发字段。</summary>
    public static string PaperHash(Paper paper, IEnumerable<Question> questions)
    {
        var canonical = new
        {
            paper.Gid,
            paper.SetGid,
            paper.Name,
            paper.Description,
            paper.Mode,
            paper.DurationMin,
            paper.TotalScore,
            paper.Profile,
            paper.ConfigJson,
            paper.SourceKind,
            paper.ExamYear,
            paper.ExamRegion,
            Questions = questions
                .OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal)
                .Select(q => new
                {
                    q.Gid,
                    q.Position,
                    q.Type,
                    q.Stem,
                    q.Material,
                    Options = CanonicalJson(q.OptionsJson),
                    q.Answer,
                    q.Analysis,
                    q.Knowledge,
                    q.Difficulty,
                    q.Region,
                    q.Subject,
                    q.Source,
                    q.Year,
                    q.Score,
                    q.Keywords,
                    q.OptionLayout,
                    Response = CanonicalJson(q.ResponseJson),
                    Grading = CanonicalJson(q.GradingJson),
                    q.Disabled,
                }),
        };
        return Sha256(JsonSerializer.Serialize(canonical, JsonSerializerOptions.Web));
    }

    public static string DocumentHash(string payloadJson) => Sha256(CanonicalJson(payloadJson));

    public static string DocumentHash(System.Text.Json.Nodes.JsonObject payload) =>
        DocumentHash(payload.ToJsonString());

    public static string Sha256(string text) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    /// <summary>
    /// 把选项/评分 JSON 规范化后再哈希：对象键排序、空白忽略，保证三端同一内容得到同一指纹；
    /// 坏的旧 JSON 按原文处理，不阻断详情。
    /// </summary>
    private static string CanonicalJson(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        try
        {
            return Canonicalize(System.Text.Json.Nodes.JsonNode.Parse(raw));
        }
        catch (JsonException)
        {
            return raw;
        }
    }

    private static string Canonicalize(System.Text.Json.Nodes.JsonNode? node) => node switch
    {
        null => "null",
        System.Text.Json.Nodes.JsonObject obj =>
            "{" + string.Join(",", obj.OrderBy(kv => kv.Key, StringComparer.Ordinal)
                .Select(kv => JsonSerializer.Serialize(kv.Key) + ":" + Canonicalize(kv.Value))) + "}",
        System.Text.Json.Nodes.JsonArray array =>
            "[" + string.Join(",", array.Select(Canonicalize)) + "]",
        _ => node.ToJsonString(),
    };

    public static void Touch(Paper paper, long now)
    {
        paper.ContentRev = checked(paper.ContentRev + 1);
        // 同一毫秒内连续写入也保持严格递增，便于旧客户端比较 updatedAt。
        paper.UpdatedAt = Math.Max(now, paper.UpdatedAt + 1);
    }

    public static void TouchSet(PaperSet set, long now)
    {
        set.ContentRev = checked(set.ContentRev + 1);
        set.UpdatedAt = Math.Max(now, set.UpdatedAt + 1);
    }

    public static void TouchLibrary(Library library, long now)
    {
        library.ContentRev = checked(library.ContentRev + 1);
        library.UpdatedAt = Math.Max(now, library.UpdatedAt + 1);
    }

    /// <summary>EF Core 保存前调用；同一批次同一卷只推进一次。</summary>
    public static async Task ProcessTrackedChangesAsync(QBankDbContext db, long now,
        CancellationToken cancellationToken = default)
    {
        var entries = db.ChangeTracker.Entries().ToList();
        if (entries.Count == 0) return;
        var scope = Scopes.GetOrCreateValue(db);
        var transactionId = db.Database.CurrentTransaction?.TransactionId;
        if (scope.TransactionId != transactionId)
        {
            scope.TransactionId = transactionId;
            scope.Papers.Clear();
            scope.Sets.Clear();
            scope.Libraries.Clear();
        }
        var paperStates = new Dictionary<string, Paper?>(StringComparer.Ordinal);
        var setStates = new Dictionary<string, PaperSet?>(StringComparer.Ordinal);
        var libraryStates = new Dictionary<string, Library?>(StringComparer.Ordinal);
        var questionWrites = new List<(string PaperGid, string Gid)>();

        foreach (var entry in entries)
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified or EntityState.Deleted)) continue;
            switch (entry.Entity)
            {
                case Question question:
                    var paperGid = entry.State == EntityState.Deleted
                        ? entry.OriginalValues[nameof(Question.PaperGid)]?.ToString() ?? question.PaperGid
                        : question.PaperGid;
                    if (paperGid.Length == 0) continue;
                    paperStates[paperGid] = null;
                    questionWrites.Add((paperGid, question.Gid));
                    break;
                case Paper paper when entry.State != EntityState.Deleted && HasPaperContentChange(entry):
                    paperStates[paper.Gid] = paper;
                    if (entry.State == EntityState.Modified && entry.Property(nameof(Paper.SetGid)).IsModified)
                    {
                        // 移卷后原组和目标组的离线目录都需要刷新。
                        var oldSet = entry.OriginalValues[nameof(Paper.SetGid)]?.ToString();
                        if (!string.IsNullOrEmpty(oldSet)) setStates[oldSet] = null;
                    }
                    break;
                case PaperSet set when entry.State != EntityState.Deleted && HasMembershipChange(entry):
                    setStates[set.Gid] = set;
                    break;
                case Library library when entry.State != EntityState.Deleted && HasMembershipChange(entry):
                    libraryStates[library.Gid] = library;
                    break;
            }
        }
        var edited = entries.Where(e => e.State == EntityState.Modified && e.Entity is Question)
            .Select(e => ((Question)e.Entity).Gid).ToArray();
        await RecordEvidence.FreezeBeforeEditAsync(db, edited, now, cancellationToken);

        await LoadMissingPapersAsync(db, paperStates, cancellationToken);
        await LoadMissingSetsAsync(db, setStates, cancellationToken);
        await LoadMissingLibrariesAsync(db, libraryStates, cancellationToken);

        var explicitPaperChanges = entries
            .Where(e => e.Entity is Change { Entity: "paper" } && e.State == EntityState.Added)
            .Select(e => ((Change)e.Entity).Gid)
            .ToHashSet(StringComparer.Ordinal);
        var questionChanges = entries
            .Where(e => e.Entity is Change { Entity: "question" } && e.State == EntityState.Added)
            .Select(e => (Change)e.Entity)
            .ToList();
        var questionRevisions = entries
            .Where(e => e.Entity is Revision { Entity: "question" } && e.State == EntityState.Added)
            .Select(e => (Revision)e.Entity)
            .ToList();

        foreach (var (gid, paper) in paperStates)
        {
            if (paper is null || db.Entry(paper).State == EntityState.Deleted) continue;
            if (scope.Papers.Add(gid))
            {
                Touch(paper, now);
            }
            if (paper.SetGid.Length > 0) setStates[paper.SetGid] = null;

            // 单题写入通常只登记 question change；补一条 paper change，旧同步端才能发现聚合变化。
            if (explicitPaperChanges.Contains(gid)) continue;
            var questionGid = questionWrites.FirstOrDefault(x => x.PaperGid == gid).Gid;
            var change = questionChanges.FirstOrDefault(c => c.Gid == questionGid);
            if (change is not null)
            {
                Accounts.RecordChange(db, change.AccountId, "paper", gid, "upsert", paper.Rev, now);
                var revision = questionRevisions.FirstOrDefault(r => r.Gid == questionGid);
                SyncPush.RecordRevision(db, change.AccountId, "paper", gid, paper.Rev,
                    ContentStore.PaperDto(paper), revision?.ActorDeviceId ?? "", now);
            }
        }

        await LoadMissingSetsAsync(db, setStates, cancellationToken);

        // 组版本保持“组内试卷正文最大内容版本”：同批已推进的卷来自内存，其余卷查库补齐。
        var setFloor = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var paper in paperStates.Values.Where(p => p is { SetGid.Length: > 0 }))
        {
            setFloor[paper!.SetGid] = Math.Max(
                setFloor.GetValueOrDefault(paper.SetGid), paper.ContentRev);
        }
        if (setStates.Count > 0)
        {
            var setIds = setStates.Keys.ToList();
            var persisted = await db.Papers.AsNoTracking()
                .Where(p => setIds.Contains(p.SetGid))
                .GroupBy(p => p.SetGid)
                .Select(g => new { SetGid = g.Key, Max = g.Max(p => p.ContentRev) })
                .ToListAsync(cancellationToken);
            foreach (var row in persisted)
            {
                setFloor[row.SetGid] = Math.Max(setFloor.GetValueOrDefault(row.SetGid), row.Max);
            }
        }

        foreach (var (gid, set) in setStates)
        {
            if (set is null || db.Entry(set).State == EntityState.Deleted) continue;
            if (scope.Sets.Add(gid))
            {
                TouchSet(set, now);
                set.ContentRev = Math.Max(set.ContentRev, setFloor.GetValueOrDefault(gid));
            }
            if (set.LibraryGid.Length > 0) libraryStates[set.LibraryGid] = null;
        }

        await LoadMissingLibrariesAsync(db, libraryStates, cancellationToken);

        // 题库版本同理：取已推进分组与库内分组版本的最大值。
        var libraryFloor = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var set in setStates.Values.Where(s => s is { LibraryGid.Length: > 0 }))
        {
            libraryFloor[set!.LibraryGid] = Math.Max(
                libraryFloor.GetValueOrDefault(set.LibraryGid), set.ContentRev);
        }
        if (libraryStates.Count > 0)
        {
            var libraryIds = libraryStates.Keys.ToList();
            var persisted = await db.PaperSets.AsNoTracking()
                .Where(s => libraryIds.Contains(s.LibraryGid))
                .GroupBy(s => s.LibraryGid)
                .Select(g => new { LibraryGid = g.Key, Max = g.Max(s => s.ContentRev) })
                .ToListAsync(cancellationToken);
            foreach (var row in persisted)
            {
                libraryFloor[row.LibraryGid] = Math.Max(
                    libraryFloor.GetValueOrDefault(row.LibraryGid), row.Max);
            }
        }

        foreach (var (gid, library) in libraryStates)
        {
            if (library is null || db.Entry(library).State == EntityState.Deleted) continue;
            if (scope.Libraries.Add(gid))
            {
                TouchLibrary(library, now);
                library.ContentRev = Math.Max(library.ContentRev, libraryFloor.GetValueOrDefault(gid));
            }
        }

        // 调用方在 SaveChanges 前生成的 paper 快照也要包含新的聚合版本。
        foreach (var entry in entries)
        {
            if (entry.State != EntityState.Added || entry.Entity is not Revision { Entity: "paper" } revision) continue;
            if (paperStates.TryGetValue(revision.Gid, out var paper) && paper is not null)
            {
                revision.PayloadJson = JsonSerializer.Serialize(
                    ContentStore.PaperDto(paper), JsonSerializerOptions.Web);
            }
        }
    }

    private static async Task LoadMissingPapersAsync(QBankDbContext db, Dictionary<string, Paper?> states,
        CancellationToken cancellationToken)
    {
        var missing = states.Where(x => x.Value is null).Select(x => x.Key).ToList();
        if (missing.Count == 0) return;
        foreach (var entity in await db.Papers.Where(p => missing.Contains(p.Gid)).ToListAsync(cancellationToken))
        {
            states[entity.Gid] = entity;
        }
    }

    private static async Task LoadMissingSetsAsync(QBankDbContext db, Dictionary<string, PaperSet?> states,
        CancellationToken cancellationToken)
    {
        var missing = states.Where(x => x.Value is null).Select(x => x.Key).ToList();
        if (missing.Count == 0) return;
        foreach (var entity in await db.PaperSets.Where(s => missing.Contains(s.Gid)).ToListAsync(cancellationToken))
        {
            states[entity.Gid] = entity;
        }
    }

    private static async Task LoadMissingLibrariesAsync(QBankDbContext db, Dictionary<string, Library?> states,
        CancellationToken cancellationToken)
    {
        var missing = states.Where(x => x.Value is null).Select(x => x.Key).ToList();
        if (missing.Count == 0) return;
        foreach (var entity in await db.Libraries.Where(l => missing.Contains(l.Gid)).ToListAsync(cancellationToken))
        {
            states[entity.Gid] = entity;
        }
    }

    /// <summary>
    /// 旧库没有可靠的历史聚合版本：用当前题目/卷内容生成稳定基线，只在首次补列或版本仍为 0 时推进。
    /// 不修改 rev/updatedAt，避免把升级误报成一次集中内容发布；指纹兜底仍可识别其后变化。
    /// </summary>
    public static async Task BackfillCatalogVersionsAsync(QBankDbContext db,
        CancellationToken cancellationToken = default)
    {
        var papers = await db.Papers.AsNoTracking().ToListAsync(cancellationToken);
        if (papers.Count == 0) return;
        var paperIds = papers.Select(p => p.Gid).ToList();
        var questionRows = await db.Questions.AsNoTracking()
            .Where(q => paperIds.Contains(q.PaperGid))
            .Select(q => new { q.PaperGid, q.UpdatedAt })
            .ToListAsync(cancellationToken);
        var latestQuestion = questionRows.GroupBy(q => q.PaperGid)
            .ToDictionary(g => g.Key, g => g.Max(q => q.UpdatedAt));

        var changed = false;
        foreach (var paper in papers)
        {
            var baseline = Math.Max(paper.UpdatedAt, latestQuestion.GetValueOrDefault(paper.Gid));
            if (paper.ContentRev == 0 && baseline > 0)
            {
                // 时间戳不是修订号，但旧客户端只要求同一次升级后可比较；使用 1 作为内容基线。
                paper.ContentRev = 1;
                db.Papers.Attach(paper).Property(p => p.ContentRev).IsModified = true;
                changed = true;
            }
        }

        var sets = await db.PaperSets.AsNoTracking().ToListAsync(cancellationToken);
        foreach (var set in sets)
        {
            var max = papers.Where(p => p.SetGid == set.Gid).Select(p => p.ContentRev).DefaultIfEmpty(0).Max();
            if (set.ContentRev < max)
            {
                set.ContentRev = max;
                db.PaperSets.Attach(set).Property(s => s.ContentRev).IsModified = true;
                changed = true;
            }
        }

        var libraries = await db.Libraries.AsNoTracking().ToListAsync(cancellationToken);
        foreach (var library in libraries)
        {
            var setIds = sets.Where(s => s.LibraryGid == library.Gid).Select(s => s.Gid).ToHashSet();
            var max = papers.Where(p => setIds.Contains(p.SetGid)).Select(p => p.ContentRev).DefaultIfEmpty(0).Max();
            if (library.ContentRev < max)
            {
                library.ContentRev = max;
                db.Libraries.Attach(library).Property(l => l.ContentRev).IsModified = true;
                changed = true;
            }
        }

        if (changed) await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>供 ExecuteDelete/ExecuteUpdate 等绕过跟踪器的内容写入口使用；不负责事务提交。</summary>
    public static async Task TouchPapersAsync(QBankDbContext db, IEnumerable<string> paperGids, long now,
        string? accountId = null, string deviceId = "", CancellationToken cancellationToken = default)
    {
        var ids = paperGids.Where(x => !string.IsNullOrWhiteSpace(x)).Distinct(StringComparer.Ordinal).ToList();
        if (ids.Count == 0) return;
        var papers = await db.Papers.Where(p => ids.Contains(p.Gid)).ToListAsync(cancellationToken);
        var scope = Scopes.GetOrCreateValue(db);
        var transactionId = db.Database.CurrentTransaction?.TransactionId;
        if (scope.TransactionId != transactionId)
        {
            scope.TransactionId = transactionId;
            scope.Papers.Clear();
            scope.Sets.Clear();
            scope.Libraries.Clear();
        }
        var setIds = new HashSet<string>(StringComparer.Ordinal);
        var touched = false;
        foreach (var paper in papers)
        {
            if (!scope.Papers.Add(paper.Gid)) continue;
            Touch(paper, now);
            touched = true;
            setIds.Add(paper.SetGid);
            if (accountId is not null)
            {
                Accounts.RecordChange(db, accountId, "paper", paper.Gid, "upsert", paper.Rev, now);
            }
        }
        if (!touched) return;

        foreach (var paper in papers)
        {
            if (accountId is null) continue;
            SyncPush.RecordRevision(db, accountId, "paper", paper.Gid, paper.Rev,
                ContentStore.PaperDto(paper), deviceId, now);
        }
        var sets = await db.PaperSets.Where(s => setIds.Contains(s.Gid)).ToListAsync(cancellationToken);
        var libraryIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var set in sets)
        {
            if (scope.Sets.Add(set.Gid)) TouchSet(set, now);
            libraryIds.Add(set.LibraryGid);
        }
        var libraries = await db.Libraries.Where(l => libraryIds.Contains(l.Gid)).ToListAsync(cancellationToken);
        foreach (var library in libraries)
        {
            if (scope.Libraries.Add(library.Gid)) TouchLibrary(library, now);
        }
        await db.SaveChangesAsync(cancellationToken);
    }

    private static bool HasPaperContentChange(EntityEntry entry)
    {
        if (entry.State == EntityState.Added) return true;
        // 整卷替换题目时没有 Question 跟踪项，端点会显式加一次 ContentRev 作为集合变更标记。
        var version = entry.Property(nameof(Paper.ContentRev));
        if (version.IsModified && !Equals(version.CurrentValue, version.OriginalValue)) return true;
        foreach (var name in new[]
                 {
                     nameof(Paper.SetGid), nameof(Paper.Name), nameof(Paper.Description), nameof(Paper.Mode),
                     nameof(Paper.DurationMin), nameof(Paper.TotalScore), nameof(Paper.Profile),
                     nameof(Paper.ConfigJson), nameof(Paper.SourceKind), nameof(Paper.ExamYear),
                     nameof(Paper.ExamRegion), nameof(Paper.Disabled),
                 })
        {
            var property = entry.Property(name);
            if (!Equals(property.CurrentValue, property.OriginalValue)) return true;
        }
        return false;
    }

    private static bool HasMembershipChange(EntityEntry entry) => entry.State switch
    {
        EntityState.Added => true,
        EntityState.Modified => entry.Properties.Any(p =>
            p.Metadata.Name is nameof(PaperSet.LibraryGid) or nameof(Library.AccountId)
            && !Equals(p.CurrentValue, p.OriginalValue)),
        _ => false,
    };
}
