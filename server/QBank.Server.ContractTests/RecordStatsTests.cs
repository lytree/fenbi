#if QBANK_CONTRACT_TESTS
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>Task 11：记录统计按模板 / 来源 / 卷种 / 模块聚合，总数与明细一致且账号隔离。</summary>
public sealed class RecordStatsTests
{
    private const string AccountId = "acc-1";

    private static async Task<(QBankDbContext Db, SqliteConnection Connection)> NewDbAsync()
    {
        var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite(connection)
            .Options;
        var db = new QBankDbContext(options);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.Accounts.AddRange(
            new Account { Id = AccountId, Identifier = "tester", PasswordHash = "x", CreatedAt = 1 },
            new Account { Id = "acc-2", Identifier = "other", PasswordHash = "x", CreatedAt = 1 });
        db.Questions.AddRange(
            new Question { Gid = "q1", PaperGid = "p1", Subject = "言语理解", Type = "single" },
            new Question { Gid = "q2", PaperGid = "p1", Subject = "数量关系", Type = "subjective" },
            new Question { Gid = "q3", PaperGid = "p1", Subject = "资料分析", Type = "single" });
        db.Records.AddRange(
            new RecordRow
            {
                Gid = "r1", AccountId = AccountId, PaperGid = "p1", Name = "整卷考试",
                Mode = "exam", SessionMode = "exam", SourceType = "paper", Preset = "paper_exam",
                PaperKindSnapshot = "real", Status = "done", Score = 3, FullScore = 4,
                ClientSessionId = "cs-1", SubmittedAt = 100,
            },
            new RecordRow
            {
                Gid = "r2", AccountId = AccountId, PaperGid = "p1", Name = "错题重练",
                Mode = "practice", SessionMode = "practice", SourceType = "wrong", Preset = "wrong_redo",
                PaperKindSnapshot = "mock", Status = "done", Score = 1, FullScore = 2,
                ClientSessionId = "cs-2", SubmittedAt = 200,
            },
            new RecordRow
            {
                Gid = "r3", AccountId = "acc-2", PaperGid = "p9", Name = "别人的记录",
                Mode = "exam", SessionMode = "exam", SourceType = "paper", Status = "done",
                Score = 99, FullScore = 99, ClientSessionId = "cs-3",
            });
        db.RecordAnswers.AddRange(
            new RecordAnswerRow
            {
                RecordGid = "r1", QuestionGid = "q1", Position = 0, UserAnswer = "A",
                Correct = 1, Earned = 2, Full = 2,
            },
            new RecordAnswerRow
            {
                RecordGid = "r1", QuestionGid = "q2", Position = 1, UserAnswer = "待评",
                PendingReview = 1, ReviewStatus = "pending_review", Earned = 0, Full = 2,
            },
            new RecordAnswerRow
            {
                RecordGid = "r2", QuestionGid = "q3", Position = 0, UserAnswer = "A",
                Partial = 1, Earned = 1, Full = 2,
            },
            new RecordAnswerRow
            {
                RecordGid = "r3", QuestionGid = "q1", Position = 0, UserAnswer = "A",
                Correct = 1, Earned = 99, Full = 99,
            });
        await db.SaveChangesAsync();
        return (db, connection);
    }

    [Fact]
    public async Task Aggregates_records_by_mode_source_kind_and_module()
    {
        var (db, connection) = await NewDbAsync();
        await using (db)
        await using (connection)
        {
            var stats = await RecordStats.BuildAsync(db, AccountId);

            Assert.Equal(2, stats.Records);
            Assert.Equal(3, stats.Answers);
            Assert.Equal(3, stats.Answered);
            Assert.Equal(1, stats.Correct);
            Assert.Equal(1, stats.Partial);
            Assert.Equal(1, stats.PendingReview);
            Assert.Equal(3, stats.Earned, 3);
            Assert.Equal(6, stats.Full, 3);
            Assert.Equal(4, stats.Score, 3);
            Assert.Equal(6, stats.FullScore, 3);

            Assert.Equal(new[] { "exam", "practice" }, stats.BySessionMode.Select(x => x.Key).OrderBy(x => x));
            Assert.Equal(1, stats.BySessionMode.Single(x => x.Key == "exam").Records);
            Assert.Equal(1, stats.BySessionMode.Single(x => x.Key == "practice").Records);
            Assert.Equal(new[] { "paper", "wrong" }, stats.BySourceType.Select(x => x.Key).OrderBy(x => x));
            Assert.Equal(new[] { "mock", "real" }, stats.ByPaperKind.Select(x => x.Key).OrderBy(x => x));

            Assert.Equal(3, stats.ByModule.Count);
            Assert.Equal(3, stats.ByModule.Sum(x => x.Answers));
            Assert.Equal(1, stats.ByModule.Single(x => x.Key == "言语理解").Correct);
            Assert.Equal(1, stats.ByModule.Single(x => x.Key == "数量关系").PendingReview);
            Assert.Equal(1, stats.ByModule.Single(x => x.Key == "资料分析").Partial);
            Assert.Equal(1, stats.ByModule.Single(x => x.Key == "资料分析").Records);
        }
    }

    [Fact]
    public async Task Stats_are_account_scoped_and_filters_match_list()
    {
        var (db, connection) = await NewDbAsync();
        await using (db)
        await using (connection)
        {
            var other = await RecordStats.BuildAsync(db, "acc-2");
            Assert.Equal(1, other.Records);
            Assert.Equal(99, other.Earned, 3);
            Assert.Single(other.ByModule);

            var done = await RecordStats.BuildAsync(db, AccountId, status: "done");
            Assert.Equal(2, done.Records);

            var ongoing = await RecordStats.BuildAsync(db, AccountId, status: "ongoing");
            Assert.Equal(0, ongoing.Records);
            Assert.Empty(ongoing.ByModule);

            var paper = await RecordStats.BuildAsync(db, AccountId, paperGid: "p1");
            Assert.Equal(2, paper.Records);

            var missing = await RecordStats.BuildAsync(db, AccountId, paperGid: "p9");
            Assert.Equal(0, missing.Records);
        }
    }
}
#endif
