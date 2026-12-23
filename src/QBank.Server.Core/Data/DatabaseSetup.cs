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
        if (!db.Database.IsSqlite()) return;
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.EnsurePaperMetadataColumns();
        db.Database.ExecuteSqlRaw("PRAGMA journal_mode = WAL;");
    }
}
