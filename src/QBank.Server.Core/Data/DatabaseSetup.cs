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
        db.Database.ExecuteSqlRaw(StudyRestoreGeneration.Schema);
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
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS web_state(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                key TEXT NOT NULL, value TEXT, rev INTEGER NOT NULL,
                PRIMARY KEY(account_id,key)
            );
            CREATE TABLE IF NOT EXISTS calc_sessions(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL, rev INTEGER NOT NULL, seq BIGINT NOT NULL,
                finished_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, deleted_at BIGINT NOT NULL,
                source_device_id TEXT NOT NULL, payload_json TEXT NOT NULL,
                PRIMARY KEY(account_id, gid)
            );
            CREATE INDEX IF NOT EXISTS idx_calc_sessions_finished ON calc_sessions(account_id, finished_at);
            CREATE INDEX IF NOT EXISTS idx_changes_study ON changes(account_id, entity, seq);
            CREATE INDEX IF NOT EXISTS idx_revisions_study ON revisions(account_id, entity, rev DESC);
            CREATE TABLE IF NOT EXISTS study_pace_profile_dependencies(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL,PRIMARY KEY(account_id,gid)
            );
            CREATE TABLE IF NOT EXISTS pace_profiles(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL, rev INTEGER NOT NULL, seq BIGINT NOT NULL,
                updated_at BIGINT NOT NULL, deleted_at BIGINT NOT NULL,
                payload_json TEXT NOT NULL, PRIMARY KEY(account_id,gid)
            );
            CREATE TABLE IF NOT EXISTS pace_results(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL, record_gid TEXT NOT NULL, rev INTEGER NOT NULL, seq BIGINT NOT NULL,
                updated_at BIGINT NOT NULL, deleted_at BIGINT NOT NULL,
                payload_json TEXT NOT NULL, PRIMARY KEY(account_id,gid)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS ux_pace_results_record ON pace_results(account_id,record_gid);
            CREATE TABLE IF NOT EXISTS contrast_sessions(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL, rev INTEGER NOT NULL, seq BIGINT NOT NULL,
                finished_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,deleted_at BIGINT NOT NULL,
                source TEXT NOT NULL,group_gid TEXT NOT NULL,content_rev BIGINT NOT NULL,
                content_hash TEXT NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(account_id,gid)
            );
            CREATE INDEX IF NOT EXISTS idx_contrast_sessions_finished ON contrast_sessions(account_id,finished_at);
            CREATE INDEX IF NOT EXISTS idx_contrast_sessions_group ON contrast_sessions(account_id,source,group_gid,content_rev);
            CREATE TABLE IF NOT EXISTS study_contrast_proof_key(
                id INTEGER PRIMARY KEY CHECK(id=1),secret TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS study_push_receipts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                key TEXT NOT NULL, request_hash TEXT NOT NULL, response_json TEXT NOT NULL,
                created_at BIGINT NOT NULL, PRIMARY KEY(account_id,key)
            );
            """);
        // Do not migrate legacy recite data on startup. Only provision explicit group storage
        // when the existing workspace schema is already present.
        var hasWorkspace=db.Database.IsSqlite()
            ? db.Database.SqlQueryRaw<long>("SELECT COUNT(*) AS \"Value\" FROM sqlite_master WHERE type='table' AND name='recite_workspaces'").Single()>0
            : db.Database.SqlQueryRaw<long>("SELECT COUNT(*) AS \"Value\" FROM pg_catalog.pg_class WHERE oid=to_regclass('recite_workspaces')").Single()>0;
        if(hasWorkspace)StudyContrastGroups.EnsureSchemaAsync(db).GetAwaiter().GetResult();
        if (!db.Database.IsSqlite())
        {
            db.Database.ExecuteSqlRaw("ALTER TABLE records ADD COLUMN IF NOT EXISTS source_device_id TEXT NOT NULL DEFAULT ''");
            // 新实体专属清理：原成绩等其他实体的账号删除语义不变。
            db.Database.ExecuteSqlRaw("""
                CREATE OR REPLACE FUNCTION qbank_cleanup_study_account() RETURNS trigger AS $qbank$
                BEGIN
                    DELETE FROM contrast_sessions WHERE account_id = OLD.id;
                    DELETE FROM study_pace_profile_dependencies WHERE account_id = OLD.id;
                    DELETE FROM pace_profiles WHERE account_id = OLD.id;
                    DELETE FROM pace_results WHERE account_id = OLD.id;
                    DELETE FROM calc_sessions WHERE account_id = OLD.id;
                    DELETE FROM study_push_receipts WHERE account_id = OLD.id;
                    DELETE FROM changes WHERE account_id = OLD.id AND entity IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
                    DELETE FROM revisions WHERE account_id = OLD.id AND entity IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
                    DELETE FROM audit_logs WHERE account_id = OLD.id AND lower(trim(entity)) IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
                    RETURN OLD;
                END;
                $qbank$ LANGUAGE plpgsql;
                CREATE OR REPLACE TRIGGER qbank_cleanup_study_account
                AFTER DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION qbank_cleanup_study_account();
                """);
            return;
        }
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.EnsurePaperMetadataColumns();
        db.Database.ExecuteSqlRaw("""
            DROP TRIGGER IF EXISTS qbank_cleanup_study_account;
            CREATE TRIGGER qbank_cleanup_study_account AFTER DELETE ON accounts
            BEGIN
                DELETE FROM contrast_sessions WHERE account_id = OLD.id;
                DELETE FROM study_pace_profile_dependencies WHERE account_id = OLD.id;
                DELETE FROM pace_profiles WHERE account_id = OLD.id;
                DELETE FROM pace_results WHERE account_id = OLD.id;
                DELETE FROM calc_sessions WHERE account_id = OLD.id;
                DELETE FROM study_push_receipts WHERE account_id = OLD.id;
                DELETE FROM changes WHERE account_id = OLD.id AND entity IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
                DELETE FROM revisions WHERE account_id = OLD.id AND entity IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
                DELETE FROM audit_logs WHERE account_id = OLD.id AND lower(trim(entity)) IN ('calc_session','study_plan','pace_profile','pace_result','contrast_session');
            END;
            """);
        db.Database.ExecuteSqlRaw("PRAGMA journal_mode = WAL;");
    }
}
