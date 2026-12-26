using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>Durable host-only HMAC key. Full physical backup carries it; no personal DTO exposes it.</summary>
public static class StudyContrastKeyStore
{
    public static async Task<byte[]> LoadAsync(QBankDbContext db,CancellationToken ct=default)
    {
        var encoded=await db.Database.SqlQueryRaw<string>(
            "SELECT secret AS \"Value\" FROM study_contrast_proof_key WHERE id=1").SingleOrDefaultAsync(ct);
        if(encoded==null)
        {
            var candidate=Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO study_contrast_proof_key(id,secret) VALUES(1,{candidate})
                ON CONFLICT(id) DO NOTHING
                """,ct);
            encoded=await db.Database.SqlQueryRaw<string>(
                "SELECT secret AS \"Value\" FROM study_contrast_proof_key WHERE id=1").SingleAsync(ct);
        }
        try
        {
            var key=Convert.FromBase64String(encoded);
            if(key.Length==32)return key;
        }
        catch(FormatException){}
        // Never silently make a replacement key: old verified offline snapshots would be lost.
        throw new InvalidDataException("Contrast proof key integrity check failed");
    }
}
