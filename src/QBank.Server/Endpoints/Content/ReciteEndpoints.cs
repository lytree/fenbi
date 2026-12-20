using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 背诵内容读写（政治大纲 / 常识卡片 / 思维导图 / 词库）。
///
/// 内置资产随服务端发布，用户编辑后的整份覆盖按账号 + subject 存在 recite_docs。
/// 所有端点都需要 Bearer 设备令牌；Web 端在服务端模式下直接调用。
/// </summary>
public static class ReciteEndpoints
{
    // 内置资产在进程内不变，摘要用的 contentHash 只需算一次，避免每次请求重建整份规范 JSON。
    private static readonly ConcurrentDictionary<string, string> DefaultAssetHashes = new(StringComparer.Ordinal);

    public static IEndpointRouteBuilder MapReciteEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapWorkspaces();
        app.MapGet("/v1/recite/offline", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Results.Unauthorized();
            request.HttpContext.Response.Headers.CacheControl = "private, no-store";
            var bundle = new JsonObject();
            foreach (var key in new[] { ReciteContent.SubjectLibrary, ReciteContent.SubjectCommon,
                         ReciteContent.SubjectMindMap, ReciteContent.SubjectWords })
            {
                var doc = await LoadAsync(db, account.Id, key);
                var content = key switch
                {
                    ReciteContent.SubjectLibrary => ReciteContent.SummarizeLibrary(doc.Payload, doc.HasEdits),
                    ReciteContent.SubjectCommon => ReciteContent.SummarizeCards(doc.Payload, key, doc.HasEdits),
                    ReciteContent.SubjectMindMap => ReciteContent.SummarizeMindMap(doc.Payload, doc.HasEdits),
                    _ => new JsonObject { ["words"] = new JsonArray(doc.Payload["words"]!.AsArray()
                        .OfType<JsonObject>().Where(w => w["deletedAt"] is null).Select(w => w.DeepClone()).ToArray()) },
                };
                ApplyMetadata(content, doc);
                bundle[key] = content;
            }
            return Results.Json(bundle);
        });

        app.MapGet("/v1/recite/subjects", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var libraryDoc = await LoadAsync(db, account.Id, ReciteContent.SubjectLibrary, readOnly: true);
            var commonDoc = await LoadAsync(db, account.Id, ReciteContent.SubjectCommon, readOnly: true);
            var library = libraryDoc.Payload;
            var common = commonDoc.Payload;
            var libraryEdits = libraryDoc.HasEdits;
            var commonEdits = commonDoc.HasEdits;

            var librarySummary = ReciteContent.SummarizeLibrary(library, libraryEdits, includeItems: false);
            ApplyMetadata(librarySummary, libraryDoc);
            librarySummary["id"] = ReciteContent.SubjectLibrary;
            librarySummary["kind"] = "library";
            librarySummary["tagCount"] = (librarySummary["tags"] as JsonArray)?.Count ?? 0;
            // 侧栏只要摘要，不把整份大纲 / 卡片带下来
            librarySummary.Remove("tags");
            librarySummary.Remove("items");

            var commonSummary = ReciteContent.SummarizeCards(
                common, ReciteContent.SubjectCommon, commonEdits, includeCards: false);
            ApplyMetadata(commonSummary, commonDoc);
            commonSummary["id"] = ReciteContent.SubjectCommon;
            commonSummary["kind"] = "cards";
            commonSummary["categoryCount"] = (commonSummary["categories"] as JsonArray)?.Count ?? 0;
            commonSummary["cardCount"] = (commonSummary["cards"] as JsonArray)?.Count ?? 0;
            commonSummary.Remove("categories");
            commonSummary.Remove("cards");

            return Results.Json(new JsonObject
            {
                ["subjects"] = new JsonArray(librarySummary, commonSummary),
            });
        });

        app.MapGet("/v1/recite/catalog", async (HttpRequest request, QBankDbContext db, string? subject) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var key = string.IsNullOrWhiteSpace(subject) ? ReciteContent.SubjectCommon : subject.Trim();
            if (key == "politics") key = ReciteContent.SubjectCommon;
            if (key != ReciteContent.SubjectCommon)
            {
                return Api.Error(400, "VALIDATION_FAILED", "subject 只能是 common", new { field = "subject" });
            }

            var doc = await LoadAsync(db, account.Id, key, readOnly: true);
            var summary = ReciteContent.SummarizeCards(doc.Payload, key, doc.HasEdits);
            ApplyMetadata(summary, doc);
            return Results.Json(summary);
        });

        app.MapPost("/v1/recite/save", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");

            var key = ReciteContent.Str(body, "subject", ReciteContent.SubjectCommon);
            if (key == "politics") key = ReciteContent.SubjectCommon;
            if (key != ReciteContent.SubjectCommon)
            {
                return Api.Error(400, "VALIDATION_FAILED", "subject 只能是 common", new { field = "subject" });
            }

            var issues = ReciteContent.ValidateCards(body);
            if (issues.Count > 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "背诵内容不合法", new { issues });
            }

            var updated = ReciteContent.Str(body, "updated");
            if (updated.Length == 0) updated = DateTimeOffset.Now.ToString("yyyy-MM-dd");
            body["updated"] = updated;
            body.Remove("hasEdits");

            await SaveAsync(db, account.Id, key, body);
            var (categoryCount, cardCount) = ReciteContent.CardCounts(body);

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["subject"] = key,
                ["title"] = ReciteContent.Str(body, "title"),
                ["categoryCount"] = categoryCount,
                ["cardCount"] = cardCount,
                ["updated"] = updated,
            });
        });

        app.MapPost("/v1/recite/reset", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");
            var key = ReciteContent.Str(body, "subject", ReciteContent.SubjectCommon);
            if (key == "politics") key = ReciteContent.SubjectCommon;
            if (key != ReciteContent.SubjectCommon)
            {
                return Api.Error(400, "VALIDATION_FAILED", "subject 只能是 common", new { field = "subject" });
            }

            var removed = await RemoveAsync(db, account.Id, key);
            var catalog = ReciteContent.Default(key);
            var (categoryCount, cardCount) = ReciteContent.CardCounts(catalog);

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["subject"] = key,
                ["title"] = ReciteContent.Str(catalog, "title"),
                ["categoryCount"] = categoryCount,
                ["cardCount"] = cardCount,
                ["updated"] = ReciteContent.Str(catalog, "updated"),
                ["reset"] = removed,
            });
        });

        /* ---------------------------------------------------------- 政治理论大纲 */

        app.MapGet("/v1/library", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var doc = await LoadAsync(db, account.Id, ReciteContent.SubjectLibrary, readOnly: true);
            var summary = ReciteContent.SummarizeLibrary(doc.Payload, doc.HasEdits);
            ApplyMetadata(summary, doc);
            return Results.Json(summary);
        });

        app.MapPost("/v1/library/save", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");

            var issues = ReciteContent.ValidateLibrary(body);
            if (issues.Count > 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "政治大纲不合法", new { issues });
            }

            var items = body["items"] as JsonArray ?? new JsonArray();
            if (items.Count == 0) return Api.Error(400, "VALIDATION_FAILED", "大纲里一条内容都没有");

            var updated = ReciteContent.Str(body, "updated");
            if (updated.Length == 0) updated = DateTimeOffset.Now.ToString("yyyy-MM-dd");
            body["updated"] = updated;
            body.Remove("hasEdits");

            await SaveAsync(db, account.Id, ReciteContent.SubjectLibrary, body);
            var tagCount = (body["tags"] as JsonArray)?.Count ?? 0;

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["itemCount"] = items.Count,
                ["tagCount"] = tagCount,
                ["updated"] = updated,
            });
        });

        app.MapPost("/v1/library/reset", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var removed = await RemoveAsync(db, account.Id, ReciteContent.SubjectLibrary);
            var catalog = ReciteContent.Default(ReciteContent.SubjectLibrary);
            var summary = ReciteContent.SummarizeLibrary(catalog, false);

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["itemCount"] = summary["itemCount"]?.GetValue<int>() ?? 0,
                ["tagCount"] = (summary["tags"] as JsonArray)?.Count ?? 0,
                ["updated"] = ReciteContent.Str(catalog, "updated"),
                ["reset"] = removed,
            });
        });

        /* ---------------------------------------------------------- 思维导图 */

        app.MapGet("/v1/mindmap", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var doc = await LoadAsync(db, account.Id, ReciteContent.SubjectMindMap, readOnly: true);
            var summary = ReciteContent.SummarizeMindMap(doc.Payload, doc.HasEdits);
            ApplyMetadata(summary, doc);
            return Results.Json(summary);
        });

        app.MapPost("/v1/mindmap/save", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");

            var issues = ReciteContent.ValidateMindMap(body);
            if (issues.Count > 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "思维导图不合法", new { issues });
            }

            var updated = ReciteContent.Str(body, "updated");
            if (updated.Length == 0) updated = DateTimeOffset.Now.ToString("yyyy-MM-dd");
            body["updated"] = updated;
            body.Remove("hasEdits");

            await SaveAsync(db, account.Id, ReciteContent.SubjectMindMap, body);
            var summary = ReciteContent.SummarizeMindMap(body, true);

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["sectionCount"] = (body["sections"] as JsonArray)?.Count ?? 0,
                ["topicCount"] = summary["topicCount"]?.GetValue<int>() ?? 0,
                ["nodeCount"] = summary["nodeCount"]?.GetValue<int>() ?? 0,
                ["updated"] = updated,
            });
        });

        app.MapPost("/v1/mindmap/reset", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var removed = await RemoveAsync(db, account.Id, ReciteContent.SubjectMindMap);
            var catalog = ReciteContent.Default(ReciteContent.SubjectMindMap);
            var summary = ReciteContent.SummarizeMindMap(catalog, false);

            return Results.Json(new JsonObject
            {
                ["ok"] = true,
                ["sectionCount"] = (summary["sections"] as JsonArray)?.Count ?? 0,
                ["topicCount"] = summary["topicCount"]?.GetValue<int>() ?? 0,
                ["nodeCount"] = summary["nodeCount"]?.GetValue<int>() ?? 0,
                ["updated"] = ReciteContent.Str(catalog, "updated"),
                ["reset"] = removed,
            });
        });

        /* ---------------------------------------------------------- 词库 */

        app.MapGet("/v1/words", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var query = (request.Query["q"].ToString() ?? "").Trim();
            var category = (request.Query["category"].ToString() ?? "all").Trim();
            var tag = (request.Query["tag"].ToString() ?? "all").Trim();

            var wordsDoc = await LoadAsync(db, account.Id, ReciteContent.SubjectWords, readOnly: true);
            var doc = wordsDoc.Payload;
            var all = (doc["words"] as JsonArray)?.OfType<JsonObject>().Where(w => w["deletedAt"] is null).ToList() ?? new List<JsonObject>();

            var counts = new Dictionary<string, int>(StringComparer.Ordinal)
            {
                ["idiom"] = 0, ["word"] = 0, ["other"] = 0,
            };
            var tagCounts = new SortedDictionary<string, int>(StringComparer.Ordinal);
            foreach (var word in all)
            {
                var code = ReciteContent.Str(word, "category", "word");
                counts[code] = counts.GetValueOrDefault(code) + 1;
                var segments = SplitTags(ReciteContent.Str(word, "tag"));
                if (segments.Count == 0) tagCounts[""] = tagCounts.GetValueOrDefault("") + 1;
                foreach (var segment in segments) tagCounts[segment] = tagCounts.GetValueOrDefault(segment) + 1;
            }

            IEnumerable<JsonObject> filtered = all;
            if (category is not ("all" or ""))
            {
                filtered = filtered.Where(w => ReciteContent.Str(w, "category") == category);
            }
            if (tag == "" && request.Query.ContainsKey("tag"))
            {
                filtered = filtered.Where(w => SplitTags(ReciteContent.Str(w, "tag")).Count == 0);
            }
            else if (tag is not ("all" or ""))
            {
                filtered = filtered.Where(w => SplitTags(ReciteContent.Str(w, "tag")).Contains(tag));
            }
            if (query.Length > 0)
            {
                filtered = filtered.Where(w =>
                    ReciteContent.Str(w, "text").Contains(query, StringComparison.OrdinalIgnoreCase) ||
                    ReciteContent.Str(w, "pinyin").Contains(query, StringComparison.OrdinalIgnoreCase) ||
                    ReciteContent.Str(w, "meaning").Contains(query, StringComparison.OrdinalIgnoreCase) ||
                    ReciteContent.Str(w, "tag").Contains(query, StringComparison.OrdinalIgnoreCase));
            }

            var list = filtered
                .OrderBy(w => ReciteContent.Str(w, "initial"), StringComparer.Ordinal)
                .ThenBy(w => ReciteContent.Str(w, "pinyin"), StringComparer.OrdinalIgnoreCase)
                .ThenBy(w => ReciteContent.Str(w, "text"), StringComparer.Ordinal)
                .ToList();

            var wordsOut = new JsonArray();
            foreach (var word in list) wordsOut.Add(word.DeepClone());

            var tagsOut = new JsonArray();
            foreach (var (name, count) in tagCounts)
            {
                tagsOut.Add(new JsonObject { ["name"] = name, ["count"] = count });
            }

            var countsOut = new JsonObject();
            foreach (var (code, count) in counts) countsOut[code] = count;

            return Results.Json(new JsonObject
            {
                ["words"] = wordsOut,
                ["total"] = list.Count,
                ["counts"] = countsOut,
                ["tags"] = tagsOut,
                ["rev"] = wordsDoc.Rev,
                ["updatedAt"] = wordsDoc.UpdatedAt,
                ["contentHash"] = wordsDoc.ContentHash,
            });
        });

        app.MapPost("/v1/words/rename-tag", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");
            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");
            var old = ReciteContent.Str(body, "old").Trim();
            var name = ReciteContent.Str(body, "name").Trim();
            if (old.Length == 0 || name is "" or "all" || name == old || name.Contains('·') ||
                ReciteContent.NormalizeTag(name) != name)
                return Api.Error(400, "VALIDATION_FAILED", "请输入有效的单个标签名");
            var doc = (await LoadAsync(db, account.Id, ReciteContent.SubjectWords)).Payload;
            var changed = 0;
            foreach (var word in doc["words"]!.AsArray().OfType<JsonObject>().Where(w => w["deletedAt"] is null))
            {
                var tags = SplitTags(ReciteContent.Str(word, "tag"));
                if (tags.Contains(name)) return Api.Error(409, "DUPLICATE_TAG", "标签名已存在");
                var index = tags.IndexOf(old);
                if (index < 0) continue;
                tags[index] = name;
                word["tag"] = string.Join("·", tags);
                changed++;
            }
            if (changed == 0) return Api.Error(404, "TAG_NOT_FOUND", "原标签不存在");
            await SaveAsync(db, account.Id, ReciteContent.SubjectWords, doc);
            return Results.Json(new { changed });
        });

        app.MapPost("/v1/word", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var body = await ReadObject(request);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON 对象");

            var text = ReciteContent.Str(body, "text").Trim();
            if (text.Length == 0) return Api.Error(400, "VALIDATION_FAILED", "词条不能为空", new { field = "text" });

            var wordsDoc = await LoadAsync(db, account.Id, ReciteContent.SubjectWords);
            var doc = wordsDoc.Payload;
            var words = doc["words"] as JsonArray ?? new JsonArray();
            doc["words"] = words;

            var id = ReciteContent.Int(body, "id");
            JsonObject target;
            if (id > 0)
            {
                var found = words.OfType<JsonObject>()
                    .FirstOrDefault(w => w["deletedAt"] is null && ReciteContent.Int(w, "id") == id);
                if (found is null) return Api.Error(404, "NOT_FOUND", "找不到这个词条");
                target = found;
            }
            else
            {
                var maxId = words.OfType<JsonObject>().Select(w => ReciteContent.Int(w, "id")).DefaultIfEmpty(0).Max();
                id = maxId + 1;
                target = new JsonObject();
                words.Add(target);
            }

            var duplicate = words.OfType<JsonObject>()
                .Any(w => w["deletedAt"] is null && ReciteContent.Int(w, "id") != id && ReciteContent.Str(w, "text") == text);
            if (duplicate) return Api.Error(400, "VALIDATION_FAILED", $"词条「{text}」已经在词库里了", new { field = "text" });

            var rawPinyin = ReciteContent.Str(body, "pinyin");
            var pinyin = ReciteContent.PinyinFor(text, rawPinyin);
            var category = ReciteContent.Str(body, "category", "word");
            if (category is not ("idiom" or "word" or "other")) category = "word";

            target["id"] = id;
            target["text"] = text;
            target["pinyin"] = pinyin;
            target["initial"] = ReciteContent.InitialFor(pinyin);
            target["category"] = category;
            target["tag"] = ReciteContent.NormalizeTag(ReciteContent.Str(body, "tag"));
            target["meaning"] = ReciteContent.Str(body, "meaning");
            target["example"] = ReciteContent.Str(body, "example");
            target["source"] = ReciteContent.Str(body, "source");

            await SaveAsync(db, account.Id, ReciteContent.SubjectWords, doc);
            return Results.Json((JsonObject)target.DeepClone());
        });

        app.MapDelete("/v1/word", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await WorkspaceEndpoints.Enabled(db, account.Id))
                return Api.Error(409, "UPGRADE_REQUIRED", "背诵内容已迁入工作集，请升级客户端");

            var raw = request.Query["id"].ToString();
            if (!int.TryParse(raw, out var id) || id <= 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "id 必须是正整数", new { field = "id" });
            }

            var wordsDoc = await LoadAsync(db, account.Id, ReciteContent.SubjectWords);
            var doc = wordsDoc.Payload;
            var words = doc["words"] as JsonArray ?? new JsonArray();
            var target = words.OfType<JsonObject>().FirstOrDefault(w => w["deletedAt"] is null && ReciteContent.Int(w, "id") == id);
            if (target is null) return Api.Error(404, "NOT_FOUND", "找不到这个词条");

            target["deletedAt"] = Api.Now();
            doc["words"] = words;
            await SaveAsync(db, account.Id, ReciteContent.SubjectWords, doc);
            return Results.Json(new JsonObject { ["ok"] = true, ["id"] = id });
        });

        return app;
    }

    /* ------------------------------------------------------------------ 存取 */

    /// <summary>
    /// 背诵文档快照：内置资产为 rev=0，学习端据此判断「未覆盖」而不是「已下载最新」。
    /// contentHash 让版本字段缺失时仍可比较内容是否变化。
    /// </summary>
    private sealed record ReciteDocument(
        JsonObject Payload, bool HasEdits, int Rev, long UpdatedAt, string ContentHash);

    private static async Task<ReciteDocument> LoadAsync(
        QBankDbContext db, string accountId, string subject, bool readOnly = false)
    {
        var row = await db.ReciteDocs.AsNoTracking()
            .FirstOrDefaultAsync(d => d.AccountId == accountId && d.Subject == subject);
        if (row is not null)
        {
            try
            {
                if (JsonNode.Parse(row.PayloadJson) is JsonObject payload)
                {
                    return new ReciteDocument(payload, true, row.Rev, row.UpdatedAt,
                        ContentVersioning.DocumentHash(payload));
                }
            }
            catch
            {
                // 坏的覆盖文档回落到内置资产，不把整个背诵页卡死
            }
        }
        var fallback = readOnly ? ReciteContent.ReadOnlyDefault(subject) : ReciteContent.Default(subject);
        var contentHash = readOnly
            ? DefaultAssetHashes.GetOrAdd(subject, _ => ContentVersioning.DocumentHash(fallback))
            : ContentVersioning.DocumentHash(fallback);
        return new ReciteDocument(fallback, false, 0, 0, contentHash);
    }

    private static void ApplyMetadata(JsonObject summary, ReciteDocument doc)
    {
        summary["rev"] = doc.Rev;
        summary["updatedAt"] = doc.UpdatedAt;
        summary["contentHash"] = doc.ContentHash;
        summary["hasEdits"] = doc.HasEdits;
    }

    private static async Task SaveAsync(
        QBankDbContext db, string accountId, string subject, JsonObject payload)
    {
        var now = Api.Now();
        var row = await db.ReciteDocs.IgnoreQueryFilters()
            .FirstOrDefaultAsync(d => d.AccountId == accountId && d.Subject == subject);
        if (row is null)
        {
            row = new ReciteDocRow { AccountId = accountId, Subject = subject, Rev = 0 };
            db.ReciteDocs.Add(row);
        }
        row.DeletedAt = 0;
        row.PayloadJson = payload.ToJsonString();
        row.Rev += 1;
        row.UpdatedAt = now;
        await db.SaveChangesAsync();
    }

    private static async Task<bool> RemoveAsync(QBankDbContext db, string accountId, string subject)
    {
        var row = await db.ReciteDocs
            .FirstOrDefaultAsync(d => d.AccountId == accountId && d.Subject == subject);
        if (row is null) return false;
        row.DeletedAt = Api.Now();
        await db.SaveChangesAsync();
        return true;
    }

    private static async Task<JsonObject?> ReadObject(HttpRequest request)
    {
        var root = await Api.ReadJson(request, Api.MaxJsonBytes);
        if (root is null || root.Value.ValueKind != JsonValueKind.Object) return null;
        return JsonNode.Parse(root.Value.GetRawText()) as JsonObject;
    }

    private static List<string> SplitTags(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return new List<string>();
        return raw.Split('·', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Distinct(StringComparer.Ordinal)
            .ToList();
    }
}
