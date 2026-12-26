using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;

namespace QBank.Server.Domain;

/// <summary>Stable origin generation for client cursor validation. Only a verified full
/// restore rotates it; never changes sync data, receipts, or business revisions.</summary>
public static class StudyRestoreGeneration
{
    public const string Schema="""
        CREATE TABLE IF NOT EXISTS study_restore_generation(
            id INTEGER PRIMARY KEY CHECK(id=1),generation TEXT NOT NULL
        );
        """;
    // Recovery queries must not create a marker (only status initialization or verified restore may do so).
    public static Task<string?> ReadAsync(QBankDbContext db,CancellationToken ct=default)=>
        db.Database.SqlQueryRaw<string>("SELECT generation AS \"Value\" FROM study_restore_generation WHERE id=1").SingleOrDefaultAsync(ct);
    public static async Task<string> LoadAsync(QBankDbContext db,CancellationToken ct=default)
    {
        var result=await db.Database.SqlQueryRaw<string>(
            "SELECT generation AS \"Value\" FROM study_restore_generation WHERE id=1").SingleOrDefaultAsync(ct);
        if(result==null)
        {
            var candidate=Guid.NewGuid().ToString();
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO study_restore_generation(id,generation) VALUES(1,{candidate})
                ON CONFLICT(id) DO NOTHING
                """,ct);
            result=await db.Database.SqlQueryRaw<string>(
                "SELECT generation AS \"Value\" FROM study_restore_generation WHERE id=1").SingleAsync(ct);
        }
        return Guid.TryParseExact(result,"D",out _)?result:throw new InvalidDataException("Invalid restore generation");
    }

    public static async Task<string> RotateAfterVerifiedRestoreAsync(QBankDbContext db,CancellationToken ct=default)
    {
        var generation=Guid.NewGuid().ToString();
        await using var tx=await db.Database.BeginTransactionAsync(ct);
        // Older supported full backups may not contain the new marker table.
        await db.Database.ExecuteSqlRawAsync(Schema,ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO study_restore_generation(id,generation) VALUES(1,{generation})
            ON CONFLICT(id) DO UPDATE SET generation=excluded.generation
            """,ct);
        await tx.CommitAsync(ct);
        return generation;
    }
}