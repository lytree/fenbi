using System.Data;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data;

/// <summary>
/// SQLite 数据模型，对应 docs/21 的逻辑模型。
/// 表名 / 列名保持 snake_case，旧库可以直接复用；实体定义见 Data/Entities。
/// </summary>
public sealed class QBankDbContext(DbContextOptions<QBankDbContext> options) : DbContext(options)
{
    public DbSet<Account> Accounts => Set<Account>();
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
    public DbSet<WebState> WebStates => Set<WebState>();
    public DbSet<Revision> Revisions => Set<Revision>();
    public DbSet<PaperVersion> PaperVersions => Set<PaperVersion>();
    public DbSet<RecordRow> Records => Set<RecordRow>();
    public DbSet<RecordAnswerRow> RecordAnswers => Set<RecordAnswerRow>();
    public DbSet<AiGradingJobItem> AiGradingJobItems => Set<AiGradingJobItem>();
    public DbSet<AiGradingGrant> AiGradingGrants => Set<AiGradingGrant>();
    public DbSet<RecordItemRow> RecordItems => Set<RecordItemRow>();
    public DbSet<DraftAnswerRow> DraftAnswers => Set<DraftAnswerRow>();
    public DbSet<ReviewEventRow> ReviewEvents => Set<ReviewEventRow>();
    public DbSet<CalcSessionRow> CalcSessions => Set<CalcSessionRow>();
    public DbSet<StudyPushReceipt> StudyPushReceipts => Set<StudyPushReceipt>();
    public DbSet<PaceProfileRow> PaceProfiles => Set<PaceProfileRow>();
    public DbSet<PaceProfileDependency> PaceProfileDependencies => Set<PaceProfileDependency>();
    public DbSet<PaceResultRow> PaceResults => Set<PaceResultRow>();
    public DbSet<ContrastSessionRow> ContrastSessions => Set<ContrastSessionRow>();
    public DbSet<ReviewPreferenceRow> ReviewPreferences => Set<ReviewPreferenceRow>();
    public DbSet<RecordTombstoneRow> RecordTombstones => Set<RecordTombstoneRow>();
    public DbSet<AuditLogRow> AuditLogs => Set<AuditLogRow>();
    public DbSet<ImportRow> Imports => Set<ImportRow>();
    public DbSet<DeviceRow> Devices => Set<DeviceRow>();
    public DbSet<LearningClientRow> LearningClients => Set<LearningClientRow>();
    public DbSet<ReciteDocRow> ReciteDocs => Set<ReciteDocRow>();
    public DbSet<RecordQuestionSnapshotRow> RecordQuestionSnapshots => Set<RecordQuestionSnapshotRow>();
    public DbSet<GradingRevisionRow> GradingRevisions => Set<GradingRevisionRow>();
    public DbSet<LessonAnnotationRow> LessonAnnotations => Set<LessonAnnotationRow>();
    public DbSet<PrivateAnswerPageSetRow> PrivateAnswerPageSets => Set<PrivateAnswerPageSetRow>();
    public DbSet<PrivateAnswerPageRow> PrivateAnswerPages => Set<PrivateAnswerPageRow>();
    public DbSet<PrivateAnswerTransferReceiptRow> PrivateAnswerTransferReceipts => Set<PrivateAnswerTransferReceiptRow>();
    public DbSet<EssayConfigurationDraftRow> EssayConfigurationDrafts => Set<EssayConfigurationDraftRow>();
    public DbSet<EssayConfigurationVersionRow> EssayConfigurationVersions => Set<EssayConfigurationVersionRow>();
    public DbSet<EssayAttemptRow> EssayAttempts => Set<EssayAttemptRow>();
    public DbSet<MathTimedAttemptRow> MathTimedAttempts => Set<MathTimedAttemptRow>();
    public DbSet<EssayAnswerDraftRow> EssayAnswerDrafts => Set<EssayAnswerDraftRow>();
    public DbSet<EssayStudyDraftRow> EssayStudyDrafts => Set<EssayStudyDraftRow>();
    public DbSet<EssayRecitationCardRow> EssayRecitationCards => Set<EssayRecitationCardRow>();
    public DbSet<VisualSceneDraftRow> VisualSceneDrafts => Set<VisualSceneDraftRow>();
    public DbSet<VisualSceneVersionRow> VisualSceneVersions => Set<VisualSceneVersionRow>();
    public DbSet<QuestionBatchOverrideRow> QuestionBatchOverrides => Set<QuestionBatchOverrideRow>();
    public DbSet<QuestionBatchHistoryRow> QuestionBatchHistory => Set<QuestionBatchHistoryRow>();

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        ContentVersioning.ProcessTrackedChangesAsync(this, Api.Now()).GetAwaiter().GetResult();
        var result = base.SaveChanges(acceptAllChangesOnSuccess);
        ContentVersioning.SaveCompleted(this);
        return result;
    }

    public override async Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess,
        CancellationToken cancellationToken = default)
    {
        await ContentVersioning.ProcessTrackedChangesAsync(this, Api.Now(), cancellationToken);
        var result = await base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
        ContentVersioning.SaveCompleted(this);
        return result;
    }

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<Library>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<PaperSet>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<Paper>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<Question>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<PaperVersion>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<MediaFile>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<ReciteDocRow>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<LessonAnnotationRow>().HasQueryFilter(row => row.DeletedAt == 0);
        model.Entity<RecordRow>().HasQueryFilter(row =>
            !RecordTombstones.Any(t => t.RecordGid == row.Gid));
        model.Entity<RecordAnswerRow>().HasQueryFilter(row =>
            !RecordTombstones.Any(t => t.RecordGid == row.RecordGid));
        model.Entity<RecordItemRow>().HasQueryFilter(row =>
            !RecordTombstones.Any(t => t.RecordGid == row.RecordGid));
        model.Entity<DraftAnswerRow>().HasQueryFilter(row =>
            row.DeletedAt == 0 && !RecordTombstones.Any(t => t.RecordGid == row.RecordGid));
        model.Entity<Account>().HasIndex(a => a.Identifier).IsUnique();
        model.Entity<PaperSet>().HasIndex(s => s.LibraryGid);
        model.Entity<PaperSet>().HasIndex(s => s.ParentGid);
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
        model.Entity<WebState>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayConfigurationDraftRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayConfigurationVersionRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayAttemptRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<MathTimedAttemptRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<MathTimedAttemptRow>().HasIndex(a=>new{a.AccountId,a.ClientStartId}).IsUnique().HasDatabaseName("ux_math_attempt_start");
        model.Entity<EssayAnswerDraftRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayStudyDraftRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayRecitationCardRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<EssayRecitationCardRow>().HasIndex(s=>new{s.AccountId,s.RecordGid,s.QuestionGid}).HasDatabaseName("ix_essay_recitation_record");
        model.Entity<VisualSceneDraftRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<VisualSceneVersionRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<QuestionBatchOverrideRow>().HasKey(r => new { r.AccountId, r.QuestionGid });
        model.Entity<QuestionBatchOverrideRow>().HasIndex(r => new { r.AccountId, r.PaperGid });
        model.Entity<QuestionBatchHistoryRow>().HasKey(r => r.Id);
        model.Entity<QuestionBatchHistoryRow>().HasIndex(r => new { r.AccountId, r.PaperGid, r.Id });
        model.Entity<EssayAttemptRow>().HasIndex(a=>new{a.AccountId,a.ClientStartId}).IsUnique().HasDatabaseName("ux_essay_attempt_start");
        model.Entity<Revision>().HasIndex(r => new { r.AccountId, r.Entity, r.Gid, r.Rev });
        model.Entity<PaperVersion>().HasIndex(v => new { v.AccountId, v.PaperGid, v.Id });
        model.Entity<RecordRow>().HasIndex(r => new { r.AccountId, r.SubmittedAt });
        model.Entity<RecordRow>().HasIndex(r => new { r.AccountId, r.ClientSessionId });
        model.Entity<PrivateAnswerPageSetRow>().HasKey(s=>new{s.AccountId,s.RecordGid,s.QuestionGid});
        model.Entity<PrivateAnswerPageSetRow>().HasOne<Account>().WithMany()
            .HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PrivateAnswerPageSetRow>().HasOne<RecordRow>().WithMany()
            .HasForeignKey(s=>s.RecordGid).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PrivateAnswerPageRow>().HasKey(p=>new{p.AccountId,p.RecordGid,p.QuestionGid,p.PageId});
        model.Entity<PrivateAnswerPageRow>().HasOne<PrivateAnswerPageSetRow>().WithMany()
            .HasForeignKey(p=>new{p.AccountId,p.RecordGid,p.QuestionGid}).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PrivateAnswerTransferReceiptRow>().HasKey(p=>new{p.AccountId,p.RecordGid,p.QuestionGid});
        model.Entity<PrivateAnswerTransferReceiptRow>().HasOne<PrivateAnswerPageSetRow>().WithMany()
            .HasForeignKey(p=>new{p.AccountId,p.RecordGid,p.QuestionGid}).OnDelete(DeleteBehavior.Cascade);
        model.Entity<RecordAnswerRow>().HasKey(a => new { a.RecordGid, a.QuestionGid });
        model.Entity<AiGradingJobItem>().HasIndex(a => new { a.AccountId, a.JobId });
        model.Entity<AiGradingGrant>().HasIndex(a=>new{a.AccountId,a.ExpiresAt});
        model.Entity<AiGradingGrant>().HasOne<Account>().WithMany().HasForeignKey(a=>a.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<AiGradingJobItem>().HasIndex(a => new { a.State, a.CreatedAt });
        model.Entity<RecordItemRow>().HasKey(i => new { i.RecordGid, i.QuestionGid });
        model.Entity<RecordItemRow>().HasIndex(i => new { i.RecordGid, i.Position });
        model.Entity<DraftAnswerRow>().HasKey(d => new { d.RecordGid, d.QuestionGid });
        model.Entity<CalcSessionRow>().HasKey(s => new { s.AccountId, s.Gid });
        model.Entity<CalcSessionRow>().HasIndex(s => new { s.AccountId, s.FinishedAt })
            .HasDatabaseName("idx_calc_sessions_finished");
        model.Entity<CalcSessionRow>().HasOne<Account>().WithMany()
            .HasForeignKey(s => s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<StudyRestoreGenerationRow>().HasKey(s=>s.Id);
        model.Entity<StudyRestoreGenerationRow>().Property(s=>s.Id).ValueGeneratedNever();
        model.Entity<StudyRestoreGenerationRow>().ToTable(t=>t.HasCheckConstraint("ck_study_restore_generation_singleton","id=1"));
        model.Entity<PaceProfileDependency>().HasKey(s=>new{s.AccountId,s.Gid});
        model.Entity<PaceProfileDependency>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PaceProfileRow>().HasKey(s=>new{s.AccountId,s.Gid});
        model.Entity<PaceProfileRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PaceResultRow>().HasKey(s=>new{s.AccountId,s.Gid});
        model.Entity<PaceResultRow>().HasIndex(s=>new{s.AccountId,s.RecordGid}).IsUnique()
            .HasDatabaseName("ux_pace_results_record");
        model.Entity<PaceResultRow>().HasOne<Account>().WithMany().HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<ContrastSessionRow>().HasKey(s=>new{s.AccountId,s.Gid});
        model.Entity<ContrastSessionRow>().HasIndex(s=>new{s.AccountId,s.FinishedAt})
            .HasDatabaseName("idx_contrast_sessions_finished");
        model.Entity<ContrastSessionRow>().HasIndex(s=>new{s.AccountId,s.Source,s.GroupGid,s.ContentRev})
            .HasDatabaseName("idx_contrast_sessions_group");
        model.Entity<ContrastSessionRow>().HasOne<Account>().WithMany()
            .HasForeignKey(s=>s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<StudyPushReceipt>().HasKey(s => new { s.AccountId, s.Key });
        model.Entity<StudyPushReceipt>().HasOne<Account>().WithMany()
            .HasForeignKey(s => s.AccountId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<ReviewEventRow>().HasIndex(e => new { e.AccountId, e.AccountSeq });
        model.Entity<ReviewEventRow>().HasIndex(e => new { e.AccountId, e.DedupeKey }).IsUnique();
        model.Entity<ReviewPreferenceRow>().HasKey(p => new { p.AccountId, p.Key });
        model.Entity<RecordTombstoneRow>().HasIndex(t => new { t.AccountId, t.DeletedAt });
        model.Entity<AuditLogRow>().HasIndex(a => new { a.AccountId, a.Id });
        model.Entity<ImportRow>().HasIndex(i => new { i.AccountId, i.CreatedAt });
        model.Entity<DeviceRow>().HasIndex(d => new { d.AccountId, d.CreatedAt });
        model.Entity<LearningClientRow>().HasKey(d => new { d.AccountId, d.ClientId });
        model.Entity<LearningClientRow>().HasIndex(d => new { d.AccountId, d.NameKey }).IsUnique()
            .HasDatabaseName("ux_learning_client_name");
        model.Entity<ReciteDocRow>().HasKey(d => new { d.AccountId, d.Subject });
        model.Entity<RecordQuestionSnapshotRow>().HasKey(s => new { s.RecordGid, s.QuestionGid });
        model.Entity<RecordQuestionSnapshotRow>().HasIndex(s => new { s.RecordGid, s.Position });
        model.Entity<GradingRevisionRow>().HasIndex(h => new { h.AccountId, h.RecordGid, h.QuestionGid, h.Id });
        model.Entity<LessonAnnotationRow>().HasIndex(a => new
        {
            a.AccountId, a.PaperGid, a.RecordGid, a.QuestionGid, a.PageKey,
            a.LessonStep, a.ContentFingerprint,
        }).IsUnique().HasDatabaseName("ux_lesson_annotations_scope");
        model.Entity<LessonAnnotationRow>().HasIndex(a => new { a.AccountId, a.UpdatedAt });
    }

    /// <summary>
    /// EnsureCreated 不会给已存在的库补表，增量表单独幂等补齐，
    /// 这样从旧版服务端升级时不用手工迁移。
    /// </summary>
    private const string TombstoneSchema = """
        CREATE TABLE IF NOT EXISTS record_tombstones(
          record_gid TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          client_session_id TEXT NOT NULL DEFAULT '',
          deleted_at INTEGER NOT NULL DEFAULT 0,
          rev INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_record_tombstones_account
          ON record_tombstones(account_id, deleted_at DESC);
        """;

    public void EnsureExtraSchema() => Database.ExecuteSqlRaw(TombstoneSchema + """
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
        CREATE TABLE IF NOT EXISTS paper_versions(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          paper_gid TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT 'publish',
          saved_at INTEGER NOT NULL,
          question_count INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL DEFAULT '{{}}'
        );
        CREATE INDEX IF NOT EXISTS idx_paper_versions_paper
          ON paper_versions(account_id, paper_gid, id DESC);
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
          client_session_id TEXT NOT NULL DEFAULT '',
          session_mode TEXT NOT NULL DEFAULT '',
          source_type TEXT NOT NULL DEFAULT '',
          source_key TEXT NOT NULL DEFAULT '',
          preset TEXT NOT NULL DEFAULT '',
          grading_status TEXT NOT NULL DEFAULT '',
          settings_json TEXT NOT NULL DEFAULT '{{}}',
          selection_json TEXT NOT NULL DEFAULT '{{}}',
          content_fingerprint TEXT NOT NULL DEFAULT '',
          last_position INTEGER NOT NULL DEFAULT 0,
          last_saved_at INTEGER NOT NULL DEFAULT 0,
          paper_kind_snapshot TEXT NOT NULL DEFAULT '',
          profile_snapshot TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_records_account ON records(account_id, submitted_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_records_client_session
          ON records(account_id, client_session_id) WHERE client_session_id <> '';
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
        CREATE TABLE IF NOT EXISTS record_items(
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          source_paper_gid TEXT NOT NULL DEFAULT '',
          source_paper_name_snapshot TEXT NOT NULL DEFAULT '',
          source_subject_snapshot TEXT NOT NULL DEFAULT '',
          source_profile_snapshot TEXT NOT NULL DEFAULT '',
          source_paper_kind_snapshot TEXT NOT NULL DEFAULT '',
          source_scope_key TEXT NOT NULL DEFAULT '',
          content_fingerprint TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(record_gid, question_gid)
        );
        CREATE INDEX IF NOT EXISTS idx_record_items_order ON record_items(record_gid, position);
        CREATE TABLE IF NOT EXISTS draft_answers(
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          answer_json TEXT NOT NULL DEFAULT '{{}}',
          marked INTEGER NOT NULL DEFAULT 0,
          spent_sec INTEGER NOT NULL DEFAULT 0,
          base_rev INTEGER NOT NULL DEFAULT 0,
          rev INTEGER NOT NULL DEFAULT 1,
          dirty INTEGER NOT NULL DEFAULT 0,
          local_updated_at INTEGER NOT NULL DEFAULT 0,
          device_id TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(record_gid, question_gid)
        );
        CREATE TABLE IF NOT EXISTS review_events(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          dedupe_key TEXT NOT NULL,
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          event_type TEXT NOT NULL,
          outcome TEXT NOT NULL DEFAULT '',
          record_answer_rev INTEGER NOT NULL DEFAULT 0,
          action_id TEXT NOT NULL DEFAULT '',
          occurred_at INTEGER NOT NULL DEFAULT 0,
          account_seq INTEGER NOT NULL DEFAULT 0,
          device_id TEXT NOT NULL DEFAULT '',
          payload_json TEXT NOT NULL DEFAULT '{{}}',
          created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_review_events_dedupe
          ON review_events(account_id, dedupe_key);
        CREATE INDEX IF NOT EXISTS idx_review_events_seq
          ON review_events(account_id, account_seq);
        CREATE INDEX IF NOT EXISTS idx_review_events_question
          ON review_events(account_id, question_gid, occurred_at);
        CREATE TABLE IF NOT EXISTS review_preferences(
          account_id TEXT NOT NULL,
          key TEXT NOT NULL,
          value TEXT NOT NULL DEFAULT '',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(account_id, key)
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
        CREATE INDEX IF NOT EXISTS idx_audit_logs_account ON audit_logs(account_id, id DESC);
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
        CREATE INDEX IF NOT EXISTS idx_imports_account ON imports(account_id, created_at DESC);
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
        CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS recite_docs(
          account_id TEXT NOT NULL,
          subject TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{{}}',
          rev INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(account_id, subject)
        );
        CREATE TABLE IF NOT EXISTS record_question_snapshots(
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          schema_version INTEGER NOT NULL DEFAULT 1,
          content_json TEXT NOT NULL DEFAULT '{{}}',
          content_fingerprint TEXT NOT NULL DEFAULT '',
          source_question_rev INTEGER NOT NULL DEFAULT 0,
          frozen_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(record_gid, question_gid)
        );
        CREATE INDEX IF NOT EXISTS idx_record_question_snapshots_position
          ON record_question_snapshots(record_gid, position);
        CREATE TABLE IF NOT EXISTS grading_revisions(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          record_gid TEXT NOT NULL,
          question_gid TEXT NOT NULL,
          answer_rev INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT '',
          before_json TEXT NOT NULL DEFAULT '{{}}',
          after_json TEXT NOT NULL DEFAULT '{{}}',
          comment TEXT NOT NULL DEFAULT '',
          actor_account_id TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          grading_version TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_grading_revisions_question
          ON grading_revisions(account_id, record_gid, question_gid, id);
        CREATE TABLE IF NOT EXISTS lesson_annotations(
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          paper_gid TEXT NOT NULL DEFAULT '',
          record_gid TEXT NOT NULL DEFAULT '',
          question_gid TEXT NOT NULL DEFAULT '',
          page_key TEXT NOT NULL DEFAULT '',
          lesson_step INTEGER NOT NULL DEFAULT -1,
          content_fingerprint TEXT NOT NULL DEFAULT '',
          payload_json TEXT NOT NULL DEFAULT '{{}}',
          rev INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_lesson_annotations_scope
          ON lesson_annotations(account_id, paper_gid, record_gid, question_gid, page_key,
                               lesson_step, content_fingerprint);
        CREATE INDEX IF NOT EXISTS idx_lesson_annotations_account
          ON lesson_annotations(account_id, updated_at DESC);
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
          id INTEGER PRIMARY KEY AUTOINCREMENT,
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

    /// <summary>
    /// v21/v22 会话列：旧库 EnsureCreated 不会补列，这里按列存在性幂等追加。
    /// </summary>
    public void EnsureRecordSessionColumns()
    {
        EnsureGradingColumns();
        Database.ExecuteSqlRaw(TombstoneSchema);
        var connection = Database.GetDbConnection();
        var opened = connection.State != ConnectionState.Open;
        if (opened) connection.Open();
        try
        {
            var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "PRAGMA table_info(records)";
                using var reader = command.ExecuteReader();
                while (reader.Read())
                {
                    if (!reader.IsDBNull(1)) existing.Add(reader.GetString(1));
                }
            }

            var columns = new (string Name, string Ddl)[]
            {
                ("source_device_id", "TEXT NOT NULL DEFAULT ''"),
                ("client_session_id", "TEXT NOT NULL DEFAULT ''"),
                ("session_mode", "TEXT NOT NULL DEFAULT ''"),
                ("source_type", "TEXT NOT NULL DEFAULT ''"),
                ("source_key", "TEXT NOT NULL DEFAULT ''"),
                ("preset", "TEXT NOT NULL DEFAULT ''"),
                ("grading_status", "TEXT NOT NULL DEFAULT ''"),
                ("settings_json", "TEXT NOT NULL DEFAULT '{}'"),
                ("selection_json", "TEXT NOT NULL DEFAULT '{}'"),
                ("content_fingerprint", "TEXT NOT NULL DEFAULT ''"),
                ("last_position", "INTEGER NOT NULL DEFAULT 0"),
                ("last_saved_at", "INTEGER NOT NULL DEFAULT 0"),
                ("paper_kind_snapshot", "TEXT NOT NULL DEFAULT ''"),
                ("profile_snapshot", "TEXT NOT NULL DEFAULT ''"),
                ("submission_id", "TEXT NOT NULL DEFAULT ''"),
                ("grading_version", "TEXT NOT NULL DEFAULT ''"),
                ("grading_source", "TEXT NOT NULL DEFAULT ''"),
                ("graded_at", "INTEGER NOT NULL DEFAULT 0"),
            };
            foreach (var (name, ddl) in columns)
            {
                if (existing.Contains(name)) continue;
                using var alter = connection.CreateCommand();
                alter.CommandText = $"ALTER TABLE records ADD COLUMN {name} {ddl}";
                alter.ExecuteNonQuery();
            }

            using var index = connection.CreateCommand();
            index.CommandText = """
                CREATE UNIQUE INDEX IF NOT EXISTS idx_records_client_session
                  ON records(account_id, client_session_id) WHERE client_session_id <> '';
                """;
            index.ExecuteNonQuery();
        }
        finally
        {
            if (opened) connection.Close();
        }
    }

    /// <summary>
    /// Server 批改与成绩来源列。全部可空/有默认值，旧记录保持原值；
    /// 不把旧客户端自评分 retroactively 标记成 server_confirmed。
    /// </summary>
    public void EnsureGradingColumns()
    {
        var connection = Database.GetDbConnection();
        var opened = connection.State != ConnectionState.Open;
        if (opened) connection.Open();
        try
        {
            EnsureColumns("records", new (string Name, string Ddl)[]
            {
                ("submission_id", "TEXT NOT NULL DEFAULT ''"),
                ("grading_version", "TEXT NOT NULL DEFAULT ''"),
                ("grading_source", "TEXT NOT NULL DEFAULT ''"),
                ("graded_at", "INTEGER NOT NULL DEFAULT 0"),
            });
            EnsureColumns("record_answers", new (string Name, string Ddl)[]
            {
                ("grading_version", "TEXT NOT NULL DEFAULT ''"),
                ("grading_source", "TEXT NOT NULL DEFAULT ''"),
                ("graded_at", "INTEGER NOT NULL DEFAULT 0"),
                ("comment", "TEXT NOT NULL DEFAULT ''"),
            });
            if (HasTable("imports"))
            {
                EnsureColumns("imports", new (string Name, string Ddl)[]
                {
                    ("result_json", "TEXT NOT NULL DEFAULT ''"),
                    ("confirmed_at", "INTEGER NOT NULL DEFAULT 0"),
                    ("target_paper_gid", "TEXT NOT NULL DEFAULT ''"),
                });
            }
            using var index = connection.CreateCommand();
            index.CommandText = """
                CREATE UNIQUE INDEX IF NOT EXISTS ux_records_submission
                  ON records(account_id, submission_id) WHERE submission_id <> '';
                """;
            index.ExecuteNonQuery();
        }
        finally
        {
            if (opened) connection.Close();
        }

        bool HasTable(string table)
        {
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=$name";
            var parameter = command.CreateParameter();
            parameter.ParameterName = "$name";
            parameter.Value = table;
            command.Parameters.Add(parameter);
            return Convert.ToInt64(command.ExecuteScalar()) > 0;
        }

        void EnsureColumns(string table, (string Name, string Ddl)[] columns)
        {
            if (!HasTable(table)) return;
            var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var pragma = connection.CreateCommand())
            {
                pragma.CommandText = $"PRAGMA table_info({table})";
                using var reader = pragma.ExecuteReader();
                while (reader.Read())
                {
                    if (!reader.IsDBNull(1)) existing.Add(reader.GetString(1));
                }
            }
            foreach (var (name, ddl) in columns)
            {
                if (existing.Contains(name)) continue;
                using var alter = connection.CreateCommand();
                alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {name} {ddl}";
                alter.ExecuteNonQuery();
            }
        }
    }

    /// <summary>
    /// v21 试卷元数据列：旧库 EnsureCreated 不会补列，这里按列存在性幂等追加。
    /// </summary>
    public void EnsurePaperMetadataColumns()
    {
        var connection = Database.GetDbConnection();
        var opened = connection.State != ConnectionState.Open;
        if (opened) connection.Open();
        try
        {
            foreach (var table in new[] { "libraries", "paper_sets", "papers", "questions",
                "paper_versions", "media_files", "recite_docs", "lesson_annotations", "draft_answers" })
                EnsureColumns(table, [("deleted_at", "INTEGER NOT NULL DEFAULT 0")]);
            EnsureColumns("papers", new (string Name, string Ddl)[]
            {
                ("published", "INTEGER NOT NULL DEFAULT 0"),
                ("allow_download", "INTEGER NOT NULL DEFAULT 0"),
                ("source_kind", "TEXT NOT NULL DEFAULT 'other'"),
                ("exam_year", "TEXT NOT NULL DEFAULT ''"),
                ("exam_region", "TEXT NOT NULL DEFAULT ''"),
                ("content_rev", "INTEGER NOT NULL DEFAULT 0"),
            });
            EnsureColumns("paper_sets", [
                ("content_rev", "INTEGER NOT NULL DEFAULT 0"),
                ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
                // 套卷层级：空串 = 顶层；旧库补空串，层级结构保持原来的平铺
                ("parent_gid", "TEXT NOT NULL DEFAULT ''"),
            ]);
            // 仅升级时冻结旧列表顺序，之后编辑时间不再参与排序。
            using (var order = connection.CreateCommand())
            {
                using var transaction = connection.BeginTransaction();
                order.Transaction = transaction;
                order.CommandText = "SELECT COUNT(*) FROM pragma_table_info('papers') WHERE name='sort_order'";
                if (Convert.ToInt32(order.ExecuteScalar()) == 0)
                {
                    order.CommandText = """
                        ALTER TABLE papers ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
                        WITH ranked AS (
                            SELECT gid, ROW_NUMBER() OVER (PARTITION BY set_gid ORDER BY updated_at DESC, gid) - 1 AS pos
                            FROM papers
                        )
                        UPDATE papers SET sort_order = ranked.pos FROM ranked WHERE papers.gid = ranked.gid;
                        WITH ranked AS (
                            SELECT s.gid, ROW_NUMBER() OVER (
                                PARTITION BY l.account_id, s.parent_gid ORDER BY s.sort_order, s.updated_at DESC, s.gid
                            ) - 1 AS pos
                            FROM paper_sets s JOIN libraries l ON l.gid = s.library_gid
                        )
                        UPDATE paper_sets SET sort_order = ranked.pos FROM ranked WHERE paper_sets.gid = ranked.gid;
                        """;
                    order.ExecuteNonQuery();
                }
                transaction.Commit();
            }
            using (var index = connection.CreateCommand())
            {
                index.CommandText = "CREATE INDEX IF NOT EXISTS idx_paper_sets_parent ON paper_sets(parent_gid)";
                index.ExecuteNonQuery();
            }
            EnsureColumns("libraries", [("content_rev", "INTEGER NOT NULL DEFAULT 0")]);
            ContentVersioning.BackfillCatalogVersionsAsync(this).GetAwaiter().GetResult();
        }
        finally
        {
            if (opened) connection.Close();
        }

        void EnsureColumns(string table, (string Name, string Ddl)[] columns)
        {
            var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var command = connection.CreateCommand())
            {
                command.CommandText = $"PRAGMA table_info({table})";
                using var reader = command.ExecuteReader();
                while (reader.Read())
                {
                    if (!reader.IsDBNull(1)) existing.Add(reader.GetString(1));
                }
            }

            if (existing.Count == 0) return;
            foreach (var (name, ddl) in columns)
            {
                if (existing.Contains(name)) continue;
                using var alter = connection.CreateCommand();
                alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {name} {ddl}";
                alter.ExecuteNonQuery();
            }
        }
    }
}
