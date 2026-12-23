using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class WorkspaceEndpoints
{
    public sealed record CatalogEntry(string Id, string WorkspaceId);
    public sealed record Space(string Id, string Kind, string Name, string Icon, string Color, bool Archived, bool CanDelete);
    public sealed record Folder(string Id, string WorkspaceId, string? ParentId, string Name);
    public sealed record Label(string Id, string WorkspaceId, string Name);
    public sealed record DataRow(string Id, string WorkspaceId, string DirectoryId, string Title, string Body, long Rev);
    public sealed record Assignment(string ItemId, string TagId);
    public sealed record Relation(string FirstId, string SecondId);
    public sealed record Edit(long Cursor, string Action, string? Id, string? WorkspaceId, string? DirectoryId,
        string? Title, string? Kind, string? Icon, string? Color, JsonObject? Body, string[]? Tags, string[]? Links, string? DraftId = null, long? DraftVersion = null, bool ConfirmDelete = false, string[]? Ids = null,
        Dictionary<string, long>? DraftVersions = null);

    public static void MapWorkspaces(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/recite/v2/snapshot", Read);
        app.MapGet("/v1/recite/v2/changes", Read);
        app.MapGet("/v1/recite/v2/drafts", Drafts);
        app.MapPost("/v1/recite/v2/edit", Save);
        app.MapGet("/v2/workspaces/{id}/entries", ReadEntries);
        app.MapGet("/v2/client/workspaces/{id}/entries", ReadEntries);
        app.MapGet("/v2/editor/workspaces/{id}/entries", ReadEntries);
    }


    // V2 列表只读投影。保留 v1/recite/v2 全量快照与同步写入契约。
    // revision + offset 避免内容在翻页时变化导致跳项；分类由主分类和已有附加分类共同决定。
    private static async Task<IResult> ReadEntries(HttpRequest request, QBankDbContext db, string id,
        string? folder, string? q, int? offset, int? limit, long? revision)
    {
        var user = await Api.Auth(request, db, Api.Now());
        if (user is null) return Api.Unauthorized();
        if (!await Enabled(db, user.Id)) return Api.Error(404, "NOT_FOUND", "工作集不存在");
        var account = user.Id;
        var skip = offset ?? 0;
        var take = limit ?? 50;
        if (skip < 0 || take is < 1 or > 200 || (skip > 0 && revision is null) || (q?.Length ?? 0) > 200)
            return Api.Error(400, "VALIDATION_FAILED", "分页 offset/limit/revision 或搜索词不合法");
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var workspace = await db.Database.SqlQuery<Space>($"""
            SELECT id AS "Id",kind AS "Kind",name AS "Name",icon AS "Icon",color AS "Color", TRUE AS "CanDelete",
                COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=w.account_id
                    AND c.entity_id=w.id AND c.operation IN ('archive','restore') ORDER BY seq DESC LIMIT 1),'')='archive' AS "Archived"
            FROM recite_workspaces w WHERE account_id={account} AND id={id}
            """).SingleOrDefaultAsync();
        if (workspace is null) return Api.Error(404, "NOT_FOUND", "工作集不存在");
        var current = await Cursor(db, account);
        if (revision is not null && revision != current)
            return Api.Error(409, "STALE", "工作集已更新，请从第一页重新读取", new { revision = current });
        var folders = await db.Database.SqlQuery<Folder>($"""
            SELECT id AS "Id", workspace_id AS "WorkspaceId", parent_id AS "ParentId", name AS "Name"
            FROM recite_directories WHERE account_id={account} AND workspace_id={id} ORDER BY position,id
            """).ToListAsync();
        if (!string.IsNullOrWhiteSpace(folder) && !folders.Any(x => x.Id == folder))
            return Api.Error(404, "NOT_FOUND", "分类不存在");
        var rows = await db.Database.SqlQuery<DataRow>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",directory_id AS "DirectoryId",
                title AS "Title",body_json AS "Body",rev AS "Rev"
            FROM recite_items WHERE account_id={account} AND workspace_id={id} ORDER BY position,id
            """).ToListAsync();
        var hidden = (await db.Database.SqlQuery<string>($"""
            SELECT entity_id FROM recite_changes WHERE account_id={account} AND operation IN ('hide','show')
            GROUP BY entity_id HAVING MAX(CASE WHEN operation='hide' THEN seq ELSE 0 END)
                > MAX(CASE WHEN operation='show' THEN seq ELSE 0 END)
            """).ToListAsync()).ToHashSet(StringComparer.Ordinal);
        var tags = (await db.Database.SqlQuery<Assignment>($"""
            SELECT item_id AS "ItemId",tag_id AS "TagId" FROM recite_item_tags
            WHERE account_id={account} AND item_id IN (SELECT id FROM recite_items WHERE account_id={account} AND workspace_id={id})
            """).ToListAsync()).ToLookup(t => t.ItemId, t => t.TagId);
        var editor = request.Path.StartsWithSegments("/v2/editor");
        var query = q?.Trim() ?? "";
        var knownFolders = folders.Select(x => x.Id).ToHashSet(StringComparer.Ordinal);
        var results = rows.Where(row => editor || !hidden.Contains(row.Id)).Select(row =>
        {
            var body = JsonNode.Parse(row.Body);
            return new
            {
                row.Id, row.WorkspaceId, row.DirectoryId, row.Title, row.Rev, body,
                directoryIds = new[] { row.DirectoryId }.Concat(AdditionalDirectories(body))
                    .Where(knownFolders.Contains).Distinct(StringComparer.Ordinal).ToArray(),
                tags = tags[row.Id].ToArray(), hidden = hidden.Contains(row.Id),
                customQuestionCount = (body?["customQuestions"] as JsonArray)?.Count ?? 0
            };
        }).Where(row => (string.IsNullOrWhiteSpace(folder) || row.directoryIds.Contains(folder, StringComparer.Ordinal)) &&
            (query.Length == 0 || row.Title.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                (row.body?.ToString() ?? "").Contains(query,StringComparison.OrdinalIgnoreCase)))
            .ToList();
        var page = results.Skip(skip).Take(take).ToArray();
        await tx.CommitAsync();
        return Results.Ok(new { schemaVersion = 2, workspace, revision = current, total = results.Count,
            offset = skip, nextOffset = (int?)((long)skip + page.Length < results.Count ? skip + page.Length : null),
            folders, items = page });
    }

    private const string DraftSchema = """
        CREATE TABLE IF NOT EXISTS recite_drafts(
            account_id TEXT NOT NULL, workspace_id TEXT NOT NULL, id TEXT NOT NULL,
            payload TEXT NOT NULL, version BIGINT NOT NULL,
            PRIMARY KEY(account_id,id),
            FOREIGN KEY(account_id,workspace_id) REFERENCES recite_workspaces(account_id,id) ON DELETE CASCADE)
        """;

    public sealed record DraftRow(string Payload, long Version);
    private static async Task<IResult> Drafts(HttpRequest request, QBankDbContext db)
    {
        var user = await Api.Auth(request, db, Api.Now());
        if (user == null) return Api.Unauthorized();
        if (!await Enabled(db, user.Id)) return Results.NotFound();
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        var exists = db.Database.IsSqlite()
            ? "SELECT count(*) AS \"Value\" FROM sqlite_master WHERE type='table' AND name='recite_drafts'"
            : "SELECT count(*) AS \"Value\" FROM pg_catalog.pg_class WHERE oid=to_regclass('recite_drafts')";
        if (await db.Database.SqlQueryRaw<long>(exists).SingleAsync() == 0) return Results.Ok(Array.Empty<object>());
        var rows = await db.Database.SqlQuery<DraftRow>($"""
            SELECT payload AS "Payload", version AS "Version" FROM recite_drafts WHERE account_id={user.Id}
            """).ToListAsync();
        return Results.Ok(rows.Select(d => new { draft = JsonNode.Parse(d.Payload), d.Version }));
    }

    public static async Task<bool> Enabled(QBankDbContext db, string account)
    {
        var exists = db.Database.IsSqlite()
            ? "SELECT count(*) AS \"Value\" FROM sqlite_master WHERE type='table' AND name='recite_migrations'"
            : "SELECT count(*) AS \"Value\" FROM pg_catalog.pg_class WHERE oid=to_regclass('recite_migrations')";
        return await db.Database.SqlQueryRaw<long>(exists).SingleAsync() > 0 &&
            await db.Database.SqlQuery<int>($"SELECT 1 AS \"Value\" FROM recite_migrations WHERE account_id={account} AND source='v2'").AnyAsync();
    }

    private static Task<long> Cursor(QBankDbContext db, string account) =>
        db.Database.SqlQuery<long>($"SELECT MAX(seq) AS \"Value\" FROM recite_changes WHERE account_id={account}").SingleAsync();

    private static async Task<IResult> Read(HttpRequest request, QBankDbContext db, long? after)
    {
        var user = await Api.Auth(request, db, Api.Now());
        if (user == null) return Api.Unauthorized();
        var a = user.Id;
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        if (!await Enabled(db, a)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var cursor = await Cursor(db, a);
        if (cursor == after) return Results.Ok(new { cursor });
        // 客户端游标超前可能源于恢复旧备份。此时返回全量内容，避免把服务端的回退误判为没有变化。
        var since = after is > 0 && after < cursor ? after.Value : 0;
        if (since > 0 && await db.Database.SqlQuery<long>($"SELECT seq AS \"Value\" FROM recite_changes WHERE account_id={a} AND seq>{since} AND operation='deleteSpace'").AnyAsync())
            since = 0;
        var spaces = await db.Database.SqlQuery<Space>($"""
            SELECT id AS "Id",kind AS "Kind",name AS "Name",icon AS "Icon",color AS "Color", TRUE AS "CanDelete",
                COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=w.account_id
                    AND c.entity_id=w.id AND c.operation IN ('archive','restore') ORDER BY seq DESC LIMIT 1),'')='archive' AS "Archived"
            FROM recite_workspaces w WHERE account_id={a} ORDER BY position,id
            """).ToListAsync();
        var hidden = (await db.Database.SqlQuery<string>($"""
            SELECT entity_id FROM recite_changes WHERE account_id={a} AND operation IN ('hide','show')
            GROUP BY entity_id HAVING MAX(CASE WHEN operation='hide' THEN seq ELSE 0 END)
                > MAX(CASE WHEN operation='show' THEN seq ELSE 0 END)
            """).ToListAsync()).ToHashSet();
        var scope = request.Query["workspaceId"].ToString();
        if (request.Query["catalog"] == "1")
        {
            var entries = await db.Database.SqlQuery<CatalogEntry>($"""
                SELECT id AS "Id",workspace_id AS "WorkspaceId" FROM recite_items WHERE account_id={a}
                """).ToListAsync();
            return Results.Ok(new { cursor, spaces, items = entries.Where(i => !hidden.Contains(i.Id)) });
        }
        if (scope.Length > 0 && !spaces.Any(w => w.Id == scope)) return Results.StatusCode(403);
        var folders = await db.Database.SqlQuery<Folder>($"""
            SELECT id AS "Id", workspace_id AS "WorkspaceId",parent_id AS "ParentId",name AS "Name"
            FROM recite_directories WHERE account_id={a} ORDER BY position,id
            """).ToListAsync();
        var tags = await db.Database.SqlQuery<Label>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",name AS "Name"
            FROM recite_tags WHERE account_id={a} ORDER BY position,id
            """).ToListAsync();
        var rows = await db.Database.SqlQuery<DataRow>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",directory_id AS "DirectoryId",
            title AS "Title",body_json AS "Body",rev AS "Rev"
            FROM recite_items WHERE account_id={a} AND ({scope}='' OR workspace_id={scope}) AND ({since}=0 OR rev>{since}) ORDER BY position,id
            """).ToListAsync();
        var assignments = (await db.Database.SqlQuery<Assignment>($"""
            SELECT item_id AS "ItemId",tag_id AS "TagId" FROM recite_item_tags
            WHERE account_id={a} AND item_id IN (SELECT id FROM recite_items WHERE account_id={a} AND ({scope}='' OR workspace_id={scope}) AND ({since}=0 OR rev>{since}))
            """).ToListAsync()).ToLookup(t => t.ItemId, t => t.TagId);
        var links = await db.Database.SqlQuery<Relation>($"""
            SELECT first_id AS "FirstId",second_id AS "SecondId" FROM recite_relations WHERE account_id={a}
            """).ToListAsync();
        var removed = await db.Database.SqlQuery<string>($"""
            SELECT entity_id FROM recite_changes WHERE account_id={a} AND seq>{since} AND operation='delete'
            """).ToListAsync();
        var items = rows.Where(i => scope.Length == 0 || !hidden.Contains(i.Id)).Select(i =>
        {
            var body = JsonNode.Parse(i.Body);
            // Read and Save both restrict these entries to the authenticated owner.
            return new { i.Id, i.Title, i.WorkspaceId, i.DirectoryId, i.Rev, hidden = hidden.Contains(i.Id), canDelete = true,
                customQuestionCount = (body?["customQuestions"] as JsonArray)?.Count ?? 0,
                body, tags = assignments[i.Id] };
        }).ToArray();
        await tx.CommitAsync();
        if (scope.Length > 0)
        {
            spaces.RemoveAll(w => w.Id != scope);
            folders.RemoveAll(f => f.WorkspaceId != scope);
            tags.RemoveAll(t => t.WorkspaceId != scope);
            var ids = items.Select(i => i.Id).ToHashSet();
            links.RemoveAll(l => !ids.Contains(l.FirstId) || !ids.Contains(l.SecondId));
            removed.Clear();
        }
        return Results.Ok(new { cursor, since, spaces, folders, tags, links, items, removed });
    }

    private static IEnumerable<string> AdditionalDirectories(JsonNode? body) =>
        body is JsonObject obj && obj["additionalDirectoryIds"] is JsonArray ids
            ? ids.OfType<JsonValue>().Select(v => v.TryGetValue<string>(out var id) ? id : null).OfType<string>()
            : [];

    private static bool ValidBody(string kind, JsonObject body)
    {
        static bool Present(JsonNode? value) => value is JsonValue v &&
            v.TryGetValue<string>(out var text) && !string.IsNullOrWhiteSpace(text);
        static bool ValidTree(JsonArray nodes) => nodes.All(node => node is JsonObject n &&
            Present(n["text"]) && (n["children"] == null || n["children"] is JsonArray children && ValidTree(children)));
        if (body.ContainsKey("customQuestions"))
        {
            if (body["customQuestions"] is not JsonArray questions) return false;
            var ids = new HashSet<string>();
            foreach (var node in questions)
            {
                if (node is not JsonObject q || !Present(q["id"]) || !ids.Add(q["id"]!.GetValue<string>()) ||
                    !Present(q["stem"]) || !Present(q["type"]) || !Present(q["answer"]) ||
                    q["options"] is not JsonArray { Count: >= 2 and <= 8 } choices || !choices.All(Present) ||
                    q["explanation"] is not JsonValue explanation || !explanation.TryGetValue<string>(out _)) return false;
                var type = q["type"]!.GetValue<string>();
                var answer = q["answer"]!.GetValue<string>();
                if (type is not ("single" or "multiple" or "judge") ||
                    type == "judge" && choices.Count != 2 ||
                    (type == "multiple" ? answer.Length < 2 : answer.Length != 1) ||
                    answer.Any(c => c < 'A' || c >= 'A' + choices.Count) ||
                    !answer.SequenceEqual(answer.Distinct().Order())) return false;
            }
        }
        if (body["nodes"] != null && (body["nodes"] is not JsonArray nodes || !ValidTree(nodes))) return false;
        if (body["pairs"] != null && (body["pairs"] is not JsonArray pairs ||
            !pairs.All(p => p is JsonObject pair && Present(pair["left"]) && Present(pair["right"])))) return false;
        if (body["answers"] != null && (body["answers"] is not JsonArray answers || !answers.All(Present))) return false;
        return kind switch
        {
            "words" => Present(body["text"]),
            "map" => body["nodes"] is JsonArray { Count: > 0 },
            "pairs" => body["pairs"] is JsonArray { Count: > 0 },
            "qa" => Present(body["answer"]),
            "outline" when body["nodes"] is JsonArray { Count: > 0 } && !Present(body["text"]) => true,
            "cards" or "outline" => Present(body["text"]) &&
                body["text"]!.ToString().Split("____").Length - 1 == (body["answers"]?.AsArray().Count ?? 0),
            _ => false,
        };
    }

    private static async Task<IResult> Save(HttpRequest request, QBankDbContext db, Edit edit)
    {
        var user = await Api.Auth(request, db, Api.Now());
        if (user == null) return Api.Unauthorized();
        var a = user.Id;
        if (!await Enabled(db, a)) return Results.NotFound();
        await using var tx = await db.Database.BeginTransactionAsync();
        // 同一账号的写入串行分配版本号，避免分页同步漏掉先分配后提交的变更。
        if (!db.Database.IsSqlite())
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT source FROM recite_migrations WHERE account_id={a} AND source='v2' FOR UPDATE");
        var cursor = await Cursor(db, a);
        if (edit.Cursor != cursor) return Api.Error(409, "STALE", "内容已更新，请保留草稿后刷新");
        var next = cursor + 1;
        var id = edit.Id ?? Guid.NewGuid().ToString("N");
        var name = edit.Title?.Trim();
        var space = edit.WorkspaceId;
        var folder = edit.DirectoryId;
        IResult Invalid() => Api.Error(400, "INVALID", "类型、目录或条目内容无效");
        if (edit.Action is "hide" or "show" or "deleteItems")
        {
            var deleting = edit.Action == "deleteItems";
            if (edit.Ids is not { Length: > 0 } ids || (deleting && !edit.ConfirmDelete)) return Invalid();
            if (deleting) await db.Database.ExecuteSqlRawAsync(DraftSchema);
            foreach (var itemId in ids.Distinct())
            {
                if (deleting)
                {
                    var expected = edit.DraftVersions?.GetValueOrDefault(itemId) ?? 0;
                    var version = await db.Database.SqlQuery<long>($"SELECT version AS \"Value\" FROM recite_drafts WHERE account_id={a} AND workspace_id={space} AND id={itemId}").SingleOrDefaultAsync();
                    if (version != expected) return Api.Error(409, "STALE_DRAFT", "草稿已更新，请刷新后核对");
                    if (version > 0)
                        await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_drafts WHERE account_id={a} AND workspace_id={space} AND id={itemId}");
                    if (itemId.StartsWith("draft-", StringComparison.Ordinal))
                    {
                        if (version == 0) return Invalid();
                        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({a},{next},'discard',{itemId})");
                        next++;
                        continue;
                    }
                }
                var changed = deleting
                    ? await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_items WHERE account_id={a} AND workspace_id={space} AND id={itemId}")
                    : await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE recite_items SET rev={next} WHERE account_id={a} AND workspace_id={space} AND id={itemId}");
                if (changed != 1) return Invalid();
                var operation = deleting ? "delete" : edit.Action;
                await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({a},{next},{operation},{itemId})");
                next++;
            }
            await tx.CommitAsync();
            return Results.Ok(new { id = space, cursor = next - 1 });
        }
        if (edit.Action is not ("deleteFolder" or "delete" or "archive" or "restore" or "deleteSpace" or "draft" or "discard") && string.IsNullOrWhiteSpace(name)) return Invalid();
        if (edit.Action == "space")
        {
            if (edit.Id != null || edit.Kind is not ("words" or "cards" or "outline" or "map" or "pairs" or "qa")) return Invalid();
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO recite_workspaces(account_id,id,kind,name,intro,icon,color,position)
                VALUES({a},{id},{edit.Kind},{name},'',{edit.Icon ?? ""},{edit.Color ?? ""},2147483647)
                """);
            var root = Guid.NewGuid().ToString("N");
            await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_directories VALUES({a},{root},{id},NULL,'未分类',0)");
        }
        else
        {
            var kind = await db.Database.SqlQuery<string>($"SELECT kind AS \"Value\" FROM recite_workspaces WHERE account_id={a} AND id={space}").SingleOrDefaultAsync();
            if (kind == null) return Invalid();
            if (folder != null)
            {
                var directory = await db.Database.SqlQuery<Folder>($"""
                    SELECT id AS "Id",workspace_id AS "WorkspaceId",parent_id AS "ParentId",name AS "Name"
                    FROM recite_directories WHERE account_id={a} AND workspace_id={space} AND id={folder}
                    """).SingleOrDefaultAsync();
                if (directory == null || edit.Action == "folder" && kind != "outline" &&
                    (kind != "cards" || directory.ParentId != null)) return Invalid();
            }
            if (edit.Action is "draft" or "discard" or "deleteSpace" or "delete" or "item")
            {
                await db.Database.ExecuteSqlRawAsync(DraftSchema);
                var key = edit.DraftId ?? id;
                if (edit.Action != "deleteSpace")
                {
                    if (edit.Action != "item" && key != id) return Invalid();
                    if (edit.Action == "item" && key != id && (edit.Id != null || !key.StartsWith("draft-", StringComparison.Ordinal))) return Invalid();
                    var version = await db.Database.SqlQuery<long>($"SELECT version AS \"Value\" FROM recite_drafts WHERE account_id={a} AND workspace_id={space} AND id={key}").SingleOrDefaultAsync();
                    if (version != (edit.DraftVersion ?? 0)) return Api.Error(409, "STALE_DRAFT", "草稿已在其他设备更新，请刷新后核对");
                    if (edit.Action is "item" or "delete" or "discard")
                        await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_drafts WHERE account_id={a} AND workspace_id={space} AND id={key}");
                }
            }
            switch (edit.Action)
            {
                case "draft":
                    if (edit.Body?["row"] is not JsonObject row || row["title"] is not JsonValue title ||
                        !title.TryGetValue<string>(out var draftTitle) || string.IsNullOrWhiteSpace(draftTitle) ||
                        row["directoryId"] is not JsonValue dir || !dir.TryGetValue<string>(out _) || row["id"]?.ToString() != id ||
                        row["workspaceId"]?.ToString() != space || row["body"] is not JsonObject ||
                        row["tags"] is not JsonArray || edit.Body["links"] is not JsonArray ||
                        edit.Body["fresh"] is not JsonValue fresh || !fresh.TryGetValue<bool>(out var isNew)) return Invalid();
                    if (isNew ? !id.StartsWith("draft-", StringComparison.Ordinal) :
                        !await db.Database.SqlQuery<string>($"SELECT id AS \"Value\" FROM recite_items WHERE account_id={a} AND workspace_id={space} AND id={id}").AnyAsync()) return Invalid();
                    if (await db.Database.ExecuteSqlInterpolatedAsync($"""
                        INSERT INTO recite_drafts(account_id,workspace_id,id,payload,version) VALUES({a},{space},{id},{edit.Body.ToJsonString()},{next})
                        ON CONFLICT(account_id,id) DO UPDATE SET payload=excluded.payload,version=excluded.version
                        WHERE recite_drafts.workspace_id=excluded.workspace_id
                        """) != 1) return Invalid();
                    break;
                case "discard" when edit.DraftVersion > 0:
                    break;
                case "archive" or "restore":
                    id = space!;
                    break;
                case "deleteSpace" when edit.ConfirmDelete:
                    id = space!;
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_items WHERE account_id={a} AND workspace_id={space}");
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_tags WHERE account_id={a} AND workspace_id={space}");
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_directories WHERE account_id={a} AND workspace_id={space}");
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_workspaces WHERE account_id={a} AND id={space}");
                    break;
                case "deleteFolder" when edit.ConfirmDelete && edit.Id != null && id != folder:
                    var source = await db.Database.SqlQuery<Folder>($"""
                        SELECT id AS "Id",workspace_id AS "WorkspaceId",parent_id AS "ParentId",name AS "Name"
                        FROM recite_directories WHERE account_id={a} AND workspace_id={space} AND id={id}
                        """).SingleOrDefaultAsync();
                    if (source == null) return Invalid();
                    await db.Database.ExecuteSqlRawAsync(DraftSchema);
                    var drafts = await db.Database.SqlQuery<DraftRow>($"""
                        SELECT d.payload AS "Payload",d.version AS "Version" FROM recite_drafts d
                        WHERE d.account_id={a} AND d.workspace_id={space}
                        """).ToListAsync();
                    var wordRows = kind == "words" ? await db.Database.SqlQuery<DataRow>($"""
                        SELECT id AS "Id",workspace_id AS "WorkspaceId",directory_id AS "DirectoryId",
                        title AS "Title",body_json AS "Body",rev AS "Rev"
                        FROM recite_items WHERE account_id={a} AND workspace_id={space}
                        """).ToListAsync() : [];
                    var related = wordRows.Select(row => (Row: row, Body: JsonNode.Parse(row.Body) as JsonObject))
                        .Where(x => AdditionalDirectories(x.Body).Contains(id) ||
                            (x.Row.DirectoryId == id && folder != null && AdditionalDirectories(x.Body).Contains(folder)))
                        .ToList();
                    if (drafts.Any(d =>
                    {
                        var row = JsonNode.Parse(d.Payload)?["row"];
                        return row?["directoryId"]?.ToString() == id || AdditionalDirectories(row?["body"]).Contains(id) ||
                            related.Any(x => x.Row.Id == row?["id"]?.ToString());
                    }) ||
                        await db.Database.SqlQuery<int>($"""
                            SELECT 1 AS "Value" FROM recite_items i JOIN recite_drafts d
                            ON d.account_id=i.account_id AND d.workspace_id=i.workspace_id AND d.id=i.id
                            WHERE i.account_id={a} AND i.workspace_id={space} AND i.directory_id={id}
                            """).AnyAsync())
                        return Api.Error(409, "FOLDER_DRAFT", "分类中有未发布的草稿，请先发布或丢弃草稿");
                    if (folder == null && await db.Database.SqlQuery<int>($"SELECT 1 AS \"Value\" FROM recite_items WHERE account_id={a} AND workspace_id={space} AND directory_id={id}").AnyAsync())
                        return Api.Error(400, "FOLDER_REQUIRED", "请选择接收条目的分类");
                    if (folder != null)
                        await db.Database.ExecuteSqlInterpolatedAsync($"""
                            UPDATE recite_items SET directory_id={folder},rev={next}
                            WHERE account_id={a} AND workspace_id={space} AND directory_id={id}
                            """);
                    foreach (var (word, body) in related)
                    {
                        var primary = word.DirectoryId == id ? folder : word.DirectoryId;
                        var remaining = AdditionalDirectories(body).Where(v => v != id && v != primary);
                        body!["additionalDirectoryIds"] = new JsonArray(remaining.Select(v => (JsonNode?)JsonValue.Create(v)).ToArray());
                        var updated = body.ToJsonString();
                        await db.Database.ExecuteSqlInterpolatedAsync($"""
                            UPDATE recite_items SET body_json={updated},rev={next}
                            WHERE account_id={a} AND workspace_id={space} AND id={word.Id}
                            """);
                    }
                    await db.Database.ExecuteSqlInterpolatedAsync($"""
                        UPDATE recite_directories SET parent_id={source.ParentId}
                        WHERE account_id={a} AND workspace_id={space} AND parent_id={id}
                        """);
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_directories WHERE account_id={a} AND workspace_id={space} AND id={id}");
                    break;
                case "folder" when edit.Id == null:
                    await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_directories VALUES({a},{id},{space},{folder},{name},2147483647)");
                    break;
                case "tag" when edit.Id == null:
                    await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_tags VALUES({a},{id},{space},{name},'',2147483647)");
                    break;
                case "delete":
                    if (await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_items WHERE account_id={a} AND workspace_id={space} AND id={id}") != 1) return Invalid();
                    break;
                case "item" when edit.Body != null && folder != null:
                    if (!ValidBody(kind, edit.Body))
                        return Api.Error(400, "INVALID_BODY", "请检查自定义题、正文、挖空答案数量、导图节点或配对两侧是否完整");
                    if (edit.Body.ContainsKey("additionalDirectoryIds"))
                    {
                        if (kind != "words" || edit.Body["additionalDirectoryIds"] is not JsonArray categories) return Invalid();
                        var extra = AdditionalDirectories(edit.Body).ToHashSet(StringComparer.Ordinal);
                        if (extra.Count != categories.Count || extra.Remove(folder)) return Invalid();
                        var all = await db.Database.SqlQuery<string>($"""
                            SELECT id AS "Value" FROM recite_directories WHERE account_id={a} AND workspace_id={space}
                            """).ToListAsync();
                        if (!extra.IsSubsetOf(all)) return Invalid();
                    }
                    var json = edit.Body.ToJsonString();
                    if (edit.Id == null)
                        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_items VALUES({a},{id},{space},{folder},{name},{json},2147483647,{next})");
                    else if (await db.Database.ExecuteSqlInterpolatedAsync($"""
                        UPDATE recite_items SET directory_id={folder},title={name},body_json={json},rev={next}
                        WHERE account_id={a} AND workspace_id={space} AND id={id}
                        """) != 1) return Invalid();
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_item_tags WHERE account_id={a} AND item_id={id}");
                    foreach (var tag in (edit.Tags ?? []).Distinct())
                        if (await db.Database.ExecuteSqlInterpolatedAsync($"""
                            INSERT INTO recite_item_tags SELECT account_id,workspace_id,{id},id FROM recite_tags
                            WHERE account_id={a} AND workspace_id={space} AND id={tag}
                            """) != 1) return Invalid();
                    await db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM recite_relations WHERE account_id={a} AND (first_id={id} OR second_id={id})");
                    foreach (var other in (edit.Links ?? []).Distinct())
                    {
                        if (other == id) return Invalid();
                        var (left, right) = string.CompareOrdinal(id, other) < 0 ? (id, other) : (other, id);
                        if (await db.Database.ExecuteSqlInterpolatedAsync($"""
                            INSERT INTO recite_relations SELECT account_id,{left},{right} FROM recite_items
                            WHERE account_id={a} AND id={other}
                            """) != 1) return Invalid();
                    }
                    break;
                default: return Invalid();
            }
        }
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({a},{next},{edit.Action},{id})");
        await tx.CommitAsync();
        return Results.Ok(new { id, cursor = next });
    }
}
