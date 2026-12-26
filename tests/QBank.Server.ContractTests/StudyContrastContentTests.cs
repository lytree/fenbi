using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

public class StudyContrastContentTests
{
    private readonly Xunit.Abstractions.ITestOutputHelper _output;
    public StudyContrastContentTests(Xunit.Abstractions.ITestOutputHelper output) => _output = output;

    private static JsonObject Parse(string text) => JsonNode.Parse(text)!.AsObject();

    // Synthetic content deliberately includes equal headwords, naked generic tags, separate
    // sources, deep paths, missing stable IDs and deleted items.
    private static JsonObject LegacyDoc() => Parse("""
        {"words":[
          {"id":1,"text":"甲词","category":"word","tag":"对比辨析·动作·建立","meaning":"甲义","comparison":"甲侧重","collocation":"甲搭配","example":"甲例","source":"词库一"},
          {"id":2,"text":"甲词","category":"word","tag":"对比辨析·动作·建立","meaning":"乙义","source":"词库一"},
          {"id":3,"text":"乙词","category":"word","tag":"对比辨析·动作·拆除","meaning":"乙义","source":"词库一"},
          {"id":4,"text":"丙词","category":"word","tag":"对比辨析·动作·拆除","meaning":"丙义","source":"词库一"},
          {"id":5,"text":"丁词","category":"word","tag":"对比辨析·动作·建立","meaning":"丁义","source":"词库二"},
          {"id":6,"text":"戊词","category":"word","tag":"对比辨析·动作·建立","meaning":"戊义","source":"词库二"},
          {"id":7,"text":"泛词一","category":"word","tag":"对比辨析","meaning":"泛义","source":"词库一"},
          {"id":8,"text":"泛词二","category":"word","tag":"对比辨析","meaning":"泛义","source":"词库一"},
          {"id":9,"text":"单词","category":"word","tag":"对比辨析·单项","meaning":"单义","source":"词库一"},
          {"id":10,"text":"删词","category":"word","tag":"对比辨析·动作·建立","meaning":"已删除","source":"词库一","deletedAt":100},
          {"text":"无ID","category":"word","tag":"对比辨析·动作·建立","meaning":"无映射","source":"词库一"},
          {"id":11,"text":"成语","category":"idiom","tag":"对比辨析·动作·建立","meaning":"成语义","source":"词库一"}
        ]}
        """);

    [Fact]
    public void Legacy_full_paths_and_sources_do_not_merge_generic_labels_or_unmapped_rows()
    {
        var doc = LegacyDoc();
        var original = doc.ToJsonString();
        var result = StudyContrastContent.ProjectLegacy("space", "owner", 3, doc);
        Assert.Equal(original, doc.ToJsonString());
        Assert.Equal("ready", result.Status);
        Assert.Equal("legacy", result.Source);
        Assert.Equal(1, result.UnmappedCount);
        Assert.Equal(3, result.Groups.Count);
        Assert.All(result.Groups, g => Assert.Equal(2, g.Members.Count));
        var sameSpelling = Assert.Single(result.Groups, g => g.Library == "词库一" && g.Path.Last() == "建立");
        Assert.Equal(2, sameSpelling.Members.Select(m => m.WordId).Distinct().Count());
        Assert.Equal(2, sameSpelling.Members.Select(m => m.Meaning).Distinct().Count());
        Assert.DoesNotContain(result.Groups.SelectMany(g => g.Members), m => m.Word.StartsWith("泛") || m.Word == "删词" || m.Word == "无ID");
        Assert.All(result.Groups, g => Assert.True(Guid.TryParseExact(g.GroupGid, "D", out _)));
        var otherSpace = StudyContrastContent.ProjectLegacy("other-space", "owner", 3, doc);
        var otherAccount = StudyContrastContent.ProjectLegacy("space", "other-owner", 3, doc);
        Assert.Empty(result.Groups.Select(g => g.GroupGid).Intersect(otherSpace.Groups.Select(g => g.GroupGid)));
        Assert.Empty(result.Groups.SelectMany(g => g.Members).Select(g => g.WordId)
            .Intersect(otherAccount.Groups.SelectMany(g => g.Members).Select(g => g.WordId)));
    }

