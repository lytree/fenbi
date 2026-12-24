using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class GradingSchemaTests
{
    private static QBankDbContext NewDb(SqliteConnection connection)
    {
        var options = new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite(connection).Options;
        return new QBankDbContext(options);
    }

    [Fact]
    public void Extra_schema_is_idempotent_and_new_rows_roundtrip_without_changing_answers()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        connection.Open();
        using var db = NewDb(connection);
        db.Database.EnsureCreated();
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.EnsureRecordSessionColumns();
        db.EnsurePaperMetadataColumns();

        db.Records.Add(new RecordRow
        {
            Gid = "r1", AccountId = "a1", PaperGid = "p1", Status = "done",
            SubmissionId = "sub-1", Rev = 1, UpdatedAt = 10,
        });
        db.RecordAnswers.Add(new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q1", UserAnswer = "original", AnswerStateJson = """{"payload":"A"}""",
            Earned = 0, PendingReview = 1, Rev = 1,
        });
        db.RecordQuestionSnapshots.Add(new RecordQuestionSnapshotRow
        {
            RecordGid = "r1", QuestionGid = "q1", Position = 0,
            ContentJson = """{"gid":"q1","answer":"B","score":5}""", ContentFingerprint = "fp1", FrozenAt = 11,
        });
        db.GradingRevisions.Add(new GradingRevisionRow
        {
            AccountId = "a1", RecordGid = "r1", QuestionGid = "q1", AnswerRev = 2,
            Source = "human", BeforeJson = """{"earned":0}""", AfterJson = """{"earned":4}""",
            ActorAccountId = "a1", CreatedAt = 12,
        });
        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "an1", AccountId = "a1", PaperGid = "p1", PageKey = "q1", LessonStep = -1,
            PayloadJson = """{"strokes":[]}""", CreatedAt = 13, UpdatedAt = 13,
        });
        db.SaveChanges();

        // 模拟题目后来被编辑：快照与原始作答都不跟随当前题目变化。
        db.Questions.Add(new Question { Gid = "q1", PaperGid = "p1", Answer = "C", Analysis = "new", Rev = 9 });
        db.SaveChanges();

        var snapshot = db.RecordQuestionSnapshots.Single(s => s.RecordGid == "r1" && s.QuestionGid == "q1");
        Assert.Contains("\"answer\":\"B\"", snapshot.ContentJson);
        Assert.Equal("fp1", snapshot.ContentFingerprint);
        var answer = db.RecordAnswers.Single(a => a.RecordGid == "r1" && a.QuestionGid == "q1");
        Assert.Equal("original", answer.UserAnswer);
        Assert.Contains("\"payload\":\"A\"", answer.AnswerStateJson);
        Assert.Equal(0, answer.GradingSource.Length);
        Assert.Single(db.GradingRevisions);
        Assert.Equal("human", db.GradingRevisions.Single().Source);
        Assert.Equal("sub-1", db.Records.Single().SubmissionId);
    }

    [Fact]
    public void Legacy_record_table_gets_null_safe_grading_columns_and_keeps_existing_values()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        connection.Open();
        using (var command = connection.CreateCommand())
        {
            command.CommandText = """
                CREATE TABLE records(
                  gid TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT '', paper_gid TEXT NOT NULL DEFAULT '',
                  paper_name TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT '',
                  status TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL DEFAULT 0,
                  submitted_at INTEGER NOT NULL DEFAULT 0, duration_sec INTEGER NOT NULL DEFAULT 0,
                  score REAL NOT NULL DEFAULT 0, full_score REAL NOT NULL DEFAULT 0,
                  correct_rate REAL NOT NULL DEFAULT 0, marked_json TEXT NOT NULL DEFAULT '',
                  rev INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 0);
                INSERT INTO records(gid,account_id,status,score,full_score)
                  VALUES('old-r','old-a','done',7,10);
                CREATE TABLE record_answers(
                  record_gid TEXT NOT NULL, question_gid TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
                  user_answer TEXT NOT NULL DEFAULT '', earned REAL NOT NULL DEFAULT 0, full REAL NOT NULL DEFAULT 0,
                  correct INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0,
                  pending INTEGER NOT NULL DEFAULT 0, pending_review INTEGER NOT NULL DEFAULT 0,
                  review_status TEXT NOT NULL DEFAULT '', self_earned REAL,
                  rubric_scores_json TEXT, ai_suggestion_json TEXT, answer_state_json TEXT,
                  rev INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 0,
                  PRIMARY KEY(record_gid,question_gid));
                INSERT INTO record_answers(record_gid,question_gid,user_answer,earned,full,correct)
                  VALUES('old-r','old-q','B',7,10,1);
                """;
            command.ExecuteNonQuery();
        }

        using var db = NewDb(connection);
        db.EnsureGradingColumns();
        db.EnsureRecordSessionColumns();
        db.EnsureGradingColumns();

        var record = db.Records.Single(r => r.Gid == "old-r");
        Assert.Equal(7, record.Score, 3);
        Assert.Equal(10, record.FullScore, 3);
        Assert.Equal("", record.GradingSource);
        Assert.Equal("", record.SubmissionId);
        var answer = db.RecordAnswers.Single(a => a.RecordGid == "old-r");
        Assert.Equal("B", answer.UserAnswer);
        Assert.Equal(7, answer.Earned, 3);
        Assert.Equal("", answer.GradingSource);
        Assert.Equal("", answer.Comment);
    }

    [Fact]
    public async Task Legacy_file_backup_survives_in_place_migration_and_reopen()
    {
        var dir = Directory.CreateTempSubdirectory("qbank-migration-");
        var path = Path.Combine(dir.FullName, "legacy.db");
        var backup = path + ".bak";
        try
        {
            var connectionString = new SqliteConnectionStringBuilder { DataSource = path }.ToString();
            await using (var connection = new SqliteConnection(connectionString))
            {
                await connection.OpenAsync();
                await using var command = connection.CreateCommand();
                command.CommandText = """
                    CREATE TABLE records(
                      gid TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT '', paper_gid TEXT NOT NULL DEFAULT '',
                      paper_name TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT '',
                      status TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL DEFAULT 0,
                      submitted_at INTEGER NOT NULL DEFAULT 0, duration_sec INTEGER NOT NULL DEFAULT 0,
                      score REAL NOT NULL DEFAULT 0, full_score REAL NOT NULL DEFAULT 0,
                      correct_rate REAL NOT NULL DEFAULT 0, marked_json TEXT NOT NULL DEFAULT '',
                      rev INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 0);
                    INSERT INTO records(gid,account_id,status,score,full_score) VALUES('file-r','a','done',6,10);
                    CREATE TABLE record_answers(
                      record_gid TEXT NOT NULL, question_gid TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
                      user_answer TEXT NOT NULL DEFAULT '', earned REAL NOT NULL DEFAULT 0, full REAL NOT NULL DEFAULT 0,
                      correct INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0,
                      pending INTEGER NOT NULL DEFAULT 0, pending_review INTEGER NOT NULL DEFAULT 0,
                      review_status TEXT NOT NULL DEFAULT '', self_earned REAL,
                      rubric_scores_json TEXT, ai_suggestion_json TEXT, answer_state_json TEXT,
                      rev INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 0,
                      PRIMARY KEY(record_gid,question_gid));
                    INSERT INTO record_answers(record_gid,question_gid,user_answer,earned,full,correct)
                      VALUES('file-r','q','A',6,10,1);
                    """;
                await command.ExecuteNonQueryAsync();
            }
            File.Copy(path, backup);
            var originalBytes = await File.ReadAllBytesAsync(backup);

            await using (var connection = new SqliteConnection(connectionString))
            {
                await connection.OpenAsync();
                using var db = NewDb(connection);
                db.EnsureGradingColumns();
                db.EnsureRecordSessionColumns();
                db.EnsureExtraSchema();
                await db.SaveChangesAsync();
            }
            await using (var connection = new SqliteConnection(connectionString))
            {
                await connection.OpenAsync();
                using var db = NewDb(connection);
                var record = await db.Records.SingleAsync();
                var answer = await db.RecordAnswers.SingleAsync();
                Assert.Equal("file-r", record.Gid);
                Assert.Equal(6, record.Score, 3);
                Assert.Equal("A", answer.UserAnswer);
                Assert.Equal(6, answer.Earned, 3);
                Assert.Equal("", answer.Comment);
            }
            Assert.Equal(originalBytes, await File.ReadAllBytesAsync(backup));
        }
        finally
        {
            try { dir.Delete(recursive: true); } catch (IOException) { /* Windows 句柄延迟释放时不影响断言 */ }
        }
    }

    [Fact]
    public async Task Annotation_scope_is_unique_and_owner_is_required_by_queries()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "a1", AccountId = "acc-1", PaperGid = "p1", QuestionGid = "q1", PageKey = "q1",
            LessonStep = 0, ContentFingerprint = "fp", PayloadJson = "{}",
        });
        await db.SaveChangesAsync();
        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "a2", AccountId = "acc-2", PaperGid = "p1", QuestionGid = "q1", PageKey = "q1",
            LessonStep = 0, ContentFingerprint = "fp", PayloadJson = "{}",
        });
        await db.SaveChangesAsync();
        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "a3", AccountId = "acc-1", PaperGid = "p1", QuestionGid = "q1", PageKey = "q1",
            LessonStep = 1, ContentFingerprint = "fp", PayloadJson = "{}",
        });
        await db.SaveChangesAsync();

        Assert.Equal(3, await db.LessonAnnotations.CountAsync(a => a.PaperGid == "p1"));
        Assert.Single(await db.LessonAnnotations.Where(a =>
            a.AccountId == "acc-1" && a.PaperGid == "p1" && a.QuestionGid == "q1"
            && a.LessonStep == 0 && a.ContentFingerprint == "fp").ToListAsync());
        Assert.Empty(await db.LessonAnnotations.Where(a => a.AccountId == "nobody").ToListAsync());

        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "duplicate", AccountId = "acc-1", PaperGid = "p1", QuestionGid = "q1", PageKey = "q1",
            LessonStep = 0, ContentFingerprint = "fp", PayloadJson = "{}",
        });
        await Assert.ThrowsAnyAsync<DbUpdateException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task Freeze_question_is_first_write_wins_and_revision_history_appends()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        var question = new Question
        {
            Gid = "q1", PaperGid = "p1", Type = "single", Stem = "旧题干", Answer = "A", Score = 5, Rev = 3,
        };
        db.Questions.Add(question);
        await db.SaveChangesAsync();

        var first = await RecordEvidence.FreezeQuestionAsync(db, "r1", question, 0, 100);
        await db.SaveChangesAsync();
        question.Stem = "新题干";
        question.Answer = "B";
        question.Rev = 4;
        var second = await RecordEvidence.FreezeQuestionAsync(db, "r1", question, 99, 200);
        await db.SaveChangesAsync();

        Assert.Same(first, second);
        Assert.Equal(100, first.FrozenAt);
        Assert.Equal(0, first.Position);
        Assert.Equal(3, first.SourceQuestionRev);
        using var content = System.Text.Json.JsonDocument.Parse(first.ContentJson);
        Assert.Equal("旧题干", content.RootElement.GetProperty("stem").GetString());
        Assert.Equal("A", content.RootElement.GetProperty("answer").GetString());

        var before = new { earned = 0, pendingReview = true };
        var after = new { earned = 4.5, pendingReview = false, reviewStatus = "confirmed" };
        RecordEvidence.AppendRevision(db, "a1", "r1", "q1", 2, "human", before, after, "a1", 300,
            comment: "要点完整", gradingVersion: "server-judge-v1");
        RecordEvidence.AppendRevision(db, "a1", "r1", "q1", 3, "human", after,
            new { earned = 3.5, pendingReview = false, reviewStatus = "confirmed" }, "a1", 400,
            comment: "复核调整", gradingVersion: "server-judge-v1");
        await db.SaveChangesAsync();
        var history = await db.GradingRevisions.OrderBy(h => h.Id).ToListAsync();
        Assert.Equal(2, history.Count);
        Assert.Equal(300, history[0].CreatedAt);
        Assert.Equal(400, history[1].CreatedAt);
        Assert.Contains("4.5", history[0].AfterJson);
        Assert.Contains("3.5", history[1].AfterJson);
    }

    [Fact]
    public void Client_payload_cannot_forge_or_overwrite_server_confirmed_score()
    {
        var record = new RecordRow
        {
            Gid = "r1", Score = 18, FullScore = 20, CorrectRate = 0.9,
            GradingStatus = "complete", GradingSource = "human", GradingVersion = "server-v1",
            SubmissionId = "sub-1", LastPosition = 2,
        };
        var clientRecord = System.Text.Json.JsonDocument.Parse("""
        {
          "score": 0, "fullScore": 20, "correctRate": 0, "gradingStatus": "pending_review",
          "gradingSource": "human", "gradingVersion": "forged", "lastPosition": 8
        }
        """).RootElement;
        RecordStore.ApplyRecord(record, clientRecord, 99);
        Assert.Equal(18, record.Score, 3);
        Assert.Equal(0.9, record.CorrectRate, 3);
        Assert.Equal("complete", record.GradingStatus);
        Assert.Equal("human", record.GradingSource);
        Assert.Equal("server-v1", record.GradingVersion);
        Assert.Equal(8, record.LastPosition);

        var answer = new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q1", UserAnswer = "original", AnswerStateJson = "{}",
            Earned = 8, SelfEarned = 8, Correct = 1, ReviewStatus = "confirmed",
            GradingSource = "human", Comment = "保留教师评语", Rev = 3,
        };
        var clientAnswer = System.Text.Json.JsonDocument.Parse("""
        {
          "userAnswer": "tampered", "earned": 0, "selfEarned": 0, "correct": false,
          "pendingReview": true, "reviewStatus": "pending_review", "gradingSource": "human",
          "comment": "forged"
        }
        """).RootElement;
        RecordStore.ApplyAnswer(answer, clientAnswer, 100);
        Assert.Equal("original", answer.UserAnswer);
        Assert.Equal(8, answer.Earned, 3);
        Assert.Equal(8, answer.SelfEarned!.Value, 3);
        Assert.Equal(1, answer.Correct);
        Assert.Equal("confirmed", answer.ReviewStatus);
        Assert.Equal("保留教师评语", answer.Comment);
        Assert.Equal("human", answer.GradingSource);

        var fresh = new RecordAnswerRow { RecordGid = "r1", QuestionGid = "q2", Rev = 1 };
        var forged = System.Text.Json.JsonDocument.Parse("""{"gradingSource":"server_confirmed"}""").RootElement;
        RecordStore.ApplyAnswer(fresh, forged, 101);
        Assert.Equal("", fresh.GradingSource);
    }

    [Fact]
    public void Record_and_answer_dtos_expose_new_fields_without_renaming_legacy_fields()
    {
        var record = new RecordRow
        {
            Gid = "r1", SubmissionId = "sub1", GradingSource = "server_auto",
            GradingVersion = "server-judge-v1", GradedAt = 42,
        };
        var answer = new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q1", Comment = "要点完整", GradingSource = "human",
            GradingVersion = "server-judge-v1", GradedAt = 42,
        };
        var recordDto = RecordStore.ToDto(record);
        var answerDto = RecordStore.ToDto(answer);
        var jsonOptions = System.Text.Json.JsonSerializerOptions.Web;
        var recordJson = System.Text.Json.JsonSerializer.Serialize(recordDto, jsonOptions);
        var answerJson = System.Text.Json.JsonSerializer.Serialize(answerDto, jsonOptions);
        using var recordDoc = System.Text.Json.JsonDocument.Parse(recordJson);
        using var answerDoc = System.Text.Json.JsonDocument.Parse(answerJson);
        Assert.Equal("sub1", recordDoc.RootElement.GetProperty("submissionId").GetString());
        Assert.Equal("server_auto", recordDoc.RootElement.GetProperty("gradingSource").GetString());
        Assert.Equal("要点完整", answerDoc.RootElement.GetProperty("comment").GetString());
        Assert.Equal("", answerDoc.RootElement.GetProperty("userAnswer").GetString());
        Assert.Equal(System.Text.Json.JsonValueKind.Null,
            answerDoc.RootElement.GetProperty("answerStateJson").ValueKind);
    }
}
