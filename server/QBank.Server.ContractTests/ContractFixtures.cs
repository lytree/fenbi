#if QBANK_CONTRACT_TESTS
using System.Text.Json.Nodes;
using QBank.Server.Contracts;

namespace QBank.Server.ContractTests;

internal static class ContractFixtures
{
    public static JsonObject LoadEnums()
    {
        var path = Path.Combine(FindRepositoryRoot(), "tools", "contracts", "enums.json");
        return JsonNode.Parse(File.ReadAllText(path))!.AsObject();
    }

    public static JsonObject LoadReviewVectors()
    {
        var path = Path.Combine(FindRepositoryRoot(), "tools", "contracts", "review-vectors.json");
        return JsonNode.Parse(File.ReadAllText(path))!.AsObject();
    }

    public static JsonObject ValidSession() => new()
    {
        ["schemaVersion"] = 1,
        ["clientSessionId"] = "client-1",
        ["sessionMode"] = SessionContract.SessionModeExam,
        ["sourceType"] = SessionContract.SourceTypePaper,
        ["status"] = SessionContract.RecordStatusOngoing,
        ["gradingStatus"] = SessionContract.GradingStatusNotRequired,
        ["paperKindSnapshot"] = "REAL",
        ["settings"] = new JsonObject
        {
            ["timingEnabled"] = true,
            ["durationMin"] = 120,
            ["order"] = "paper",
            ["feedback"] = "after_submit",
        },
    };

    public static JsonObject ValidReviewEvent(string eventType = SessionContract.ReviewEventTypeResult)
    {
        var result = new JsonObject
        {
            ["eventId"] = "event-1",
            ["eventType"] = eventType,
            ["outcome"] = "wrong",
            ["occurredAt"] = 1_733_385_600_000,
            ["recordGid"] = "r1",
            ["questionGid"] = "q1",
        };

        switch (eventType)
        {
            case SessionContract.ReviewEventTypeResult:
                result["recordAnswerRev"] = 1;
                result["dedupeKey"] = "result:r1:q1:1";
                break;
            case SessionContract.ReviewEventTypeWithdrawn:
                result["dedupeKey"] = "withdraw:r1:q1";
                break;
            case SessionContract.ReviewEventTypeManualOverride:
                result["actionId"] = "action-1";
                result["dedupeKey"] = "manual:r1:q1:action-1";
                break;
        }

        return result;
    }

    private static string FindRepositoryRoot()
    {
        foreach (var start in new[] { AppContext.BaseDirectory, Directory.GetCurrentDirectory() })
        {
            var directory = new DirectoryInfo(start);
            while (directory is not null)
            {
                if (File.Exists(Path.Combine(directory.FullName, "tools", "contracts", "enums.json")))
                {
                    return directory.FullName;
                }

                directory = directory.Parent;
            }
        }

        throw new DirectoryNotFoundException(
            "Could not locate tools/contracts/enums.json from the test output or working directory.");
    }
}
#endif
