using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ImportCommitTests
{
    private static QBankDbContext NewDb(SqliteConnection connection)
    {
        var options = new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options;
        return new QBankDbContext(options);
    }

    private static ImportRow ReadyImport(string id = "imp1") => new()
    {
        ImportId = id, AccountId = "a1", Status = "ready", FileName = "test.csv",
        CandidatesJson = "[]", CreatedAt = 1, UpdatedAt = 100,
    };

    private static JsonElement Payload(string json) => JsonDocument.Parse(json).RootElement;

    private static string Question(string id, string stem, string answer = "A", string type = "single",
        string options = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", double score = 5) => $$"""
    {
      "tempId": "{{id}}", "type": "{{type}}", "stem": "{{stem}}", "answer": "{{answer}}",
      "options": {{options}}, "analysis": "解析", "score": {{score}}, "selected": true
    }
    """;

    [Fact]
    public async Task New_paper_commits_questions_and_repeat_commit_is_idempotent()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        var import = ReadyImport();
        db.Imports.Add(import);
        await db.SaveChangesAsync();

        var root = Payload($$"""
        {
          "target": { "paperName": "导入测试卷" },
          "questions": [
            {{Question("t1", "第一题")}},
            {{Question("t2", "第二题", answer: "")}}
          ]
        }
        """);
        var (results, error) = await ImportCommitService.CommitAsync(db, db.Accounts.Single(), import, root, "dev", 200);
        Assert.Null(error);
        Assert.Equal(2, results!.Count);
        Assert.Equal("created", results[0].Action);
        Assert.Contains(results[1].Issues, i => i.Code == "MISSING_ANSWER" && i.Severity == "warning");
        await db.SaveChangesAsync();

        var paper = await db.Papers.SingleAsync();
        Assert.Equal("导入测试卷", paper.Name);
        Assert.Equal(10, paper.TotalScore, 3);
        Assert.Equal(2, await db.Questions.CountAsync(q => q.PaperGid == paper.Gid));
        Assert.Equal("confirmed", import.Status);
        Assert.Equal(paper.Gid, import.TargetPaperGid);
        Assert.Equal(2, await db.Changes.CountAsync(c => c.Entity == "question" && c.Op == "upsert"));

        var (again, repeatError) = await ImportCommitService.CommitAsync(
            db, db.Accounts.Single(), import, root, "dev", 300);
        Assert.Null(repeatError);
        Assert.NotNull(again);
        Assert.Equal(2, await db.Questions.CountAsync());
        Assert.Equal(1, await db.Papers.CountAsync());
    }

    [Fact]
    public async Task Candidate_groups_from_GET_can_be_committed_without_manual_flattening()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        var import = ReadyImport("grouped");
        db.Imports.Add(import);
        await db.SaveChangesAsync();

        var root = Payload($$"""
        {
          "target": { "paperName": "候选组试卷" },
          "duplicateStrategy": "new",
          "items": [{
            "strategy": "standard_blocks",
            "questions": [{{Question("t1", "组内第一题")}}, {{Question("t2", "组内第二题")}}]
          }]
        }
        """);
        var (results, error) = await ImportCommitService.CommitAsync(
            db, db.Accounts.Single(), import, root, "dev", 200);
        Assert.Null(error);
        Assert.Equal(2, results!.Count);
        Assert.Equal(2, results.Count(r => r.Action == "created"));
        Assert.Equal(2, await db.Questions.CountAsync());
    }

    [Fact]
    public async Task Invalid_question_prevents_whole_batch_from_creating_a_paper()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        var import = ReadyImport();
        db.Imports.Add(import);
        await db.SaveChangesAsync();

        var root = Payload($$"""
        {
          "target": { "paperName": "不应创建" },
          "questions": [
            {{Question("t1", "正常题")}},
            {{Question("t2", "选项错误", answer: "Z")}}
          ]
        }
        """);
        var (results, error) = await ImportCommitService.CommitAsync(db, db.Accounts.Single(), import, root, "dev", 200);
        Assert.NotNull(error);
        Assert.Contains(results ?? [], r => r.Action == "invalid" && r.Issues.Any(i => i.Code == "INVALID_ANSWER"));
        Assert.Empty(await db.Papers.ToListAsync());
        Assert.Empty(await db.Questions.ToListAsync());
        Assert.Equal("ready", import.Status);
    }

    [Fact]
    public async Task Duplicate_requires_choice_then_overwrite_checks_revision()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        var library = new Library { Gid = "lib1", AccountId = "a1", Name = "题库", Rev = 1 };
        var set = new PaperSet { Gid = "set1", LibraryGid = "lib1", Title = "组", Rev = 1 };
        var paper = new Paper { Gid = "p1", SetGid = "set1", Name = "已有卷", Rev = 1 };
        var existing = new Question
        {
            Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "重复题干",
            Answer = "A", OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""",
            Score = 5, Rev = 4,
        };
        db.AddRange(library, set, paper, existing);
        var import = ReadyImport();
        db.Imports.Add(import);
        await db.SaveChangesAsync();

        var root = Payload($$"""
        {
          "target": { "paperGid": "p1" },
          "questions": [{{Question("t1", "重复题干", answer: "B")}}]
        }
        """);
        var (previewResults, error) = await ImportCommitService.CommitAsync(
            db, db.Accounts.Single(), import, root, "dev", 200);
        Assert.Equal("DUPLICATE_CHOICE_REQUIRED", error);
        Assert.Equal("needs_choice", Assert.Single(previewResults!).Action);
        Assert.Equal(4, existing.Rev);

        var overwrite = Payload($$"""
        {
          "target": { "paperGid": "p1" },
          "questions": [{{Question("t1", "重复题干", answer: "B")}}],
          "duplicateStrategy": "overwrite"
        }
        """);
        // 自动匹配会填入 baseRev=4。
        var (results, commitError) = await ImportCommitService.CommitAsync(
            db, db.Accounts.Single(), import, overwrite, "dev", 201);
        Assert.Null(commitError);
        Assert.Equal("updated", Assert.Single(results!).Action);
        Assert.Equal(5, existing.Rev);
        Assert.Equal("B", existing.Answer);
        Assert.Single(await db.Questions.Where(q => q.PaperGid == "p1").ToListAsync());
        Assert.Equal(2, paper.Rev);

        // 已确认批次不会因旧 rev 再写一次。
        var (repeat, repeatError) = await ImportCommitService.CommitAsync(
            db, db.Accounts.Single(), import, overwrite, "dev", 202);
        Assert.Null(repeatError);
        Assert.NotNull(repeat);
        Assert.Equal(5, existing.Rev);
    }

    [Fact]
    public void Completeness_distinguishes_missing_answer_analysis_rubric_and_invalid_score()
    {
        var subjective = new Question
        {
            Type = "subjective", Stem = "简答", Answer = "参考答案", Score = 10,
            Analysis = "", Keywords = "", OptionsJson = "[]",
        };
        var report = QuestionCompleteness.Evaluate(subjective);
        Assert.True(report.StructurallyValid);
        Assert.True(report.AnswerReady);
        Assert.False(report.AutoGradable);
        Assert.True(report.AnalysisMissing);
        Assert.True(report.RubricMissing);
        Assert.DoesNotContain(report.Issues, i => i.Code == "MISSING_RUBRIC");
        subjective.Answer = "";
        Assert.True(QuestionCompleteness.Evaluate(subjective).AnswerReady);

        var invalid = new Question
        {
            Type = "single", Stem = "题", Answer = "Z", Score = -1,
            OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""",
        };
        var bad = QuestionCompleteness.Evaluate(invalid);
        Assert.False(bad.StructurallyValid);
        Assert.False(bad.ScoreValid);
        Assert.False(bad.AutoGradable);
        Assert.DoesNotContain(bad.Issues, i => i.Code == "INVALID_OPTIONS");
        Assert.Contains(bad.Issues, i => i.Code == "INVALID_ANSWER");

        var judge = new Question
        {
            Type = "judge", Stem = "判断", Answer = "正确", Score = 2,
            OptionsJson = """[{"key":"A","text":"正确"},{"key":"B","text":"错误"}]""",
        };
        Assert.True(QuestionCompleteness.Evaluate(judge).AutoGradable);
    }

    [Fact]
    public async Task Cross_account_target_paper_is_rejected()
    {
        using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "a" });
        db.Papers.Add(new Paper { Gid = "p-other", SetGid = "set-other", Name = "他人卷" });
        var import = ReadyImport();
        db.Imports.Add(import);
        await db.SaveChangesAsync();
        var root = Payload($$"""
        { "target": { "paperGid": "p-other" }, "questions": [{{Question("t1", "题")}}] }
        """);
        var (_, error) = await ImportCommitService.CommitAsync(db, db.Accounts.Single(), import, root, "dev", 200);
        Assert.Equal("找不到目标试卷", error);
    }
}
