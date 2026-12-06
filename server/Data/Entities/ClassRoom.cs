using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>行政班：一名负责教师，学生本轮只属于一个班。</summary>
[Table("classes")]
public sealed class ClassRoom
{
    [Key, Column("id")] public string Id { get; set; } = "";
    [Column("organization_id")] public string OrganizationId { get; set; } = "default";
    [Column("name")] public string Name { get; set; } = "";
    [Column("teacher_id")] public string TeacherId { get; set; } = "";
    [Column("status")] public string Status { get; set; } = "active";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
