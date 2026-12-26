using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Private editor configuration. Ordinary learning DTOs must not expose this row.</summary>
[Table("essay_configuration_drafts"), PrimaryKey(nameof(AccountId), nameof(PaperGid))]
public sealed class EssayConfigurationDraftRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [ConcurrencyCheck, Column("revision")] public int Revision { get; set; }
    [Column("paper_rev")] public int PaperRev { get; set; }
    [Column("paper_content_rev")] public int PaperContentRev { get; set; }
    [Column("configuration_json")] public string ConfigurationJson { get; set; } = "";
    [Column("updated_at")] public long UpdatedAt { get; set; }
}

[Table("essay_configuration_versions"), PrimaryKey(nameof(AccountId), nameof(PaperGid), nameof(Revision))]
public sealed class EssayConfigurationVersionRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("revision")] public int Revision { get; set; }
    [Column("paper_rev")] public int PaperRev { get; set; }
    [Column("paper_content_rev")] public int PaperContentRev { get; set; }
    [Column("snapshot_json")] public string SnapshotJson { get; set; } = "";
    [Column("snapshot_hash")] public string SnapshotHash { get; set; } = "";
    [Column("published_at")] public long PublishedAt { get; set; }
}