using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>题库领域逻辑：归属校验、DTO 映射、载荷铺写、备份恢复。</summary>
public static class ContentStore
{
    public static async Task<int> NextPaperOrderAsync(QBankDbContext db, string setGid) =>
        (await db.Papers.Where(p => p.SetGid == setGid).MaxAsync(p => (int?)p.SortOrder) ?? -1) + 1;

    // V2 teaching libraries are explicit and organization-scoped. V1 private libraries stay private.
    public static IQueryable<Library> TeachingLibraries(QBankDbContext db, string accountId, bool write = false) =>
        db.Libraries.Where(l => l.AccountId == accountId || (l.Visibility == "teaching" &&
            db.Accounts.Any(a => a.Id == accountId && a.Status == "active" && (!write || a.Role == "admin" || a.Role == "teacher") &&
                db.Accounts.Any(owner => owner.Id == l.AccountId && owner.OrganizationId == a.OrganizationId && (owner.Role == "admin" || owner.Role == "teacher")))));

    public static async Task<int> NextSetOrderAsync(QBankDbContext db, string accountId, string parentGid) { var libs = TeachingLibraries(db, accountId, true); return
        (await db.PaperSets.Where(s => s.ParentGid == parentGid && libs.Any(l => l.Gid == s.LibraryGid))
            .MaxAsync(s => (int?)s.SortOrder) ?? -1) + 1; }
    public static Task<Paper?> LoadPaperAsync(QBankDbContext db, string accountId, string gid) { var libs = TeachingLibraries(db, accountId); return
        db.Papers.FirstOrDefaultAsync(p => p.Gid == gid && db.PaperSets.Any(s => s.Gid == p.SetGid && libs.Any(l => l.Gid == s.LibraryGid))); }
    public static Task<Question?> LoadQuestionAsync(QBankDbContext db, string accountId, string gid) { var libs = TeachingLibraries(db, accountId); return
        db.Questions.FirstOrDefaultAsync(q => q.Gid == gid && db.Papers.Any(p => p.Gid == q.PaperGid && db.PaperSets.Any(s => s.Gid == p.SetGid && libs.Any(l => l.Gid == s.LibraryGid)))); }
    public static Task<PaperSet?> LoadSetAsync(QBankDbContext db, string accountId, string gid) { var libs = TeachingLibraries(db, accountId); return
        db.PaperSets.FirstOrDefaultAsync(s => s.Gid == gid && libs.Any(l => l.Gid == s.LibraryGid)); }

    public static PaperDto PaperDto(Paper paper) => new(
        paper.Gid, paper.SetGid, paper.Name, paper.Description, paper.Mode, paper.DurationMin,
        paper.TotalScore, paper.Profile, paper.ConfigJson, paper.SourceKind, paper.ExamYear,
        paper.ExamRegion, paper.ContentRev, paper.Disabled != 0, paper.Rev, paper.UpdatedAt,
        paper.ContentHash);

    public static QuestionDto QuestionDto(Question question) => new(
        question.Gid,
        question.PaperGid,
        question.Position,
        question.Type,
        question.Stem,
        question.Material,
        Api.ParseJson(question.OptionsJson, Array.Empty<object>()),
        question.Answer,
        question.Analysis,
        question.Knowledge,
        question.Difficulty,
        question.Region,
        question.Subject,
        question.Source,
        question.Year,
        question.Score,
        question.Keywords,
        question.OptionLayout,
        Api.ParseJson(question.ResponseJson, null),
        Api.ParseJson(question.GradingJson, null),
        question.Disabled != 0,
        question.Rev,
        question.UpdatedAt);

