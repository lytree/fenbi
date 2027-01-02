using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Private S2 text receipts; do not transmit through ordinary draft sync.</summary>
[Table("essay_answer_drafts"), PrimaryKey(nameof(AccountId), nameof(RecordGid), nameof(QuestionGid))]
public sealed class EssayAnswerDraftRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("text")] public string Text { get; set; } = "";
    [Column("sections_json")] public string? SectionsJson { get; set; }
    [ConcurrencyCheck, Column("revision")] public int Revision { get; set; }
    [Column("received_at")] public long ReceivedAt { get; set; }
}