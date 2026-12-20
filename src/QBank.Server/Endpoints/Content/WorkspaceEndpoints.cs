using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class WorkspaceEndpoints
{
    public sealed record CatalogEntry(string Id, string WorkspaceId);
    public sealed record Space(string Id, string Kind, string Name, string Icon, string Color);
    public sealed record Folder(string Id, string WorkspaceId, string? ParentId, string Name);
    public sealed record Label(string Id, string WorkspaceId, string Name);
    public sealed record DataRow(string Id, string WorkspaceId, string DirectoryId, string Title, string Body, long Rev);
    public sealed record Assignment(string ItemId, string TagId);
    public sealed record Relation(string FirstId, string SecondId);
    public sealed record Edit(long Cursor, string Action, string? Id, string? WorkspaceId, string? DirectoryId,
        string? Title, string? Kind, string? Icon, string? Color, JsonObject? Body, string[]? Tags, string[]? Links);

    public static void MapWorkspaces(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/recite/v2/snapshot", Read);
        app.MapGet("/v1/recite/v2/changes", Read);
        app.MapPost("/v1/recite/v2/edit", Save);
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
        var spaces = await db.Database.SqlQuery<Space>($"""
            SELECT id AS "Id",kind AS "Kind",name AS "Name",icon AS "Icon",color AS "Color"
            FROM recite_workspaces WHERE account_id={a} ORDER BY position,id
            """).ToListAsync();
        var scope = request.Query["workspaceId"].ToString();
        if (request.Query["catalog"] == "1")
        {
            var entries = await db.Database.SqlQuery<CatalogEntry>($"""
                SELECT id AS "Id",workspace_id AS "WorkspaceId" FROM recite_items WHERE account_id={a}
                """).ToListAsync();
            return Results.Ok(new { cursor, spaces, items = entries });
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
        var items = rows.Select(i => new { i.Id, i.Title, i.WorkspaceId, i.DirectoryId, i.Rev,
            body = JsonNode.Parse(i.Body), tags = assignments[i.Id] }).ToArray();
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

    private static bool ValidBody(string kind, JsonObject body)
    {
        static bool Present(JsonNode? value) => value is JsonValue v &&
            v.TryGetValue<string>(out var text) && !string.IsNullOrWhiteSpace(text);
        static bool ValidTree(JsonArray nodes) => nodes.All(node => node is JsonObject n &&
            Present(n["text"]) && (n["children"] == null || n["children"] is JsonArray children && ValidTree(children)));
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
        if (edit.Action != "delete" && string.IsNullOrWhiteSpace(name)) return Invalid();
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
            switch (edit.Action)
            {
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
                        return Api.Error(400, "INVALID_BODY", "请检查正文、挖空答案数量、导图节点或配对两侧是否完整");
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
