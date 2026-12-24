using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data;

public static class DatabaseSetup
{
    public static void Configure(DbContextOptionsBuilder options, string? provider, string? connection,
        string path, bool backup = false)
    {
        switch ((provider ?? "sqlite").Trim().ToLowerInvariant())
        {
            case "postgresql" or "postgres" or "pgsql":
                if (string.IsNullOrWhiteSpace(connection))
                    throw new InvalidOperationException("缺少 Db:ConnectionString");
                options.UseNpgsql(connection);
                break;
            case "sqlite":
                options.UseSqlite(new SqliteConnectionStringBuilder
                {
                    DataSource = path,
                    Mode = backup ? SqliteOpenMode.ReadOnly : SqliteOpenMode.ReadWriteCreate,
                }.ToString());
                if (!backup) options.AddInterceptors(new SqlitePragmaInterceptor());
                break;
            default:
                throw new InvalidOperationException("Db:Provider 必须为 sqlite 或 postgresql");
        }
    }

    public static void Initialize(QBankDbContext db)
    {
        db.Database.EnsureCreated();
        // 两种数据库均支持幂等追加任务表，保留原有作答和成绩表。
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS ai_grading_job_items(
                id TEXT PRIMARY KEY, job_id TEXT NOT NULL, account_id TEXT NOT NULL,
                record_gid TEXT NOT NULL, question_gid TEXT NOT NULL, base_rev INTEGER NOT NULL,
                include_material INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL,
                error_code TEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_jobs_owner ON ai_grading_job_items(account_id, job_id);
            CREATE INDEX IF NOT EXISTS idx_ai_jobs_state ON ai_grading_job_items(state, created_at);
            CREATE UNIQUE INDEX IF NOT EXISTS ux_ai_job_active ON ai_grading_job_items(account_id,record_gid,question_gid) WHERE state IN ('queued','running');
            """);
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS learning_clients(
                account_id TEXT NOT NULL, client_id TEXT NOT NULL, name TEXT NOT NULL,
                name_key TEXT NOT NULL, platform TEXT NOT NULL, created_at BIGINT NOT NULL,
                last_seen_at BIGINT NOT NULL, PRIMARY KEY(account_id, client_id)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS ux_learning_client_name ON learning_clients(account_id, name_key);
            """);
        if (!db.Database.IsSqlite())
        {
            db.Database.ExecuteSqlRaw("ALTER TABLE records ADD COLUMN IF NOT EXISTS source_device_id TEXT NOT NULL DEFAULT ''");
            EnsureTeachingSchema(db);
            return;
        }
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.EnsurePaperMetadataColumns();
        EnsureTeachingSchema(db);
        db.Database.ExecuteSqlRaw("PRAGMA journal_mode = WAL;");
    }
    private static void EnsureTeachingSchema(QBankDbContext db)
    {
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS classes(id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL, teacher_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
                created_at BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(teacher_id,status);
            """);
        var columns = new (string Table, string Column, string Definition)[] {
            ("accounts","role","TEXT NOT NULL DEFAULT 'admin'"), ("accounts","display_name","TEXT NOT NULL DEFAULT ''"),
            ("accounts","class_id","TEXT"), ("accounts","status","TEXT NOT NULL DEFAULT 'active'"),
            ("accounts","organization_id","TEXT NOT NULL DEFAULT 'default'"),
            ("accounts","updated_at","BIGINT NOT NULL DEFAULT 0"), ("accounts","password_changed_at","BIGINT NOT NULL DEFAULT 0"),
            ("records","teacher_comment","TEXT NOT NULL DEFAULT ''"), ("records","graded_by","TEXT NOT NULL DEFAULT ''"),
            ("record_answers","teacher_comment","TEXT NOT NULL DEFAULT ''"),
            ("changes","context_gid","TEXT NOT NULL DEFAULT ''")
        };
        var connection = db.Database.GetDbConnection();
        bool wasClosed = connection.State != System.Data.ConnectionState.Open;
        if (wasClosed) connection.Open();
        try {
            foreach (var (table, column, definition) in columns) {
                using var command = connection.CreateCommand();
                if (db.Database.IsSqlite()) {
                    command.CommandText = $"PRAGMA table_info({table})";
                    bool exists = false;
                    using (var reader = command.ExecuteReader()) {
                        while (reader.Read()) if (reader.GetString(1).Equals(column, StringComparison.OrdinalIgnoreCase)) { exists = true; break; }
                    }
                    if (exists) continue;
                    command.CommandText = $"ALTER TABLE {table} ADD COLUMN {column} {definition}";
                } else command.CommandText = $"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} {definition}";
                command.ExecuteNonQuery();
            }
        } finally { if (wasClosed) connection.Close(); }
        db.Database.ExecuteSqlRaw("UPDATE accounts SET display_name=identifier WHERE display_name=''");
        db.Database.ExecuteSqlRaw("UPDATE records SET graded_at=0 WHERE graded_at IS NULL");
        db.Database.ExecuteSqlRaw("CREATE INDEX IF NOT EXISTS idx_accounts_role_class ON accounts(role,class_id,status)");
    }
}