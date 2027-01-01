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
        // G2/G3 private authored visual scenes; no ordinary content sync or answer writes.
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS visual_scene_drafts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                question_gid TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
                question_rev INTEGER NOT NULL, question_fingerprint TEXT NOT NULL,
                scene_json TEXT NOT NULL, scene_hash TEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,question_gid,kind)
            );
            CREATE TABLE IF NOT EXISTS visual_scene_versions(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                question_gid TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
                question_rev INTEGER NOT NULL, question_fingerprint TEXT NOT NULL,
                snapshot_json TEXT NOT NULL, snapshot_hash TEXT NOT NULL, published_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,question_gid,kind,revision)
            );
            """);
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS essay_study_drafts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                record_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
                config_revision INTEGER NOT NULL, config_hash TEXT NOT NULL, revision INTEGER NOT NULL,
                payload_json TEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,record_gid,question_gid)
            );
            """);
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS essay_recitation_cards(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                gid TEXT NOT NULL, record_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
                config_revision INTEGER NOT NULL, config_hash TEXT NOT NULL,
                source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, source_revision INTEGER NOT NULL,
                source_hash TEXT NOT NULL, kind TEXT NOT NULL, excerpt TEXT NOT NULL, note TEXT NOT NULL,
                queued BOOLEAN NOT NULL, next_review_at BIGINT NOT NULL, review_count INTEGER NOT NULL,
                last_action TEXT NOT NULL, revision INTEGER NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,gid)
            );
            """);
        db.Database.ExecuteSqlRaw("CREATE INDEX IF NOT EXISTS ix_essay_recitation_record ON essay_recitation_cards(account_id,record_gid,question_gid);");
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS essay_answer_drafts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                record_gid TEXT NOT NULL, question_gid TEXT NOT NULL, text TEXT NOT NULL,
                revision INTEGER NOT NULL, received_at BIGINT NOT NULL, sections_json TEXT NULL,
                PRIMARY KEY(account_id,record_gid,question_gid)
            );
            """);
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS essay_attempts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                record_gid TEXT NOT NULL, client_start_id TEXT NOT NULL,
                paper_gid TEXT NOT NULL, config_revision INTEGER NOT NULL, config_hash TEXT NOT NULL,
                mode TEXT NOT NULL, selection_json TEXT NOT NULL, request_hash TEXT NOT NULL,
                started_at BIGINT NOT NULL, deadline_at BIGINT NOT NULL, state TEXT NOT NULL,
                locked_at BIGINT NOT NULL, lock_reason TEXT NOT NULL, revision INTEGER NOT NULL,
                PRIMARY KEY(account_id,record_gid)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS ux_essay_attempt_start ON essay_attempts(account_id,client_start_id);
            """);
        // Server-owned maths timed attempts; additive on SQLite and PostgreSQL.
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS math_timed_attempts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                record_gid TEXT NOT NULL, client_start_id TEXT NOT NULL, paper_gid TEXT NOT NULL,
                paper_revision INTEGER NOT NULL, paper_hash TEXT NOT NULL, selection_json TEXT NOT NULL,
                started_at BIGINT NOT NULL, deadline_at BIGINT NOT NULL, submitted_at BIGINT NOT NULL,
                revision INTEGER NOT NULL, PRIMARY KEY(account_id,record_gid)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS ux_math_attempt_start ON math_timed_attempts(account_id,client_start_id);
            """);
        // Private original binaries are isolated from ordinary media and JSON sync; both providers.
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS private_answer_page_sets(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                record_gid TEXT NOT NULL REFERENCES records(gid) ON DELETE CASCADE,
                question_gid TEXT NOT NULL, revision INTEGER NOT NULL,
                question_fingerprint TEXT NOT NULL, expected_pages INTEGER NOT NULL,
                frozen_at BIGINT NOT NULL, frozen_answer_rev INTEGER NOT NULL,
                answer_fingerprint TEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,record_gid,question_gid)
            );
            """);
        // Type name differs by provider; no user input reaches this SQL.
        var privateBinaryType = db.Database.IsNpgsql() ? "BYTEA" : "BLOB";
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS private_answer_pages(
                account_id TEXT NOT NULL, record_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
                page_id TEXT NOT NULL, page_order INTEGER NOT NULL, content_type TEXT NOT NULL,
                sha256 TEXT NOT NULL, byte_length BIGINT NOT NULL, received_at BIGINT NOT NULL,
                removed_at BIGINT NOT NULL, original PRIVATE_BINARY_TYPE NOT NULL,
                PRIMARY KEY(account_id,record_gid,question_gid,page_id),
                FOREIGN KEY(account_id,record_gid,question_gid)
                  REFERENCES private_answer_page_sets(account_id,record_gid,question_gid) ON DELETE CASCADE
            );
            """.Replace("PRIVATE_BINARY_TYPE", privateBinaryType));
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS private_answer_transfer_receipts(
                account_id TEXT NOT NULL, record_gid TEXT NOT NULL, question_gid TEXT NOT NULL,
                source_center_id TEXT NOT NULL, source_account_id TEXT NOT NULL,
                source_key_fingerprint TEXT NOT NULL, target_center_id TEXT NOT NULL,
                commitment_fingerprint TEXT NOT NULL, package_sha256 TEXT NOT NULL,
                signed_payload_base64 TEXT NOT NULL, signature_base64 TEXT NOT NULL,
                public_key_pem TEXT NOT NULL, introduced_commitment INTEGER NOT NULL, imported_at BIGINT NOT NULL,
                PRIMARY KEY(account_id, record_gid, question_gid),
                FOREIGN KEY(account_id,record_gid,question_gid)
                  REFERENCES private_answer_page_sets(account_id,record_gid,question_gid) ON DELETE CASCADE
            );
            """);
        // S1 private editor-only essay drafts and immutable snapshots, both providers.
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS essay_configuration_drafts(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                paper_gid TEXT NOT NULL, revision INTEGER NOT NULL, paper_rev INTEGER NOT NULL,
                paper_content_rev INTEGER NOT NULL, configuration_json TEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(account_id,paper_gid)
            );
            CREATE TABLE IF NOT EXISTS essay_configuration_versions(
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                paper_gid TEXT NOT NULL, revision INTEGER NOT NULL, paper_rev INTEGER NOT NULL,
                paper_content_rev INTEGER NOT NULL, snapshot_json TEXT NOT NULL, snapshot_hash TEXT NOT NULL,
                published_at BIGINT NOT NULL, PRIMARY KEY(account_id,paper_gid,revision)
            );
            """);
        // 两种数据库均支持幂等追加任务表，保留原有作答和成绩表。
        db.Database.ExecuteSqlRaw("""
            CREATE TABLE IF NOT EXISTS ai_grading_job_items(
                id TEXT PRIMARY KEY, job_id TEXT NOT NULL, account_id TEXT NOT NULL,
                record_gid TEXT NOT NULL, question_gid TEXT NOT NULL, base_rev INTEGER NOT NULL,
                include_material INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL,
                error_code TEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ai_grading_grants(
                token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                scope TEXT NOT NULL, fingerprint TEXT NOT NULL, expires_at BIGINT NOT NULL, consumed_at BIGINT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_grants_owner_expiry ON ai_grading_grants(account_id, expires_at);
            CREATE INDEX IF NOT EXISTS idx_ai_jobs_owner ON ai_grading_job_items(account_id, job_id);
            CREATE INDEX IF NOT EXISTS idx_ai_jobs_state ON ai_grading_job_items(state, created_at);
            CREATE UNIQUE INDEX IF NOT EXISTS ux_ai_job_active ON ai_grading_job_items(account_id,record_gid,question_gid) WHERE state IN ('queued','running');
            """);
        // Existing V1.X database may have the legacy job table already.
        foreach(var (table,column,sqliteSql,postgresSql) in new[]{
            ("essay_answer_drafts","sections_json","ALTER TABLE essay_answer_drafts ADD COLUMN sections_json TEXT","ALTER TABLE essay_answer_drafts ADD COLUMN IF NOT EXISTS sections_json TEXT"),
            ("ai_grading_job_items","report_mode","ALTER TABLE ai_grading_job_items ADD COLUMN report_mode TEXT NOT NULL DEFAULT 'standard'","ALTER TABLE ai_grading_job_items ADD COLUMN IF NOT EXISTS report_mode TEXT NOT NULL DEFAULT 'standard'"),
            ("ai_grading_job_items","authorized_fingerprint","ALTER TABLE ai_grading_job_items ADD COLUMN authorized_fingerprint TEXT NOT NULL DEFAULT ''","ALTER TABLE ai_grading_job_items ADD COLUMN IF NOT EXISTS authorized_fingerprint TEXT NOT NULL DEFAULT ''"),
            ("ai_grading_job_items","gateway_fingerprint","ALTER TABLE ai_grading_job_items ADD COLUMN gateway_fingerprint TEXT NOT NULL DEFAULT ''","ALTER TABLE ai_grading_job_items ADD COLUMN IF NOT EXISTS gateway_fingerprint TEXT NOT NULL DEFAULT ''"),
            ("ai_grading_job_items","specialized_essay","ALTER TABLE ai_grading_job_items ADD COLUMN specialized_essay INTEGER NOT NULL DEFAULT 0","ALTER TABLE ai_grading_job_items ADD COLUMN IF NOT EXISTS specialized_essay INTEGER NOT NULL DEFAULT 0"),
            ("ai_grading_job_items","essay_material_gids_json","ALTER TABLE ai_grading_job_items ADD COLUMN essay_material_gids_json TEXT NOT NULL DEFAULT '[]'","ALTER TABLE ai_grading_job_items ADD COLUMN IF NOT EXISTS essay_material_gids_json TEXT NOT NULL DEFAULT '[]'")})
        {
            if(db.Database.IsSqlite())
            {
                // PRAGMA output has stable column name index 1. Concurrent startup may race an ALTER;
                // recheck existence rather than swallowing unrelated database errors.
                var connection = db.Database.GetDbConnection();
                var wasClosed = connection.State == System.Data.ConnectionState.Closed;
                if(wasClosed) connection.Open();
                try
                {
                    bool Exists()
                    {
                        using var cmd=connection.CreateCommand();cmd.CommandText=$"PRAGMA table_info({table})";
                        using var reader=cmd.ExecuteReader();
                        while(reader.Read()) if(reader.GetString(1)==column) return true;
                        return false;
                    }
                    if(!Exists())
                    {
                        try{db.Database.ExecuteSqlRaw(sqliteSql);}
                        catch(SqliteException) {if(!Exists()) throw;}
                    }
                }
                finally{if(wasClosed) connection.Close();}
            }
            else db.Database.ExecuteSqlRaw(postgresSql);
        }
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
        // 完整度批量校对：单题单独设置标记 + 批次历史（撤销用）；两种数据库都保证存在。
        var batchHistoryId = db.Database.IsSqlite()
            ? "INTEGER PRIMARY KEY AUTOINCREMENT"
            : "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY";
        db.Database.ExecuteSqlRaw($$"""
            CREATE TABLE IF NOT EXISTS question_batch_overrides(
                account_id TEXT NOT NULL,
                question_gid TEXT NOT NULL,
                paper_gid TEXT NOT NULL DEFAULT '',
                score_manual INTEGER NOT NULL DEFAULT 0,
                type_manual INTEGER NOT NULL DEFAULT 0,
                updated_at BIGINT NOT NULL DEFAULT 0,
                PRIMARY KEY(account_id, question_gid)
            );
            CREATE INDEX IF NOT EXISTS idx_question_batch_overrides_paper
                ON question_batch_overrides(account_id, paper_gid);
            CREATE TABLE IF NOT EXISTS question_batch_history(
                id {{batchHistoryId}},
                account_id TEXT NOT NULL,
                batch_id TEXT NOT NULL DEFAULT '',
                paper_gid TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL DEFAULT '',
                value_text TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL DEFAULT '[]',
                created_at BIGINT NOT NULL DEFAULT 0,
                undone_at BIGINT NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_question_batch_history_paper
                ON question_batch_history(account_id, paper_gid, id DESC);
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
