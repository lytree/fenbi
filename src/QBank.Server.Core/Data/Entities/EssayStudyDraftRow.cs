using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Private, versioned material selections and outline; independent from answers and scores.</summary>
[Table("essay_study_drafts"), PrimaryKey(nameof(AccountId),nameof(RecordGid),nameof(QuestionGid))]
public sealed class EssayStudyDraftRow
{
    [Column("account_id")] public string AccountId {get;set;}="";
    [Column("record_gid")] public string RecordGid {get;set;}="";
    [Column("question_gid")] public string QuestionGid {get;set;}="";
    [Column("config_revision")] public int ConfigRevision {get;set;}
    [Column("config_hash")] public string ConfigHash {get;set;}="";
    [ConcurrencyCheck,Column("revision")] public int Revision {get;set;}
    [Column("payload_json")] public string PayloadJson {get;set;}="{}";
    [Column("updated_at")] public long UpdatedAt {get;set;}
}