    public static PaperDto NormalizePaper(JsonElement payload, Paper existing, string gid)
    {
        var sourceKind = payload.TryGetProperty("sourceKind", out var kindNode)
            ? SessionContract.NormalizePaperKind(
                kindNode.ValueKind == JsonValueKind.String ? kindNode.GetString() : null)
            : existing.SourceKind;
        if (sourceKind is null)
        {
            throw new ContractValidationException(
                "sourceKind", "must be one of: real, mock, section, exercise, other");
        }
        var contentRev = Api.Int(payload, "contentRev", existing.ContentRev);
        if (contentRev < 0)
        {
            throw new ContractValidationException("contentRev", "must be a non-negative integer");
        }

        return new(
            gid,
            existing.SetGid,
            Api.Text(payload, "name", existing.Name),
            Api.Text(payload, "description", existing.Description),
            Api.Text(payload, "mode", existing.Mode),
            Api.Int(payload, "durationMin", existing.DurationMin),
            Api.Number(payload, "totalScore", existing.TotalScore),
            Api.Text(payload, "profile", existing.Profile),
            Api.JsonText(payload, "configJson", "config") is { Length: > 0 } config ? config : existing.ConfigJson,
            sourceKind,
            Api.Text(payload, "examYear", existing.ExamYear).Trim(),
            Api.Text(payload, "examRegion", existing.ExamRegion).Trim(),
            contentRev,
            payload.TryGetProperty("disabled", out var disabled) ? disabled.ValueKind == JsonValueKind.True : existing.Disabled != 0,
            existing.Rev,
            existing.UpdatedAt);
    }