    [Fact]
    public void Overrides_keep_member_ids_when_edited_but_builtin_csv_ordinals_never_define_identity()
    {
        var doc = LegacyDoc();
        var before = StudyContrastContent.ProjectLegacy("space", "owner", 3, doc);
        var group = before.Groups.Single(g => g.Library == "词库二");
        var id = group.Members.Single(m => m.SourceItemId == "5").WordId;
        var row = (JsonObject)doc["words"]![4]!;
        row["meaning"] = "丁义修订";
        var revised = StudyContrastContent.ProjectLegacy("space", "owner", 4, doc).Groups.Single(g => g.Library == "词库二");
        Assert.Equal(group.GroupGid, revised.GroupGid);
        Assert.Equal(id, revised.Members.Single(m => m.SourceItemId == "5").WordId);
        Assert.NotEqual(group.ContentHash, revised.ContentHash);

        var asset = StudyContrastContent.ProjectLegacy("space", "owner", 0, doc);
        row["id"] = 51; ((JsonObject)doc["words"]![5]!)["id"] = 52;
        var reordered = StudyContrastContent.ProjectLegacy("space", "owner", 0, doc);
        Assert.Equal(asset.Groups.SelectMany(g => g.Members).Select(m => m.WordId),
            reordered.Groups.SelectMany(g => g.Members).Select(m => m.WordId));
    }

