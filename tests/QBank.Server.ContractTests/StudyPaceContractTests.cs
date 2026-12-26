using System.Text.Json;
using System.Text.Json.Nodes;
using QBank.Server.Contracts;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyPaceContractTests
{
    private const string Gid = "64b782e3-169b-4382-9d87-01fa16af54e5";
    private const string RecordGid = "web-Exam-1";

    private static JsonObject Fixture(string name)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "tools", "contracts", name);
            if (File.Exists(path)) return JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        }
        throw new FileNotFoundException(name);
    }

    private static JsonObject Result() => Fixture("study-pace-contract-vectors.json")["cases"]!.AsArray()
        .Single(x => x!["id"]!.GetValue<string>() == "valid_web_record_and_repeat_question")!["payload"]!.DeepClone().AsObject();
    private static JsonElement Element(JsonNode node) => JsonSerializer.SerializeToElement(node);

    public static IEnumerable<object?[]> ContractCases()
    {
        foreach (var vector in Fixture("study-pace-contract-vectors.json")["cases"]!.AsArray())
        {
            yield return new object?[]
            {
                vector!["id"]!.GetValue<string>(), vector["entity"]!.GetValue<string>(),
                vector["gid"]!.GetValue<string>(), vector["payload"]!.ToJsonString(),
                vector["expectedField"]?.GetValue<string>(),
            };
        }
    }

    [Theory]
    [MemberData(nameof(ContractCases))]
    public void Shared_vectors_validate_without_modifying_frozen_payload(
        string id, string entity, string gid, string rawPayload, string? expectedField)
    {
        using var doc = JsonDocument.Parse(rawPayload);
        var actual = StudyPaceContract.Validate(entity, gid, doc.RootElement);
        Assert.True(expectedField == actual, $"{id}: expected {expectedField ?? "valid"}, received {actual ?? "valid"}");
        Assert.Equal(rawPayload, doc.RootElement.GetRawText());
    }

    private static StudyPaceContract.ParentRecord Parent() => new(
        "qa-owner-a", RecordGid, SessionContract.RecordStatusDone, 1798301101000, false,
        new[] { new StudyPaceContract.ParentItem(0, "q-repeat"), new StudyPaceContract.ParentItem(1, "q-repeat") }, 30);

    [Fact]
    public void Parent_link_uses_exact_owner_record_and_position_not_question_identity()
    {
        // Future DB integration must source this trusted final order from RecordRow.SelectionJson.questionGids
        // on normal submissions. Only when absent should trusted RecordItems/Answers be used by position.
        // The original repeated-question grading limitation is not fixed by this contract.
        var payload = Element(Result());
        var parent = Parent();
        Assert.Null(StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, "qa-owner-b", parent));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, null));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { RecordGid = "web-exam-1" }));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { Status = SessionContract.RecordStatusOngoing }));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { SubmittedAt = 0 }));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { Deleted = true }));
        Assert.Equal("questionMap", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with
        {
            Items = new[] { new StudyPaceContract.ParentItem(0, "q-repeat") },
        }));
        Assert.Equal("questionMap.questionGid", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with
        {
            Items = new[] { new StudyPaceContract.ParentItem(0, "q-repeat"), new StudyPaceContract.ParentItem(1, "altered") },
        }));
        Assert.Equal("questionMap", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with
        {
            Items = new[] { new StudyPaceContract.ParentItem(0, "q-repeat"), new StudyPaceContract.ParentItem(0, "q-repeat") },
        }));
        Assert.Equal("profileSnapshot.sections.budgetSec", StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { ExamBudgetSec = 29 }));
        Assert.Null(StudyPaceContract.ValidateResultAgainstParent(Gid, payload, parent.AccountId, parent with { ExamBudgetSec = null }));
        Assert.Equal("recordGid", StudyPaceContract.ValidateResultAgainstParent(Gid,
            Element(new JsonObject { ["schemaVersion"] = 1, ["deletedAt"] = 1798301101000L }), parent.AccountId, parent));
    }

    [Fact]
    public void Android_parent_uuid_is_preserved_and_distinct_result_uuid_required()
    {
        var result = Result();
        const string androidRecord = "036e049d-4f7a-4c30-b93e-19872af36c62";
        result["recordGid"] = androidRecord;
        var parent = Parent() with { RecordGid = androidRecord };
        Assert.Null(StudyPaceContract.ValidateResultAgainstParent(Gid, Element(result), parent.AccountId, parent));
        Assert.Equal("gid", StudyPaceContract.ValidateResultAgainstParent(androidRecord, Element(result), parent.AccountId, parent));
    }

    [Fact]
    public void Shared_monotonic_timing_and_threshold_vectors_use_exact_totals()
    {
        var fixture = Fixture("study-pace-vectors.json");
        var scenario = fixture["scenario"]!;
        var itemTimes = scenario["expected"]!["itemTimes"]!;
        var result = Result();
        result["activeMs"] = scenario["expected"]!["activeMs"]!.GetValue<long>();
        result["navigationMs"] = scenario["expected"]!["navigationMs"]!.GetValue<long>();
        foreach (var item in result["itemTimes"]!.AsArray())
        {
            var position = item!["position"]!.GetValue<int>().ToString();
            item["durationMs"] = itemTimes[position]!.GetValue<long>();
        }
        Assert.Null(StudyPaceContract.Validate(StudyPaceContract.ResultEntity, Gid, Element(result)));
        var totals = StudyPaceContract.SectionTotals(Element(result));
        foreach (var pair in scenario["sectionTotals"]!.AsObject())
            Assert.Equal(pair.Value!.GetValue<long>(), totals[pair.Key]);
        // Missing time remains null even if other module and whole-exam time are known.
        result["itemTimes"]![1]!["durationMs"] = null;
        Assert.Null(StudyPaceContract.Validate(StudyPaceContract.ResultEntity, Gid, Element(result)));
        Assert.Equal(1200L, StudyPaceContract.SectionTotals(Element(result))["A"]);
        Assert.Null(StudyPaceContract.SectionTotals(Element(result))["B"]);

        foreach (var x in fixture["threshold"]!.AsArray())
            Assert.Equal(x!["expected"]?.GetValue<bool>(), StudyPaceContract.IsOverTarget(x["durationMs"]?.GetValue<long>(),
                x["budgetSec"]!.GetValue<int>(), x["count"]!.GetValue<int>()));
        foreach (var x in fixture["warning"]!.AsArray())
        {
            var resultWarning = StudyPaceContract.Warning(x!["previous"]!.GetValue<long>(), x["remaining"]!.GetValue<long>(),
                x["budgetSec"]!.GetValue<int>(), x["warningSec"]!.GetValue<int>(), false, false);
            Assert.Equal(x["expected"]?.GetValue<string>(), resultWarning.Alarm);
        }
        var first = StudyPaceContract.Warning(15000, 9000, 20, 10, false, false);
        Assert.Null(StudyPaceContract.Warning(15000, 8000, 20, 10, first.WarningSeen, first.ZeroSeen).Alarm);
        var second = StudyPaceContract.Warning(9000, -50, 20, 10, first.WarningSeen, first.ZeroSeen);
        Assert.Equal("zero", second.Alarm);
        Assert.Null(StudyPaceContract.Warning(1000, -50, 20, 10, second.WarningSeen, second.ZeroSeen).Alarm);
    }

    [Fact]
    public void Math_integer_and_duplicate_json_members_are_checked()
    {
        var raw = Result().ToJsonString();
        raw = raw.Replace("\"schemaVersion\":1", "\"schemaVersion\":1.0")
            .Replace("\"durationMs\":1200", "\"durationMs\":1.2e3");
        using var good = JsonDocument.Parse(raw);
        Assert.Null(StudyPaceContract.Validate(StudyPaceContract.ResultEntity, Gid, good.RootElement));
        using var duplicate = JsonDocument.Parse(raw.Replace("\"schemaVersion\":1.0", "\"schemaVersion\":1.0,\"schemaVersion\":1"));
        Assert.Equal("payload", StudyPaceContract.Validate(StudyPaceContract.ResultEntity, Gid, duplicate.RootElement));
        using var innerDuplicate = JsonDocument.Parse(raw.Replace("\"durationMs\":1.2e3", "\"durationMs\":1.2e3,\"durationMs\":1200"));
        Assert.Equal("payload", StudyPaceContract.Validate(StudyPaceContract.ResultEntity, Gid, innerDuplicate.RootElement));
    }

    [Fact]
    public void Position_coverage_is_order_independent_but_cannot_be_guessed_from_question_gid()
    {
        var result = Result();
        var map = result["questionMap"]!.AsArray();
        var item = map[0]!.DeepClone();
        map.RemoveAt(0);
        map.Add(item);
        var times = result["itemTimes"]!.AsArray();
        var time = times[0]!.DeepClone();
        times.RemoveAt(0);
        times.Add(time);
        var parent = Parent();
        Assert.Null(StudyPaceContract.ValidateResultAgainstParent(Gid, Element(result), parent.AccountId, parent));
        Assert.Equal(1200L, StudyPaceContract.SectionTotals(Element(result))["A"]);
        Assert.Equal(2000L, StudyPaceContract.SectionTotals(Element(result))["B"]);
    }
}
