using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
namespace QBank.Server.Data.Entities;

[Table("visual_scene_drafts"),PrimaryKey(nameof(AccountId),nameof(QuestionGid),nameof(Kind))]
public sealed class VisualSceneDraftRow
{
    [Column("account_id")] public string AccountId {get;set;}="";
    [Column("question_gid")] public string QuestionGid {get;set;}="";
    [Column("kind")] public string Kind {get;set;}="";
    [ConcurrencyCheck,Column("revision")] public int Revision {get;set;}
    [Column("question_rev")] public int QuestionRev {get;set;}
    [Column("question_fingerprint")] public string QuestionFingerprint {get;set;}="";
    [Column("scene_json")] public string SceneJson {get;set;}="";
    [Column("scene_hash")] public string SceneHash {get;set;}="";
    [Column("updated_at")] public long UpdatedAt {get;set;}
}
[Table("visual_scene_versions"),PrimaryKey(nameof(AccountId),nameof(QuestionGid),nameof(Kind),nameof(Revision))]
public sealed class VisualSceneVersionRow
{
    [Column("account_id")] public string AccountId {get;set;}="";
    [Column("question_gid")] public string QuestionGid {get;set;}="";
    [Column("kind")] public string Kind {get;set;}="";
    [Column("revision")] public int Revision {get;set;}
    [Column("question_rev")] public int QuestionRev {get;set;}
    [Column("question_fingerprint")] public string QuestionFingerprint {get;set;}="";
    [Column("snapshot_json")] public string SnapshotJson {get;set;}="";
    [Column("snapshot_hash")] public string SnapshotHash {get;set;}="";
    [Column("published_at")] public long PublishedAt {get;set;}
}