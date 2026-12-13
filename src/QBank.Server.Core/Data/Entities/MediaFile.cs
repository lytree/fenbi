using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("media_files")]
public sealed class MediaFile
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("id")] public string Id { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("content_type")] public string ContentType { get; set; } = "application/octet-stream";
    [Column("kind")] public string Kind { get; set; } = "image";
    [Column("bytes")] public long Bytes { get; set; }
    [Column("sha256")] public string Sha256 { get; set; } = "";
    [Column("storage_path")] public string StoragePath { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
