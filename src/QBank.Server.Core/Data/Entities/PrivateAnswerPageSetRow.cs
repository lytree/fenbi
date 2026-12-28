using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>Private, independently revisioned page collection. No question media or ordinary sync references.</summary>
[Table("private_answer_page_sets")]
public sealed class PrivateAnswerPageSetRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [ConcurrencyCheck, Column("revision")] public int Revision { get; set; }
    [Column("question_fingerprint")] public string QuestionFingerprint { get; set; } = "";
    [Column("expected_pages")] public int ExpectedPages { get; set; }
    [Column("frozen_at")] public long FrozenAt { get; set; }
    [Column("frozen_answer_rev")] public int FrozenAnswerRev { get; set; }
    [Column("answer_fingerprint")] public string AnswerFingerprint { get; set; } = "";
    [Column("updated_at")] public long UpdatedAt { get; set; }
}

[Table("private_answer_pages")]
public sealed class PrivateAnswerPageRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("page_id")] public string PageId { get; set; } = "";
    [Column("page_order")] public int Order { get; set; }
    [Column("content_type")] public string ContentType { get; set; } = "";
    [Column("sha256")] public string Sha256 { get; set; } = "";
    [Column("byte_length")] public long ByteLength { get; set; }
    [Column("received_at")] public long ReceivedAt { get; set; }
    [Column("removed_at")] public long RemovedAt { get; set; }
    [Column("original")] public byte[] Original { get; set; } = [];
}