    // 仅供本人历史记录使用，仍须沿卷、组和题库验证归属。
    public static IQueryable<Question> HistoricalQuestions(QBankDbContext db, string accountId) =>
        db.Questions.IgnoreQueryFilters().Where(q =>
            db.Papers.Any(p => p.Gid == q.PaperGid &&
                db.PaperSets.Any(s => s.Gid == p.SetGid &&
                    db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == accountId))));

    public static async Task ReplaceQuestionsAsync(QBankDbContext db, string paperGid, JsonElement questions, long now)
    {
        var previous = await db.Questions.IgnoreQueryFilters().Where(q => q.PaperGid == paperGid)
            .ToDictionaryAsync(q => q.Gid);
        var index = 0;
        foreach (var item in questions.EnumerateArray())
        {
            var next = NewQuestion(item, paperGid, index++, now);
            if (previous.Remove(next.Gid, out var current))
            {
                next.Rev = current.Rev + 1;
                db.Entry(current).CurrentValues.SetValues(next);
            }
            else db.Questions.Add(next);
        }
        foreach (var removed in previous.Values.Where(q => q.DeletedAt == 0))
        {
            removed.DeletedAt = removed.UpdatedAt = now;
            removed.Rev++;
        }
    }

    public static Question NewQuestion(JsonElement q, string paperGid, int position, long now)
    {
        var question = new Question
        {
            Gid = Api.Text(q, "gid") is { Length: > 0 } gid ? gid : Guid.NewGuid().ToString(),
            PaperGid = paperGid,
            Position = position,
            Rev = 1,
        };
        FillQuestion(question, q, now);
        return question;
    }

    /// <summary>把题目载荷铺到实体上（新建与单题覆盖写共用一套字段口径）。</summary>
    public static void FillQuestion(Question target, JsonElement q, long now)
    {
        var options = q.TryGetProperty("options", out var opt) ? opt.GetRawText() : Api.JsonText(q, "optionsJson");
        target.Type = TypeCode(q);
        target.Stem = Api.Text(q, "stem");
        target.Material = Api.Text(q, "material");
        target.OptionsJson = string.IsNullOrWhiteSpace(options) ? "[]" : options;
        target.Answer = Api.Text(q, "answer");
        target.Analysis = Api.Text(q, "analysis");
        target.Knowledge = Api.Text(q, "knowledge");
        target.Difficulty = Api.Int(q, "difficulty");
        target.Region = Api.Text(q, "region");
        target.Subject = Api.Text(q, "subject");
        target.Source = Api.Text(q, "source");
        target.Year = Api.Text(q, "year");
        target.Score = Api.Number(q, "score");
        target.Keywords = Api.Text(q, "keywords");
        target.OptionLayout = Api.Text(q, "optionLayout");
        target.ResponseJson = Api.JsonText(q, "responseJson", "responseSpec");
        target.GradingJson = Api.JsonText(q, "gradingJson", "gradingSpec");
        target.Disabled = q.TryGetProperty("disabled", out var d) && d.ValueKind == JsonValueKind.True ? 1 : 0;
        target.UpdatedAt = now;
    }

    /// <summary>追加题目兼容三种写法：裸数组 / payload.questions / 单题对象。</summary>
    public static List<JsonElement> ExtractQuestions(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Array)
        {
            return root.EnumerateArray().ToList();
        }
        if (root.TryGetProperty("payload", out var payload) && payload.ValueKind == JsonValueKind.Object)
        {
            return payload.TryGetProperty("questions", out var nested) && nested.ValueKind == JsonValueKind.Array
                ? nested.EnumerateArray().ToList()
                : [payload];
        }
        if (root.TryGetProperty("questions", out var questions) && questions.ValueKind == JsonValueKind.Array)
        {
            return questions.EnumerateArray().ToList();
        }
        return root.ValueKind == JsonValueKind.Object ? [root] : [];
    }

    public static string TypeCode(JsonElement q)
    {
        if (!q.TryGetProperty("type", out var type)) return "single";
        if (type.ValueKind == JsonValueKind.String) return type.GetString() ?? "single";
        if (type.ValueKind == JsonValueKind.Object && type.TryGetProperty("code", out var code))
        {
            return code.GetString() ?? "single";
        }
        return "single";
    }

    public static (JsonElement Manifest, JsonElement Payload)? NormalizeBackup(JsonElement root)
    {
        var payload = root;
        var manifest = default(JsonElement);
        var hasManifest = false;
        if (root.TryGetProperty("payload", out var wrapped) && wrapped.ValueKind == JsonValueKind.Object
            && wrapped.TryGetProperty("library", out _))
        {
            payload = wrapped;
            if (root.TryGetProperty("manifest", out var m)) { manifest = m; hasManifest = true; }
        }
        else if (root.TryGetProperty("library", out _))
        {
            if (root.TryGetProperty("manifest", out var m)) { manifest = m; hasManifest = true; }
        }
        else
        {
            return null;
        }
        if (!hasManifest)
        {
            using var empty = JsonDocument.Parse("{}");
            manifest = empty.RootElement.Clone();
        }
        return (manifest, payload.Clone());
    }

    public static async Task<RestoreResult> RestoreAsync(QBankDbContext db, string accountId, JsonElement payload)
    {
        var library = payload.TryGetProperty("library", out var lib) ? lib : payload;
        var stamp = Api.Now();
        await using var tx = await db.Database.BeginTransactionAsync();
        try
        {
            var libraryGids = await db.Libraries.Where(l => l.AccountId == accountId).Select(l => l.Gid).ToListAsync();
            var setGids = await db.PaperSets.Where(s => libraryGids.Contains(s.LibraryGid)).Select(s => s.Gid).ToListAsync();
            var paperGids = await db.Papers.Where(p => setGids.Contains(p.SetGid)).Select(p => p.Gid).ToListAsync();
            var retainedGids = (await HistoricalQuestions(db, accountId)
                .Select(q => q.Gid).ToListAsync()).ToHashSet();
            await db.Questions.Where(q => paperGids.Contains(q.PaperGid)).ExecuteUpdateAsync(u => u.SetProperty(row => row.DeletedAt, stamp));
            await db.Papers.Where(p => setGids.Contains(p.SetGid)).ExecuteUpdateAsync(u => u.SetProperty(row => row.DeletedAt, stamp));
            await db.PaperSets.Where(s => libraryGids.Contains(s.LibraryGid)).ExecuteUpdateAsync(u => u.SetProperty(row => row.DeletedAt, stamp));
            await db.Libraries.Where(l => l.AccountId == accountId).ExecuteUpdateAsync(u => u.SetProperty(row => row.DeletedAt, stamp));

            var libraryGid = Guid.NewGuid().ToString();
            db.Libraries.Add(new Library
            {
                Gid = libraryGid,
                AccountId = accountId,
                Name = Api.Text(library, "name", "导入题库"),
                Visibility = "private",
                Rev = 1,
                UpdatedAt = stamp,
            });
            Accounts.RecordChange(db, accountId, "library", libraryGid, "upsert", 1, stamp);

            var sets = 0;
            var papers = 0;
            var questions = 0;
            if (library.TryGetProperty("sets", out var setArray) && setArray.ValueKind == JsonValueKind.Array)
            {
                // 层级按标题恢复：先全部建组，第二趟再认父，父组排在子组后面也能接上
                var setGidByTitle = new Dictionary<string, string>(StringComparer.Ordinal);
                var pendingParents = new List<(PaperSet Set, string ParentTitle)>();
                foreach (var set in setArray.EnumerateArray())
                {
                    var setGid = Guid.NewGuid().ToString();
                    var entity = new PaperSet
                    {
                        Gid = setGid,
                        LibraryGid = libraryGid,
                        SortOrder = Api.Int(set, "sortOrder", sets),
                        Title = Api.Text(set, "title", "未命名组"),
                        Source = Api.Text(set, "source"),
                        Archived = set.TryGetProperty("archived", out var a) && a.ValueKind == JsonValueKind.True ? 1 : 0,
                        Rev = 1,
                        UpdatedAt = stamp,
                    };
                    db.PaperSets.Add(entity);
                    Accounts.RecordChange(db, accountId, "set", setGid, "upsert", 1, stamp);
                    sets++;
                    setGidByTitle.TryAdd(entity.Title, setGid);
                    var parentTitle = Api.Text(set, "parentTitle").Trim();
                    if (parentTitle.Length > 0) pendingParents.Add((entity, parentTitle));

                    if (!set.TryGetProperty("papers", out var paperArray) || paperArray.ValueKind != JsonValueKind.Array) continue;
                    var paperOrder = 0;
                    foreach (var paper in paperArray.EnumerateArray())
                    {
                        var paperGid = Guid.NewGuid().ToString();
                        db.Papers.Add(new Paper
                        {
                            Gid = paperGid,
                            SetGid = setGid,
                            SortOrder = Api.Int(paper, "sortOrder", paperOrder++),
                            Name = Api.Text(paper, "name", "未命名卷"),
                            Description = Api.Text(paper, "description"),
                            Mode = Api.Text(paper, "mode"),
                            DurationMin = Api.Int(paper, "durationMin"),
                            TotalScore = Api.Number(paper, "totalScore"),
                            Profile = Api.Text(paper, "profile", "GENERAL"),
                            ConfigJson = Api.JsonText(paper, "configJson", "config"),
                            SourceKind = SessionContract.NormalizePaperKind(Api.Text(paper, "sourceKind")) ?? "other",
                            ExamYear = Api.Text(paper, "examYear").Trim(),
                            ExamRegion = Api.Text(paper, "examRegion").Trim(),
                            ContentRev = Math.Max(0, Api.Int(paper, "contentRev", 0)),
                            Disabled = paper.TryGetProperty("disabled", out var d) && d.ValueKind == JsonValueKind.True ? 1 : 0,
                            Rev = 1,
                            UpdatedAt = stamp,
                        });
                        Accounts.RecordChange(db, accountId, "paper", paperGid, "upsert", 1, stamp);
                        papers++;

                        if (!paper.TryGetProperty("questions", out var questionArray) || questionArray.ValueKind != JsonValueKind.Array) continue;
                        var index = 0;
                        foreach (var question in questionArray.EnumerateArray())
                        {
                            var restored = NewQuestion(question, paperGid, index++, stamp);
                            if (retainedGids.Contains(restored.Gid)) restored.Gid = Guid.NewGuid().ToString();
                            db.Questions.Add(restored);
                            questions++;
                        }
                    }
                }
                foreach (var (entity, parentTitle) in pendingParents)
                {
                    if (!setGidByTitle.TryGetValue(parentTitle, out var parentGid) || parentGid == entity.Gid) continue;
                    entity.ParentGid = parentGid;
                }
            }
            await db.SaveChangesAsync();
            await tx.CommitAsync();
            return new RestoreResult(libraryGid, sets, papers, questions);
        }
        catch
        {
            await tx.RollbackAsync();
            throw;
        }
    }
}

public sealed record PaperDto(string Gid, string SetGid, string Name, string Description, string Mode,
    int DurationMin, double TotalScore, string Profile, string ConfigJson,
    string SourceKind, string ExamYear, string ExamRegion, int ContentRev,
    bool Disabled, int Rev, long UpdatedAt, string? ContentHash = null);

public sealed record QuestionDto(
    string Gid, string PaperGid, int Position, string Type, string Stem, string Material,
    object? Options, string Answer, string Analysis, string Knowledge, int Difficulty, string Region,
    string Subject, string Source, string Year, double Score, string Keywords, string OptionLayout,
    object? ResponseJson, object? GradingJson, bool Disabled, int Rev, long UpdatedAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PaperName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SetTitle = null);

public sealed record RestoreResult(string LibraryGid, int Sets, int Papers, int Questions);
