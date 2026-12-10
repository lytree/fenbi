using System.Text.Json;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AttemptPackageParserTests
{
    private static JsonElement Parse(string json) => JsonDocument.Parse(json).RootElement;

    [Fact]
    public void Shared_attempt_vectors_match_parser_expectations()
    {
        var root = Parse(File.ReadAllText(Path.Combine(RepoRoot(), "tools", "contracts", "attempt-package-vectors.json")));
        foreach (var vector in root.GetProperty("packages").EnumerateArray())
        {
            var (package, issues) = AttemptPackageParser.Parse(vector.GetProperty("package"));
            var expected = vector.GetProperty("valid").GetBoolean();
            Assert.True(expected == (package is not null),
                $"{vector.GetProperty("id").GetString()}: {string.Join("; ", issues.Select(i => i.Code))}");
            if (expected)
            {
                Assert.Empty(issues);
                Assert.NotEmpty(package!.Answers);
            }
            else Assert.NotEmpty(issues);
        }
    }

    [Fact]
    public void Minimal_legacy_answer_and_structured_snapshot_are_preserved()
    {
        var root = Parse("""
        {
          "schemaVersion":1,"submissionId":"sub1",
          "record":{"recordGid":"r1","paperGid":"p1","status":"done","marked":["q1"]},
          "answers":[
            {"questionGid":"q1","position":0,"userAnswer":"B","spentSec":12},
            {"questionGid":"q2","position":1,"answerState":{"version":1,"kind":"subjective","payload":"答案"},
             "userAnswer":"答案","marked":true}
          ],
          "questionSnapshots":[{"questionGid":"q1","fingerprint":"fp","content":{"stem":"题","answer":"B"}}]
        }
        """);
        var (package, issues) = AttemptPackageParser.Parse(root);
        Assert.NotNull(package);
        Assert.Empty(issues);
        Assert.Equal("r1", package!.RecordGid);
        Assert.Equal(2, package.Answers.Count);
        Assert.True(package.Answers[1].Marked);
        Assert.Equal(12, package.Answers[0].SpentSec);
        Assert.Contains("\"subjective\"", package.Answers[1].AnswerStateJson);
        Assert.Single(package.Snapshots);
        Assert.Equal("fp", package.Snapshots[0].Fingerprint);
        Assert.Equal(["q1"], package.Marked);
    }

    [Fact]
    public void Duplicate_question_and_position_are_rejected()
    {
        var root = Parse("""
        {
          "schemaVersion":1,"submissionId":"sub1",
          "record":{"recordGid":"r1","paperGid":"p1","status":"done"},
          "answers":[
            {"questionGid":"q1","position":0},
            {"questionGid":"q1","position":0}
          ]
        }
        """);
        var (package, issues) = AttemptPackageParser.Parse(root);
        Assert.Null(package);
        Assert.Contains(issues, i => i.Code == "DUPLICATE_QUESTION");
        Assert.Contains(issues, i => i.Code == "DUPLICATE_POSITION");
    }

    [Fact]
    public void Draft_and_done_are_distinct_and_invalid_ids_cannot_access_storage()
    {
        var draft = Parse("""
        {"schemaVersion":1,"submissionId":"sub1","record":{"recordGid":"r1","paperGid":"p1","status":"ongoing"},
         "answers":[{"questionGid":"q1","position":0}]}
        """);
        var (package, issues) = AttemptPackageParser.Parse(draft);
        Assert.NotNull(package);
        Assert.Empty(issues);
        Assert.Equal("ongoing", package!.Status);

        var bad = Parse("""
        {"schemaVersion":1,"submissionId":"sub1","record":{"recordGid":"../r1","paperGid":"p1","status":"done"},
         "answers":[{"questionGid":"../q1","position":0}]}
        """);
        var (_, badIssues) = AttemptPackageParser.Parse(bad);
        Assert.Contains(badIssues, i => i.Code == "INVALID_RECORD_GID");
        Assert.Contains(badIssues, i => i.Code == "INVALID_QUESTION_GID");
    }

    private static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "tools", "contracts")))
            dir = dir.Parent;
        return dir?.FullName ?? throw new DirectoryNotFoundException("repo root with tools/contracts");
    }
}