    [Fact]
    public void Choice_and_self_assessment_freeze_only_explicit_valid_answers_and_snapshot_text()
    {
        var group = StudyContrastContent.ProjectLegacy("space", "owner", 3, LegacyDoc())
            .Groups.Single(g => g.Library == "词库二");
        var ids = group.Members.Select(m => m.WordId).Reverse().ToArray();
        var snapshot = StudyContrastContent.FreezeChoice(group, "应选择哪个词？", ids, ids[0], "人工确认解释", true);
        Assert.Equal(ids, snapshot.Options.Select(o => o.WordId));
        ids[0] = "outside";
        Assert.NotEqual(ids[0], snapshot.Options[0].WordId);
        Assert.Equal(group.ContentHash, snapshot.ContentHash);
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeChoice(group, "应选择哪个词？",
            ["outside", group.Members[1].WordId], "outside", "", true));
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeChoice(group, "应选择哪个词？",
            [group.Members[0].WordId, group.Members[0].WordId], group.Members[0].WordId, "", true));
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeChoice(group, "应选择哪个词？",
            group.Members.Select(m => m.WordId).ToArray(), group.Members[0].WordId, "", false));
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeChoice(group, $"{group.Members[0].Word} 的意思是什么？",
            group.Members.Select(m => m.WordId).ToArray(), group.Members[0].WordId, "", true));

        var homonyms = StudyContrastContent.ProjectLegacy("space", "owner", 3, LegacyDoc())
            .Groups.Single(g => g.Library == "词库一" && g.Path.Last() == "建立");
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeChoice(homonyms, "应选择哪个词？",
            homonyms.Members.Select(m => m.WordId).ToArray(), homonyms.Members[0].WordId, "", true));
        var self = StudyContrastContent.FreezeSelfAssessment(homonyms, homonyms.Members[0].WordId, "unsure");
        Assert.Equal("unsure", self.Value);
        Assert.Equal(homonyms.Members[0], self.Reveal);
        Assert.Throws<ArgumentException>(() => StudyContrastContent.FreezeSelfAssessment(homonyms, homonyms.Members[0].WordId, "revealed"));
    }

    private static ReciteDocRow Doc(string owner, string subject, string body) =>
        new() { AccountId = owner, Subject = subject, PayloadJson = body, Rev = 3 };

    [Fact]
    public async Task Read_current_uses_authenticated_account_and_never_reverts_to_legacy_after_migration()
    {
        await using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite("Data Source=:memory:;Foreign Keys=True").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var legacy = LegacyDoc();
        // The existing migration requires IDs for all source words, independent of this projection.
        legacy["words"]!.AsArray().RemoveAt(10);
        db.ReciteDocs.AddRange(
            Doc("owner", "words", legacy.ToJsonString()),
            Doc("owner", "common", """{"categories":[],"cards":[]}"""),
            Doc("owner", "library", """{"tags":[],"items":[]}"""),
            Doc("owner", "mindmap", """{"sections":[]}"""),
            Doc("other", "words", """{"words":[{"id":1,"text":"外号甲","category":"word","tag":"对比辨析·他人","meaning":"义甲"},{"id":2,"text":"外号乙","category":"word","tag":"对比辨析·他人","meaning":"义乙"}]}"""));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await StudyContrastContent.ReadCurrentAsync(db, "space", "owner");
        Assert.Equal("legacy", before.Source);
        Assert.Equal(3, before.Groups.Count);
        var other = await StudyContrastContent.ReadCurrentAsync(db, "space", "other");
        Assert.Single(other.Groups);
        Assert.Equal("他人", other.Groups[0].Path.Last());
        Assert.Empty(db.ChangeTracker.Entries());
        Assert.True(await ReciteMigration.ImportAsync(db, "owner"));
        var workspace = await StudyContrastContent.ReadCurrentAsync(db, "space", "owner");
        Assert.Equal("workspace", workspace.Source);
        Assert.Equal(3, workspace.Groups.Count);
        Assert.DoesNotContain(workspace.Groups.SelectMany(g => g.Members), m => m.Word.StartsWith("外号"));
        Assert.Empty(before.Groups.Select(g => g.GroupGid).Intersect(workspace.Groups.Select(g => g.GroupGid)));
        var folder = workspace.Groups.Single(g => g.Library == "词库二");
        var frozen = StudyContrastContent.FreezeSelfAssessment(folder, folder.Members[0].WordId, "known");
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({"owner"}, {2}, 'hide', {folder.Members[0].SourceItemId})");
        var hidden = await StudyContrastContent.ReadCurrentAsync(db, "space", "owner");
        Assert.Equal(2, hidden.ContentRev);
        Assert.Equal(2, hidden.Groups.Count); // group drops below minimum members
        Assert.Equal(1, frozen.ContentRev);
        Assert.Equal(folder.Members[0].Word, frozen.Word);
        var wsId = await db.Database.SqlQueryRaw<string>("SELECT id AS Value FROM recite_workspaces WHERE account_id='owner' AND kind='words'").SingleAsync();
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({"owner"}, {3}, 'archive', {wsId})");
        var archived = await StudyContrastContent.ReadCurrentAsync(db, "space", "owner");
        Assert.Equal("workspace", archived.Source);
        Assert.Equal("empty", archived.Status);
        Assert.Empty(archived.Groups);
        // A migrated owner cannot accidentally see old words in a temporarily empty workspace.
        Assert.Single((await StudyContrastContent.ReadCurrentAsync(db, "space", "other")).Groups);
    }

    [Fact]
    public void Explicit_nested_workspaces_use_folder_membership_and_stable_native_ids()
    {
        StudyContrastContent.WorkspaceInfo[] spaces = [new("a", "words", "词库", false),
            new("b", "words", "归档词库", true), new("c", "qa", "问答", false)];
        StudyContrastContent.FolderInfo[] folders = [new("root", "a", null, "对比辨析"),
            new("x", "a", "root", "甲类"),new("y", "a", "root", "乙类"),
            new("b-root", "b", null, "对比辨析"),new("b-x", "b", "b-root", "甲类")];
        StudyContrastContent.EntryInfo[] entries =
        [
            new("1","a","x","甲","""{"meaning":"义甲","additionalDirectoryIds":["y"]}""",false),
            new("2","a","x","乙","""{"meaning":"义乙"}""",false),
            new("3","a","y","丙","""{"meaning":"义丙"}""",false),
            new("4","a","x","隐藏","""{"meaning":"隐藏义"}""",true),
            new("5","b","b-x","归档甲","""{"meaning":"义甲"}""",false),
            new("6","b","b-x","归档乙","""{"meaning":"义乙"}""",false),
            new("7","a","root","泛词","""{"meaning":"泛义"}""",false)
        ];
        var read = StudyContrastContent.ProjectWorkspace("space", "owner", 3, spaces, folders, [], entries, [], []);
        Assert.Equal(2, read.Groups.Count);
        var groupX = read.Groups.Single(g => g.Path.Last() == "甲类");
        var groupY = read.Groups.Single(g => g.Path.Last() == "乙类");
        Assert.Equal(groupX.Members.Single(m=>m.Word=="甲").WordId, groupY.Members.Single(m=>m.Word=="甲").WordId);
        var renamed = folders.Select(f=>f.Id=="x"?f with {Name="更名"}:f);
        var revised = StudyContrastContent.ProjectWorkspace("space", "owner", 4, spaces, renamed, [], entries, [], []);
        var updated = revised.Groups.Single(g=>g.Path.Last()=="更名");
        Assert.Equal(groupX.GroupGid, updated.GroupGid);
        Assert.Equal(groupX.Members.Select(m=>m.WordId), updated.Members.Select(m=>m.WordId));
        Assert.NotEqual(groupX.ContentHash, updated.ContentHash);
    }

    [Fact]
    public void Bundled_words_have_real_subgroups_but_generic_marker_is_not_a_group()
    {
        // Bundled repository asset only; never touches an account's database.
        var doc = ReciteContent.ReadOnlyDefault(ReciteContent.SubjectWords);
        var result = StudyContrastContent.ProjectLegacy("fixture-space","fixture-owner",0,doc);
        Assert.Equal("ready",result.Status);
        Assert.NotEmpty(result.Groups);
        Assert.All(result.Groups,g=>{
            Assert.True(g.Path.Count>=2);
            Assert.Contains("对比辨析",g.Path);
            Assert.True(g.Members.Count>=2);
        });
        _output.WriteLine($"M5 bundled projection: {result.Groups.Count} groups, {result.Groups.Sum(g=>g.Members.Count)} memberships, {result.Groups.SelectMany(g=>g.Members).Select(m=>m.WordId).Distinct().Count()} distinct members");
    }

}
