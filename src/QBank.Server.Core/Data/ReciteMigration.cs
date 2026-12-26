using System.Data.Common;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace QBank.Server.Data;

public static class ReciteMigration
{
    // SQLite 和 PostgreSQL 都支持此处的类型及复合外键。仅由显式迁移调用。
    private const string Schema = """
        CREATE TABLE IF NOT EXISTS recite_workspaces(
            account_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
            intro TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
            position INTEGER NOT NULL, rev BIGINT NOT NULL DEFAULT 1, PRIMARY KEY(account_id,id));
        CREATE TABLE IF NOT EXISTS recite_directories(
            account_id TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, parent_id TEXT,
            name TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(account_id,id),
            UNIQUE(account_id,workspace_id,id),
            FOREIGN KEY(account_id,workspace_id) REFERENCES recite_workspaces(account_id,id),
            FOREIGN KEY(account_id,workspace_id,parent_id) REFERENCES recite_directories(account_id,workspace_id,id));
        CREATE TABLE IF NOT EXISTS recite_tags(
            account_id TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, name TEXT NOT NULL,
            kind TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(account_id,id),
            UNIQUE(account_id,workspace_id,id),
            FOREIGN KEY(account_id,workspace_id) REFERENCES recite_workspaces(account_id,id));
        CREATE TABLE IF NOT EXISTS recite_items(
            account_id TEXT NOT NULL, id TEXT NOT NULL, workspace_id TEXT NOT NULL, directory_id TEXT NOT NULL,
            title TEXT NOT NULL, body_json TEXT NOT NULL, position INTEGER NOT NULL,
            rev BIGINT NOT NULL DEFAULT 1, PRIMARY KEY(account_id,id), UNIQUE(account_id,workspace_id,id),
            FOREIGN KEY(account_id,workspace_id,directory_id) REFERENCES recite_directories(account_id,workspace_id,id));
        CREATE TABLE IF NOT EXISTS recite_item_tags(
            account_id TEXT NOT NULL, workspace_id TEXT NOT NULL, item_id TEXT NOT NULL, tag_id TEXT NOT NULL,
            PRIMARY KEY(account_id,item_id,tag_id),
            FOREIGN KEY(account_id,workspace_id,item_id) REFERENCES recite_items(account_id,workspace_id,id) ON DELETE CASCADE,
            FOREIGN KEY(account_id,workspace_id,tag_id) REFERENCES recite_tags(account_id,workspace_id,id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS recite_relations(
            account_id TEXT NOT NULL, first_id TEXT NOT NULL, second_id TEXT NOT NULL,
            PRIMARY KEY(account_id,first_id,second_id), CHECK(first_id < second_id),
            FOREIGN KEY(account_id,first_id) REFERENCES recite_items(account_id,id) ON DELETE CASCADE,
            FOREIGN KEY(account_id,second_id) REFERENCES recite_items(account_id,id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS recite_migrations(
            account_id TEXT NOT NULL, source TEXT NOT NULL, target_id TEXT NOT NULL,
            PRIMARY KEY(account_id,source));
        CREATE TABLE IF NOT EXISTS recite_changes(
            account_id TEXT NOT NULL, seq BIGINT NOT NULL, operation TEXT NOT NULL,
            entity_id TEXT NOT NULL, PRIMARY KEY(account_id,seq));
        """;

