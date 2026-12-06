using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data;

/// <summary>
/// SQLite 数据模型，对应 docs/21 的逻辑模型。
/// 表名 / 列名保持 snake_case，旧库可以直接复用；实体定义见 Data/Entities。
/// </summary>
public sealed class QBankDbContext(DbContextOptions<QBankDbContext> options) : DbContext(options)
{
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<ClassRoom> Classes => Set<ClassRoom>();
    public DbSet<Token> Tokens => Set<Token>();
    public DbSet<Library> Libraries => Set<Library>();
    public DbSet<PaperSet> PaperSets => Set<PaperSet>();
    public DbSet<Paper> Papers => Set<Paper>();
    public DbSet<Question> Questions => Set<Question>();
    public DbSet<Snapshot> Snapshots => Set<Snapshot>();
    public DbSet<SnapshotFile> SnapshotFiles => Set<SnapshotFile>();
    public DbSet<Change> Changes => Set<Change>();
    public DbSet<MediaFile> MediaFiles => Set<MediaFile>();
    public DbSet<LessonScriptRow> LessonScripts => Set<LessonScriptRow>();
    public DbSet<IdempotencyKey> IdempotencyKeys => Set<IdempotencyKey>();
    public DbSet<NoteRow> Notes => Set<NoteRow>();
    public DbSet<FavoriteRow> Favorites => Set<FavoriteRow>();
    public DbSet<Revision> Revisions => Set<Revision>();
    public DbSet<RecordRow> Records => Set<RecordRow>();
    public DbSet<RecordAnswerRow> RecordAnswers => Set<RecordAnswerRow>();
    public DbSet<AuditLogRow> AuditLogs => Set<AuditLogRow>();
    public DbSet<ImportRow> Imports => Set<ImportRow>();
    public DbSet<DeviceRow> Devices => Set<DeviceRow>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<Account>().HasIndex(a => a.Identifier).IsUnique();
        model.Entity<Account>().HasIndex(a => new { a.Role, a.ClassId, a.Status });
        model.Entity<ClassRoom>().HasIndex(c => new { c.TeacherId, c.Status });
        model.Entity<PaperSet>().HasIndex(s => s.LibraryGid);
        model.Entity<Paper>().HasIndex(p => p.SetGid);
        model.Entity<Question>().HasIndex(q => new { q.PaperGid, q.Position });
        model.Entity<Snapshot>().HasIndex(s => new { s.AccountId, s.CreatedAt });
        model.Entity<SnapshotFile>().HasIndex(s => new { s.AccountId, s.CreatedAt });
        model.Entity<Change>().HasIndex(c => new { c.AccountId, c.Seq });
        model.Entity<MediaFile>().HasIndex(f => new { f.AccountId, f.CreatedAt });
        model.Entity<LessonScriptRow>().HasIndex(s => new { s.AccountId, s.UpdatedAt });
        model.Entity<IdempotencyKey>().HasKey(k => new { k.AccountId, k.Key });
        model.Entity<NoteRow>().HasKey(n => new { n.AccountId, n.QuestionGid });
        model.Entity<FavoriteRow>().HasKey(f => new { f.AccountId, f.QuestionGid });
        model.Entity<Revision>().HasIndex(r => new { r.AccountId, r.Entity, r.Gid, r.Rev });
        model.Entity<RecordRow>().HasIndex(r => new { r.AccountId, r.SubmittedAt });
        model.Entity<RecordAnswerRow>().HasKey(a => new { a.RecordGid, a.QuestionGid });
        model.Entity<AuditLogRow>().HasIndex(a => new { a.AccountId, a.Id });
        model.Entity<ImportRow>().HasIndex(i => new { i.AccountId, i.CreatedAt });
        model.Entity<DeviceRow>().HasIndex(d => new { d.AccountId, d.CreatedAt });
    }

    /// <summary>
    /// EnsureCreated 不会给已存在的库补表，增量表单独幂等补齐，
    /// 这样从旧版服务端升级时不用手工迁移。
    /// </summary>
    public void EnsureExtraSchema()
    {
        Database.ExecuteSqlRaw("""
        CREATE TABLE IF NOT EXISTS media_files(
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          kind TEXT NOT NULL DEFAULT 'image',
          bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL DEFAULT '',
          storage_path TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_media_files_account ON media_files(account_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS lesson_scripts(
          question_gid TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          script_json TEXT NOT NULL,
          content_version TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_lesson_scripts_account ON lesson_scripts(account_id, updated_at DESC);
        CREATE TABLE IF NOT EXISTS idempotency_keys(
          account_id TEXT NOT NULL,
          key TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY(account_id, key)
        );
        CREATE TABLE IF NOT EXISTS notes(
          question_gid TEXT NOT NULL,
          account_id TEXT NOT NULL,
          text TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(account_id, question_gid)
        );
        CREATE TABLE IF NOT EXISTS favorites(
          question_gid TEXT NOT NULL,
          account_id TEXT NOT NULL,
          value INTEGER NOT NULL DEFAULT 0,
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(account_id, question_gid)
        );
        CREATE TABLE IF NOT EXISTS revisions(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          entity TEXT NOT NULL,
          gid TEXT NOT NULL,
          rev INTEGER NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '',
          actor_device_id TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_revisions_entity ON revisions(account_id, entity, gid, rev DESC);
        CREATE TABLE IF NOT EXISTS records(
          gid TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          paper_gid TEXT NOT NULL DEFAULT '',
          paper_name TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT '',
          scope TEXT NOT NULL DEFAULT '',
          started_at INTEGER NOT NULL DEFAULT 0,
          submitted_at INTEGER NOT NULL DEFAULT 0,
          duration_sec INTEGER NOT NULL DEFAULT 0,
          score REAL NOT NULL DEFAULT 0,
          full_score REAL NOT NULL DEFAULT 0,
          correct_rate REAL NOT NULL DEFAULT 0,
          marked_json TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS record_answers(
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          user_answer TEXT NOT NULL DEFAULT '',
          earned REAL NOT NULL DEFAULT 0,
          full REAL NOT NULL DEFAULT 0,
          correct INTEGER NOT NULL DEFAULT 0,
          partial INTEGER NOT NULL DEFAULT 0,
          pending INTEGER NOT NULL DEFAULT 0,
          pending_review INTEGER NOT NULL DEFAULT 0,
          review_status TEXT NOT NULL DEFAULT '',
          self_earned REAL,
          rubric_scores_json TEXT,
          ai_suggestion_json TEXT,
          answer_state_json TEXT,
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(record_gid, question_gid)
        );
        CREATE TABLE IF NOT EXISTS audit_logs(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          device_id TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL DEFAULT '',
          entity TEXT NOT NULL DEFAULT '',
          gid TEXT NOT NULL DEFAULT '',
          result TEXT NOT NULL DEFAULT '',
          detail_json TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS imports(
          import_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          device_id TEXT NOT NULL DEFAULT '',
          file_name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'parsing',
          candidates_json TEXT NOT NULL DEFAULT '[]',
          issues_json TEXT NOT NULL DEFAULT '[]',
          error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS devices(
          device_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          device_name TEXT NOT NULL DEFAULT '',
          platform TEXT NOT NULL DEFAULT '',
          app_version TEXT NOT NULL DEFAULT '',
          token TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT 0,
          last_seen_at INTEGER NOT NULL DEFAULT 0,
          revoked_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS changes(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          entity TEXT NOT NULL,
          gid TEXT NOT NULL,
          context_gid TEXT NOT NULL DEFAULT '',
          op TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_changes_account_seq ON changes(account_id, seq);
        CREATE TABLE IF NOT EXISTS classes(
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL DEFAULT 'default',
          name TEXT NOT NULL DEFAULT '',
          teacher_id TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(teacher_id, status);
        """);

        // SQLite 不支持 ADD COLUMN IF NOT EXISTS；先读 table_info，再逐列补齐。
        AddMissingColumns("accounts", new Dictionary<string, string>
        {
            ["identifier"] = "TEXT NOT NULL DEFAULT ''",
            ["password_hash"] = "TEXT NOT NULL DEFAULT ''",
            ["created_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["role"] = "TEXT NOT NULL DEFAULT 'admin'",
            ["display_name"] = "TEXT NOT NULL DEFAULT ''",
            ["class_id"] = "TEXT",
            ["status"] = "TEXT NOT NULL DEFAULT 'active'",
            ["organization_id"] = "TEXT NOT NULL DEFAULT 'default'",
            ["updated_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["password_changed_at"] = "INTEGER NOT NULL DEFAULT 0",
        });
        AddMissingColumns("records", new Dictionary<string, string>
        {
            ["paper_gid"] = "TEXT NOT NULL DEFAULT ''",
            ["paper_name"] = "TEXT NOT NULL DEFAULT ''",
            ["name"] = "TEXT NOT NULL DEFAULT ''",
            ["mode"] = "TEXT NOT NULL DEFAULT ''",
            ["status"] = "TEXT NOT NULL DEFAULT ''",
            ["scope"] = "TEXT NOT NULL DEFAULT ''",
            ["started_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["submitted_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["duration_sec"] = "INTEGER NOT NULL DEFAULT 0",
            ["score"] = "REAL NOT NULL DEFAULT 0",
            ["full_score"] = "REAL NOT NULL DEFAULT 0",
            ["correct_rate"] = "REAL NOT NULL DEFAULT 0",
            ["marked_json"] = "TEXT NOT NULL DEFAULT ''",
            ["rev"] = "INTEGER NOT NULL DEFAULT 1",
            ["updated_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["teacher_comment"] = "TEXT NOT NULL DEFAULT ''",
            ["graded_at"] = "INTEGER",
            ["graded_by"] = "TEXT NOT NULL DEFAULT ''",
            ["grading_status"] = "TEXT NOT NULL DEFAULT ''",
        });
        AddMissingColumns("record_answers", new Dictionary<string, string>
        {
            ["record_gid"] = "TEXT NOT NULL DEFAULT ''",
            ["position"] = "INTEGER NOT NULL DEFAULT 0",
            ["user_answer"] = "TEXT NOT NULL DEFAULT ''",
            ["earned"] = "REAL NOT NULL DEFAULT 0",
            ["full"] = "REAL NOT NULL DEFAULT 0",
            ["correct"] = "INTEGER NOT NULL DEFAULT 0",
            ["partial"] = "INTEGER NOT NULL DEFAULT 0",
            ["pending"] = "INTEGER NOT NULL DEFAULT 0",
            ["pending_review"] = "INTEGER NOT NULL DEFAULT 0",
            ["review_status"] = "TEXT NOT NULL DEFAULT ''",
            ["self_earned"] = "REAL",
            ["rubric_scores_json"] = "TEXT",
            ["ai_suggestion_json"] = "TEXT",
            ["answer_state_json"] = "TEXT",
            ["rev"] = "INTEGER NOT NULL DEFAULT 1",
            ["updated_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["teacher_comment"] = "TEXT NOT NULL DEFAULT ''",
        });
        AddMissingColumns("audit_logs", new Dictionary<string, string>
        {
            ["account_id"] = "TEXT NOT NULL DEFAULT ''",
            ["device_id"] = "TEXT NOT NULL DEFAULT ''",
            ["action"] = "TEXT NOT NULL DEFAULT ''",
            ["entity"] = "TEXT NOT NULL DEFAULT ''",
            ["gid"] = "TEXT NOT NULL DEFAULT ''",
            ["result"] = "TEXT NOT NULL DEFAULT ''",
            ["detail_json"] = "TEXT NOT NULL DEFAULT ''",
            ["created_at"] = "INTEGER NOT NULL DEFAULT 0",
        });
        AddMissingColumns("imports", new Dictionary<string, string>
        {
            ["account_id"] = "TEXT NOT NULL DEFAULT ''",
            ["device_id"] = "TEXT NOT NULL DEFAULT ''",
            ["file_name"] = "TEXT NOT NULL DEFAULT ''",
            ["status"] = "TEXT NOT NULL DEFAULT 'parsing'",
            ["candidates_json"] = "TEXT NOT NULL DEFAULT '[]'",
            ["issues_json"] = "TEXT NOT NULL DEFAULT '[]'",
            ["error"] = "TEXT NOT NULL DEFAULT ''",
            ["created_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["updated_at"] = "INTEGER NOT NULL DEFAULT 0",
        });
        AddMissingColumns("devices", new Dictionary<string, string>
        {
            ["account_id"] = "TEXT NOT NULL DEFAULT ''",
            ["device_name"] = "TEXT NOT NULL DEFAULT ''",
            ["platform"] = "TEXT NOT NULL DEFAULT ''",
            ["app_version"] = "TEXT NOT NULL DEFAULT ''",
            ["token"] = "TEXT NOT NULL DEFAULT ''",
            ["created_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["last_seen_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["revoked_at"] = "INTEGER NOT NULL DEFAULT 0",
        });
        AddMissingColumns("changes", new Dictionary<string, string>
        {
            ["entity"] = "TEXT NOT NULL DEFAULT ''",
            ["gid"] = "TEXT NOT NULL DEFAULT ''",
            ["op"] = "TEXT NOT NULL DEFAULT ''",
            ["rev"] = "INTEGER NOT NULL DEFAULT 1",
            ["updated_at"] = "INTEGER NOT NULL DEFAULT 0",
            ["context_gid"] = "TEXT NOT NULL DEFAULT ''",
        });
        Database.ExecuteSqlRaw("""
            CREATE INDEX IF NOT EXISTS idx_accounts_role_class
              ON accounts(role, class_id, status);
            CREATE INDEX IF NOT EXISTS idx_records_account ON records(account_id, submitted_at DESC);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_account ON audit_logs(account_id, id DESC);
            CREATE INDEX IF NOT EXISTS idx_imports_account ON imports(account_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id, created_at DESC);
            """);

        // 旧版单用户账号直接成为管理员；姓名缺失时用登录名兜底。
        Database.ExecuteSqlRaw("""
            UPDATE accounts SET role='admin' WHERE role IS NULL OR role='';
            UPDATE accounts SET status='active' WHERE status IS NULL OR status='';
            UPDATE accounts SET organization_id='default'
              WHERE organization_id IS NULL OR organization_id='';
            UPDATE accounts SET display_name=identifier
              WHERE display_name IS NULL OR display_name='';
            UPDATE accounts SET updated_at=created_at WHERE updated_at=0;
            """);
    }

    private void AddMissingColumns(string table, IReadOnlyDictionary<string, string> columns)
    {
        using var connection = Database.GetDbConnection();
        var shouldClose = connection.State != System.Data.ConnectionState.Open;
        if (shouldClose) connection.Open();
        try
        {
            using var command = connection.CreateCommand();
            command.CommandText = $"PRAGMA table_info('{table}')";
            using var reader = command.ExecuteReader();
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            while (reader.Read()) names.Add(reader.GetString(1));
            reader.Close();
            foreach (var (name, definition) in columns)
            {
                if (names.Contains(name)) continue;
                using var alter = connection.CreateCommand();
                alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {name} {definition}";
                alter.ExecuteNonQuery();
            }
        }
        finally
        {
            if (shouldClose) connection.Close();
        }
    }
}
