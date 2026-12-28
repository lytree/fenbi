using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ManualGradingTests
{
    private static QBankDbContext NewDb(SqliteConnection connection) =>
        new(new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options);

    private static async Task SeedRecordAsync(QBankDbContext db)
    {
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        db.Papers.Add(new Paper { Gid = "p1", Name = "试卷" });
        db.Questions.Add(new Question
        {
            Gid = "q1", PaperGid = "p1", Type = "single", Stem = "选择", Answer = "A", Score = 5,
            OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""",
        });
        db.Questions.Add(new Question
        {
            Gid = "q2", PaperGid = "p1", Type = "subjective", Stem = "简答", Answer = "要点", Score = 10,
        });
        db.Records.Add(new RecordRow { Gid = "r1", AccountId = "a1", PaperGid = "p1", Status = "done", Rev = 1 });
        db.RecordAnswers.Add(new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q1", Position = 0, UserAnswer = "B", Rev = 1,
        });
        db.RecordAnswers.Add(new RecordAnswerRow
        {
            RecordGid = "r1", QuestionGid = "q2", Position = 1, UserAnswer = "我的简答", Rev = 1,
        });
        await db.SaveChangesAsync();
        foreach (var q in await db.Questions.ToListAsync())
            await RecordEvidence.FreezeQuestionAsync(db, "r1", q, q.Position, 10);
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Objective_is_automatic_subjective_waits_and_manual_confirmation_is_revisioned()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedRecordAsync(db);

        var graded = await GradingService.GradeRecordAsync(db, "a1", "r1", "a1", 100);
        Assert.Equal(1, graded.Summary.Wrong);
        Assert.Equal(1, graded.Summary.PendingReview);
        Assert.Equal("pending_review", graded.Record.GradingStatus);
        Assert.Equal(0, graded.Record.Score, 3); // 待评主观题暂不计分，客观错题为 0
        var objective = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q1");
        Assert.Equal("server_auto", objective.GradingSource);
        Assert.Equal(0, objective.Earned, 3);
        var subjective = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q2");
        Assert.True(subjective.PendingReview != 0);
        Assert.Equal(0, subjective.Earned, 3);
        Assert.Equal(0, subjective.Correct);

        var rev = subjective.Rev;
        var (confirmed, error) = await GradingService.ConfirmManualAsync(
            db, "a1", "r1", "q2", 8, "要点完整", """{"points":8}""", rev, "a1", 200);
        Assert.Null(error);
        Assert.NotNull(confirmed);
        Assert.Equal("human", confirmed!.GradingSource);
        Assert.Equal("confirmed", confirmed.ReviewStatus);
        Assert.Equal(8, confirmed.Earned, 3);
        Assert.Equal(8, confirmed.SelfEarned!.Value, 3);
        Assert.False(confirmed.PendingReview != 0);
        Assert.Equal(rev + 1, confirmed.Rev);

        var record = await db.Records.SingleAsync(r => r.Gid == "r1");
        Assert.Equal(8, record.Score, 3);
        Assert.Equal(15, record.FullScore, 3);
        Assert.Equal("complete", record.GradingStatus);
        Assert.Equal("human", record.GradingSource);
        Assert.Equal("要点完整", confirmed.Comment);
        Assert.Equal("我的简答", confirmed.UserAnswer);
        Assert.Single(await db.GradingRevisions.Where(h => h.Source == "human").ToListAsync());
        var answerRevision = await db.Revisions.SingleAsync(r =>
            r.Entity == "record_answer" && r.Gid == "r1:q2" && r.Rev == confirmed.Rev);
        using var revisionPayload = System.Text.Json.JsonDocument.Parse(answerRevision.PayloadJson);
        Assert.Equal("要点完整", revisionPayload.RootElement.GetProperty("comment").GetString());

        var (_, conflict) = await GradingService.ConfirmManualAsync(
            db, "a1", "r1", "q2", 9, "旧页面", "", rev, "a1", 300);
        Assert.Equal("REV_CONFLICT", conflict);
        var (_, invalid) = await GradingService.ConfirmManualAsync(
            db, "a1", "r1", "q2", 11, "超分", "", confirmed.Rev, "a1", 300);
        Assert.Contains("0", invalid);
        Assert.Equal(8, (await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q2")).Earned, 3);
    }

    [Fact]
    public async Task Zero_is_a_valid_manual_score_and_missing_standard_answer_can_be_graded()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        await SeedRecordAsync(db);
        var q2 = await db.Questions.SingleAsync(q => q.Gid == "q2");
        q2.Answer = "";
        await db.SaveChangesAsync();
        db.RecordQuestionSnapshots.RemoveRange(db.RecordQuestionSnapshots.Where(s => s.QuestionGid == "q2"));
        await db.SaveChangesAsync();
        await GradingService.GradeRecordAsync(db, "a1", "r1", "a1", 100);
        var pending = await db.RecordAnswers.SingleAsync(a => a.QuestionGid == "q2");
        Assert.Equal(0,pending.Pending); Assert.NotEqual(0,pending.PendingReview);

        var (confirmed, error) = await GradingService.ConfirmManualAsync(
            db, "a1", "r1", "q2", 0, "未作答/无关", "", pending.Rev, "a1", 200);
        Assert.Null(error);
        Assert.Equal(0, confirmed!.Earned, 3);
        Assert.Equal("confirmed", confirmed.ReviewStatus);
        Assert.True(confirmed.Correct == 0);
        Assert.True(confirmed.Partial == 0);
        Assert.Equal(0,confirmed.Pending); Assert.Equal(0,confirmed.PendingReview);
        var record = await db.Records.SingleAsync(r => r.Gid == "r1");
        Assert.Equal(15, record.FullScore, 3);
        Assert.Equal("complete", record.GradingStatus);
    }
}