    public static async Task<bool> ImportAsync(QBankDbContext db, string accountId,
        CancellationToken cancellation = default,bool prepareContrast=false)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellation);
        await db.Database.ExecuteSqlRawAsync(Schema, cancellation);
        if(prepareContrast)await StudyContrastGroups.EnsureSchemaAsync(db,cancellation);
        var connection = db.Database.GetDbConnection();
        await using var check = connection.CreateCommand();
        check.Transaction = transaction.GetDbTransaction();
        check.CommandText = "SELECT 1 FROM recite_migrations WHERE account_id=@account AND source='v2'";
        AddParameter(check, "@account", accountId);
        if (await check.ExecuteScalarAsync(cancellation) != null) return false;

        var rows = await db.ReciteDocs.AsNoTracking().Where(d => d.AccountId == accountId)
            .ToDictionaryAsync(d => d.Subject, cancellation);
        var docs = new Dictionary<string, JsonObject>();
        foreach (var subject in new[] { "words", "common", "library", "mindmap" })
            docs[subject] = rows.TryGetValue(subject, out var row)
                ? JsonNode.Parse(row.PayloadJson)!.AsObject()
                : ReciteContent.RequiredDefault(subject);
        var data = ReciteImport.ConvertDocuments(docs);
        var commands = new Dictionary<string, DbCommand>();
        async Task Insert(string sql, params object?[] values)
        {
            if (!commands.TryGetValue(sql, out var cmd))
            {
                commands[sql] = cmd = connection.CreateCommand();
                cmd.Transaction = transaction.GetDbTransaction();
                cmd.CommandText = sql;
                AddParameter(cmd, "@a", accountId);
                for (var i = 0; i < values.Length; i++) AddParameter(cmd, "@p" + i, values[i]);
            }
            else
                for (var i = 0; i < values.Length; i++) cmd.Parameters[i + 1].Value = values[i] ?? DBNull.Value;
            await cmd.ExecuteNonQueryAsync(cancellation);
        }
        try
        {
            var position = 0;
            foreach (var w in data.Workspaces)
                await Insert("INSERT INTO recite_workspaces(account_id,id,kind,name,intro,position) VALUES(@a,@p0,@p1,@p2,@p3,@p4)",
                    w.Id, w.Kind, w.Name, w.Intro, position++);
            position = 0;
            foreach (var f in data.Folders)
                await Insert("INSERT INTO recite_directories VALUES(@a,@p0,@p1,@p2,@p3,@p4)",
                    f.Id, f.WorkspaceId, f.ParentId, f.Name, position++);
            position = 0;
            foreach (var t in data.Tags)
                await Insert("INSERT INTO recite_tags VALUES(@a,@p0,@p1,@p2,@p3,@p4)",
                    t.Id, t.WorkspaceId, t.Name, t.Kind, position++);
            position = 0;
            foreach (var i in data.Items)
            {
                await Insert("INSERT INTO recite_items(account_id,id,workspace_id,directory_id,title,body_json,position) VALUES(@a,@p0,@p1,@p2,@p3,@p4,@p5)",
                    i.Id, i.WorkspaceId, i.FolderId, i.Title, i.Body.ToJsonString(), position++);
                foreach (var tag in i.Tags)
                    await Insert("INSERT INTO recite_item_tags VALUES(@a,@p0,@p1,@p2)", i.WorkspaceId, i.Id, tag);
                await Insert("INSERT INTO recite_migrations VALUES(@a,@p0,@p1)", i.Source, i.Id);
            }
            foreach (var link in data.Links)
            {
                var (first, second) = string.CompareOrdinal(link.FirstId, link.SecondId) < 0
                    ? (link.FirstId, link.SecondId) : (link.SecondId, link.FirstId);
                await Insert("INSERT INTO recite_relations VALUES(@a,@p0,@p1)", first, second);
            }
            await Insert("INSERT INTO recite_migrations VALUES(@a,@p0,@p1)", "v2", "complete");
            await Insert("INSERT INTO recite_changes VALUES(@a,1,'snapshot','')");
            await transaction.CommitAsync(cancellation);
            return true;
        }
        finally
        {
            foreach (var cmd in commands.Values) await cmd.DisposeAsync();
        }
    }

    private static void AddParameter(DbCommand cmd, string name, object? value)
    {
        var p = cmd.CreateParameter();
        p.ParameterName = name;
        p.Value = value ?? DBNull.Value;
        cmd.Parameters.Add(p);
    }
}
