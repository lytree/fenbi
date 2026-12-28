using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>Owner-scoped immutable externally attested commitment; no raw image or signing private key.</summary>
[Table("private_answer_transfer_receipts")]
public sealed class PrivateAnswerTransferReceiptRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("source_center_id")] public string SourceCenterId { get; set; } = "";
    [Column("source_account_id")] public string SourceAccountId { get; set; } = "";
    [Column("source_key_fingerprint")] public string SourceKeyFingerprint { get; set; } = "";
    [Column("target_center_id")] public string TargetCenterId { get; set; } = "";
    [Column("commitment_fingerprint")] public string CommitmentFingerprint { get; set; } = "";
    [Column("package_sha256")] public string PackageSha256 { get; set; } = "";
    [Column("signed_payload_base64")] public string SignedPayloadBase64 { get; set; } = "";
    [Column("signature_base64")] public string SignatureBase64 { get; set; } = "";
    [Column("public_key_pem")] public string PublicKeyPem { get; set; } = "";
    [Column("introduced_commitment")] public int IntroducedCommitment { get; set; }
    [Column("imported_at")] public long ImportedAt { get; set; }
}
