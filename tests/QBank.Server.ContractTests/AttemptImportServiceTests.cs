using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AttemptImportServiceTests
{
    private static QBankDbContext NewDb(SqliteConnection connection) =>
        new(new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options);

    private static AttemptPackage Package(string submission = "sub1", string record = "r1", string status = "done") => new()
    {
        SubmissionId = submission,
        RecordGid = record,
        PaperGid = "p1",
        Status = status,
        StartedAt = 100,
        SubmittedAt = 200,
        Answers =
        [
            new("q1", "", 0, """{"version":1,"kind":"single","payload":"B"}""", "B", false, 10, null, []),
            new("q2", "", 1, null, "简答内容", true, 20, null, []),
        ],
    };

    private static async Task SeedAsync(QBankDbContext db)
    {
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        db.Libraries.Add(new Library { Gid = "lib1", AccountId = "a1", Name = "题库" });
        db.PaperSets.Add(new PaperSet { Gid = "set1", LibraryGid = "lib1", Title = "组" });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "set1", Name = "试卷", ContentRev = 3 });
        db.Questions.Add(new Question
        {
            Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "选择", Answer = "A",
            OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", Score = 5, Rev = 2,
        });
        db.Questions.Add(new Question
        {
            Gid = "q2", PaperGid = "p1", Position = 1, Type = "subjective", Stem = "简答", Answer = "参考",
            Score = 10, Rev = 2,
        });
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Confirm_is_idempotent_and_freezes_original_answers_and_snapshots()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedAsync(db);

        var (preview, issues) = await AttemptImportService.PreviewAsync(db, "a1", Package());
        Assert.NotNull(preview);
        Assert.Empty(issues);
        Assert.Equal(2, preview!.MatchedCount);

        var (record, error) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), Package(), "dev", 300);
        Assert.Null(error);
        Assert.NotNull(record);
        Assert.Equal("sub1", record!.SubmissionId);
        Assert.Equal(2, await db.RecordAnswers.CountAsync());
        Assert.Equal(2, await db.RecordItems.CountAsync());
        Assert.Equal(2, await db.RecordQuestionSnapshots.CountAsync());
        var answer = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q1");
        Assert.Equal("B", answer.UserAnswer);
        Assert.Contains("\"payload\":\"B\"", answer.AnswerStateJson);
        var snapshot = await db.RecordQuestionSnapshots.SingleAsync(s => s.QuestionGid == "q1");
        Assert.Contains("\"answer\":\"A\"", snapshot.ContentJson);

        // 改题后重复上传：原快照与答案不变，也不会新增记录/答案。
        var question = await db.Questions.SingleAsync(q => q.Gid == "q1");
        question.Answer = "B";
        await db.SaveChangesAsync();
        var (again, secondError) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), Package(), "dev", 400);
        Assert.Null(secondError);
        Assert.Equal(record.Gid, again!.Gid);
        Assert.Single(await db.Records.AsNoTracking().ToListAsync());
        Assert.Equal(2, await db.RecordAnswers.CountAsync());
        Assert.Equal(2, await db.RecordQuestionSnapshots.CountAsync());
        var frozen = await db.RecordQuestionSnapshots.SingleAsync(s => s.QuestionGid == "q1");
        Assert.Contains("\"answer\":\"A\"", frozen.ContentJson);
    }

    [Fact]
    public async Task Unknown_question_is_not_silently_matched_to_new_answer()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedAsync(db);
        var package = Package();
        package = package with
        {
            Answers = [package.Answers[0] with { QuestionGid = "missing" }],
            Snapshots = [new("missing", "fp", """{"stem":"旧题","answer":"A"}""")],
        };
        var (preview, _) = await AttemptImportService.PreviewAsync(db, "a1", package);
        Assert.Equal(1, preview!.UnmatchedCount);
        var (record, error) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), package, "dev", 300);
        Assert.Null(record);
        Assert.Contains("无法匹配", error);
        Assert.Empty(await db.Records.ToListAsync());
    }

    [Fact]
    public async Task Media_attachment_must_belong_to_account()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedAsync(db);
        db.MediaFiles.Add(new MediaFile { Id = "m-other", AccountId = "a2" });
        await db.SaveChangesAsync();
        var original = Package();
        var package = original with
        {
            Answers = [original.Answers[0] with { MediaIds = ["m-other"] }, original.Answers[1]],
        };
        var (record, error) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), package, "dev", 300);
        Assert.Null(record);
        Assert.Contains("媒体", error);
        Assert.Empty(await db.Records.ToListAsync());
    }

    [Fact]
    public async Task Draft_does_not_overwrite_confirmed_answer()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedAsync(db);
        var (_, _) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), Package(), "dev", 300);
        var answer = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q1");
        answer.GradingSource = "human";
        answer.ReviewStatus = "confirmed";
        answer.Earned = 5;
        await db.SaveChangesAsync();

        var draft = Package(submission: "sub2", status: "ongoing") with
        {
            Answers = [new("q1", "", 0, null, "tampered", false, 1, null, [])],
        };
        // 已完成的正式答卷不能被不同票据的草稿重开，即使逐题答案已有人工确认保护。
        var (rejected, error) = await AttemptImportService.ConfirmAsync(
            db, db.Accounts.Single(), draft, "dev", 400);
        Assert.Null(rejected);
        Assert.Equal(AttemptImportService.HistoryLocked,error);
        db.ChangeTracker.Clear();
        answer = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q1");
        Assert.Equal("B", answer.UserAnswer);
        Assert.Equal(5, answer.Earned);
        var record=await db.Records.SingleAsync();Assert.Equal("done",record.Status);Assert.Equal(Package().SubmissionId,record.SubmissionId);
    }
}
