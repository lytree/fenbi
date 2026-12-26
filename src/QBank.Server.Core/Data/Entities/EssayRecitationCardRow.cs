using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Private manually sourced essay excerpts; deliberately independent from shared recitation documents.</summary>
[Table("essay_recitation_cards"),PrimaryKey(nameof(AccountId),nameof(Gid))]
public sealed class EssayRecitationCardRow
{
    [Column("account_id")] public string AccountId {get;set;}="";
    [Column("gid")] public string Gid {get;set;}="";
    [Column("record_gid")] public string RecordGid {get;set;}="";
    [Column("question_gid")] public string QuestionGid {get;set;}="";
    [Column("config_revision")] public int ConfigRevision {get;set;}
    [Column("config_hash")] public string ConfigHash {get;set;}="";
    [Column("source_kind")] public string SourceKind {get;set;}="";
    [Column("source_ref")] public string SourceRef {get;set;}="";
    [Column("source_revision")] public int SourceRevision {get;set;}
    [Column("source_hash")] public string SourceHash {get;set;}="";
    [Column("kind")] public string Kind {get;set;}="";
    [Column("excerpt")] public string Excerpt {get;set;}="";
    [Column("note")] public string Note {get;set;}="";
    [Column("queued")] public bool Queued {get;set;}
    [Column("next_review_at")] public long NextReviewAt {get;set;}
    [Column("review_count")] public int ReviewCount {get;set;}
    [Column("last_action")] public string LastAction {get;set;}="";
    [ConcurrencyCheck,Column("revision")] public int Revision {get;set;}
    [Column("created_at")] public long CreatedAt {get;set;}
    [Column("updated_at")] public long UpdatedAt {get;set;}
}