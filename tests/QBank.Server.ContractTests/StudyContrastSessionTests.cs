using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using QBank.Server.Contracts;
using QBank.Server.Domain;
using static QBank.Server.Domain.StudyContrastContent;
using static QBank.Server.Domain.StudyContrastGroups;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyContrastSessionTests
{
    private static readonly JsonSerializerOptions Json=JsonSerializerOptions.Web;
    private static JsonElement LoadVectors()
    {
        foreach(var start in new[]{AppContext.BaseDirectory,Directory.GetCurrentDirectory()})
            for(var dir=new DirectoryInfo(start);dir is not null;dir=dir.Parent)
            {
                var path=Path.Combine(dir.FullName,"tools","contracts","study-contrast-vectors.json");
                if(File.Exists(path))return JsonDocument.Parse(File.ReadAllText(path)).RootElement.Clone();
            }
        throw new FileNotFoundException("study-contrast-vectors.json");
    }

    [Fact]
    public void Shared_M5_schema_semantic_vectors_reject_unconfirmed_and_invalid_snapshots()
    {
        var vectors=LoadVectors();
        foreach(var v in vectors.GetProperty("cases").EnumerateArray())
        {
            var error=StudyContrastSessionContract.Validate(v.GetProperty("payload"));
            Assert.True((error is null)==v.GetProperty("valid").GetBoolean(),
                v.GetProperty("id").GetString()+": "+error);
            if(v.TryGetProperty("error",out var field))Assert.Equal(field.GetString(),error);
        }
        var duplicate=JsonDocument.Parse("""{"schemaVersion":1,"schemaVersion":1,"deletedAt":1}""").RootElement;
        Assert.Equal("payload",StudyContrastSessionContract.Validate(duplicate));
        var decimalInteger=JsonDocument.Parse("""{"schemaVersion":1.0,"deletedAt":1.0}""").RootElement;
        Assert.Null(StudyContrastSessionContract.Validate(decimalInteger));
    }

    [Fact]
    public void Shared_v3_v4_vectors_count_active_sessions_and_keep_directions_and_old_members()
    {
        var scenario=LoadVectors().GetProperty("scenario");
        var space=scenario.GetProperty("spaceKey").GetString()!;
        var rows=scenario.GetProperty("sessions").EnumerateArray().Select(s=>new StudyContrastReview.Session(
            space,s.GetProperty("gid").GetString()!,s.GetProperty("payload"))).ToArray();
        var stats=StudyContrastReview.Summarize(rows.Append(rows[0])); // retry is not another attempt
        Assert.Equal(2,stats.Count);
        Assert.Equal(4,StudyContrastReview.Completed(rows[0].Payload));
        var v3=stats[0];
        Assert.Equal(3,v3.Key.ContentRev);
        Assert.Equal(4,v3.Completed);
        Assert.Equal(3,v3.ObjectiveAnswered);
        Assert.Equal(1,v3.ObjectiveCorrect);
        Assert.Equal(1d/3,v3.ObjectiveAccuracy);
        Assert.Equal(1,v3.ChoicesSkipped);
        Assert.Equal(1,v3.Unsure);
        Assert.Equal(2,v3.Directions.Count);
        Assert.All(v3.Directions,d=>Assert.Equal(1,d.Count));
        Assert.Contains(v3.Directions,d=>d.CorrectId=="word-a"&&d.SelectedId=="word-b");
        Assert.Contains(v3.Directions,d=>d.CorrectId=="word-b"&&d.SelectedId=="word-a");
        Assert.Contains(v3.Directions[0].Latest.Snapshot.GetProperty("options").EnumerateArray(),
            o=>o.GetProperty("wordId").GetString()=="word-b");
        Assert.DoesNotContain("word-b",rows[1].Payload.GetRawText());
        var v4=stats[1];
        Assert.Equal(4,v4.Key.ContentRev);
        Assert.Equal(2,v4.Completed);
        Assert.Equal(1,v4.ObjectiveAnswered);
        Assert.Equal(1,v4.ObjectiveCorrect);
        Assert.Equal(1,v4.Known);
        Assert.Empty(v4.Directions);
        var deleted=scenario.GetProperty("deletedSession");
        var tombstone=new StudyContrastReview.Session(space,deleted.GetProperty("gid").GetString()!,
            deleted.GetProperty("payload"));
        Assert.Equal(0,StudyContrastReview.Completed(tombstone.Payload));
        Assert.Equal(4,Assert.Single(StudyContrastReview.Summarize(rows.Append(tombstone))).Key.ContentRev);
        Assert.Equal(4,Assert.Single(StudyContrastReview.Summarize(new[]{tombstone}.Concat(rows))).Key.ContentRev);
        Assert.Equal(3,StudyContrastReview.Summarize(rows.Append(rows[0] with {SpaceKey="other-space"})).Count);
    }

    [Fact]
    public void Immutable_gid_write_and_tombstone_replay_never_mutate_history()
    {
        var rows=LoadVectors().GetProperty("scenario").GetProperty("sessions").EnumerateArray().ToArray();
        var payload=rows[0].GetProperty("payload");
        var other=rows[1].GetProperty("payload");
        var tomb=JsonDocument.Parse("""{"schemaVersion":1,"deletedAt":1798230000999}""").RootElement;
        var created=StudyContrastSessionContract.ClassifyMutation(0,null,null,payload);
        Assert.Equal("create",created.Status);Assert.Equal(1,created.Rev);
        Assert.Equal("conflict",StudyContrastSessionContract.ClassifyMutation(3,null,null,payload).Status);
        Assert.Equal("unchanged",StudyContrastSessionContract.ClassifyMutation(0,1,payload,payload).Status);
        Assert.Equal("IMMUTABLE_SESSION",StudyContrastSessionContract.ClassifyMutation(1,1,payload,other).Code);
        Assert.Equal("NOT_FOUND",StudyContrastSessionContract.ClassifyMutation(0,null,null,tomb).Code);
        Assert.Equal("conflict",StudyContrastSessionContract.ClassifyMutation(0,1,payload,tomb).Status);
        var deleted=StudyContrastSessionContract.ClassifyMutation(1,1,payload,tomb);
        Assert.Equal("delete",deleted.Status);Assert.Equal(2,deleted.Rev);
        Assert.Equal("unchanged",StudyContrastSessionContract.ClassifyMutation(1,2,tomb,tomb).Status);
        Assert.Equal("STUDY_SESSION_DELETED",StudyContrastSessionContract.ClassifyMutation(0,2,tomb,payload).Code);
        var first=new StudyContrastReview.Session("space",rows[0].GetProperty("gid").GetString()!,payload);
        Assert.Throws<InvalidDataException>(()=>StudyContrastReview.Summarize([first,first with {Payload=other}]));
    }

    private static JsonElement Element(JsonNode node)=>JsonSerializer.SerializeToElement(node,Json);
    private static JsonObject Node(object value)=>JsonSerializer.SerializeToNode(value,Json)!.AsObject();

    [Fact]
    public void Server_proof_binds_exact_group_snapshot_owner_and_host_but_not_user_answer()
    {
        // Random synthetic host key, never logged or persisted by this pure test.
        var key=RandomNumberGenerator.GetBytes(32);
        var otherKey=RandomNumberGenerator.GetBytes(32);
        var scope=StudyContrastProof.SpaceId(key);
        var owner="fixture-owner";
        var space=new WorkspaceInfo("workspace","words","合成组",false);
        var entries=new[]
        {
            new EntryInfo("a","workspace","dir","甲词","""{"meaning":"甲定义","example":"合成例句"}""",false),
            new EntryInfo("b","workspace","dir","乙词","""{"meaning":"乙定义"}""",false),
            new EntryInfo("c","workspace","dir","丙词","""{"meaning":"丙定义"}""",false)
        };
        var data=new WorkspaceData(space,[new("dir","workspace",null,"分类")],[],entries);
        var groupId=Guid.NewGuid().ToString("D");
        var definition=new Definition(groupId,space.Id,"辨析",null,[],["a","b"],
            [new(Guid.NewGuid().ToString("D"),"应选哪个词？",["a","b"],"a","合成确认",false)]);
        var preview=Project(scope,owner,3,data,definition);
        var confirmed=definition with {Choices=[definition.Choices[0] with
            {Confirmed=true,ConfirmationHash=Assert.Single(preview.ConfirmationOptions!).Fingerprint}]};
        var approved=Project(scope,owner,3,data,confirmed);
        var issued=StudyContrastProof.AttachProofs(key,owner,new LearningCatalog("workspace",3,"ready",
            [new(approved.Group!,approved.Questions,true)],0));
        var learning=Assert.Single(issued.Groups);
        var question=Assert.Single(learning.Questions);
        var member=learning.Group.Members.Single(m=>m.SourceItemId=="a");
        var other=learning.Group.Members.Single(m=>m.SourceItemId=="b");
        var choiceSnapshot=Node(question.Snapshot);
        choiceSnapshot["choiceId"]=question.ChoiceId;
        choiceSnapshot["confirmationHash"]=question.ConfirmationHash;
        choiceSnapshot["proof"]=question.Proof;
        var selfSnapshot=new JsonObject{
            ["word"]=member.Word,["reveal"]=Node(member),["value"]="unsure",
            ["proof"]=learning.MemberProofs![member.WordId]};
        var payload=new JsonObject
        {
            ["schemaVersion"]=1,["finishedAt"]=1798230000000L,["source"]="workspace",
            ["groupGid"]=groupId,["contentRev"]=3,["contentHash"]=learning.Group.ContentHash,
            ["items"]=new JsonArray(
                new JsonObject{["itemId"]=Guid.NewGuid().ToString("D"),["wordId"]=member.WordId,["mode"]="choice",
                    ["correctId"]=member.WordId,["selectedId"]=other.WordId,["durationMs"]=800,["snapshot"]=choiceSnapshot},
                new JsonObject{["itemId"]=Guid.NewGuid().ToString("D"),["wordId"]=member.WordId,["mode"]="self-assessment",
                    ["correctId"]=null,["selectedId"]=null,["durationMs"]=null,["snapshot"]=selfSnapshot})
        };
        Assert.Null(StudyContrastSessionContract.Validate(Element(payload)));
        Assert.True(StudyContrastProof.VerifySession(key,owner,Element(payload)));
        Assert.False(StudyContrastProof.VerifySession(key,"other-owner",Element(payload)));
        Assert.False(StudyContrastProof.VerifySession(otherKey,owner,Element(payload)));

        // User input is legitimately obtained after the signed material was downloaded.
        var reanswered=payload.DeepClone().AsObject();
        reanswered["items"]![0]!["selectedId"]=member.WordId;
        reanswered["items"]![1]!["snapshot"]!["value"]="known";
        reanswered["items"]![0]!["durationMs"]=1000;
        Assert.True(StudyContrastProof.VerifySession(key,owner,Element(reanswered)));
        var changed=payload.DeepClone().AsObject();
        changed["items"]![0]!["snapshot"]!["explanation"]="伪造解释";
        Assert.False(StudyContrastProof.VerifySession(key,owner,Element(changed)));
        var forged=payload.DeepClone().AsObject();
        forged["items"]![1]!["snapshot"]!["reveal"]!["meaning"]="伪造释义";
        Assert.False(StudyContrastProof.VerifySession(key,owner,Element(forged)));
        var crossVersion=payload.DeepClone().AsObject();
        crossVersion["contentRev"]=4;
        crossVersion["items"]![0]!["snapshot"]!["contentRev"]=4;
        Assert.False(StudyContrastProof.VerifySession(key,owner,Element(crossVersion)));

        // v4 group no longer has B; prior v3 served proof remains valid offline.
        var v4definition=confirmed with {MemberIds=["a","c"],Choices=[]};
        var v4=Project(scope,owner,4,data,v4definition);
        var newIssued=StudyContrastProof.AttachProofs(key,owner,new LearningCatalog("workspace",4,"ready",
            [new(v4.Group!,v4.Questions,true)],0));
        Assert.DoesNotContain(Assert.Single(newIssued.Groups).Group.Members,m=>m.SourceItemId=="b");
        Assert.Equal(3,learning.Group.ContentRev);
        Assert.True(StudyContrastProof.VerifySession(key,owner,Element(payload)));
    }
}
