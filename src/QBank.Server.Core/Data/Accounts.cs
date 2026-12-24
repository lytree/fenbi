using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data;

public sealed record IssuedToken(string AccessToken, long ExpiresAt);

/// <summary>账号、令牌与变更日志。密码用 PBKDF2-SHA256 存 salt:hash。</summary>
public static class Accounts
{
    public static string HashPassword(string password, string? salt = null)
    {
        salt ??= Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, Encoding.UTF8.GetBytes(salt), 100_000, HashAlgorithmName.SHA256, 32);
        return $"{salt}:{Convert.ToHexString(hash).ToLowerInvariant()}";
    }

    public static bool VerifyPassword(string stored, string password)
    {
        var parts = stored.Split(':');
        if (parts.Length != 2) return false;
        var actual = Rfc2898DeriveBytes.Pbkdf2(password, Encoding.UTF8.GetBytes(parts[0]), 100_000, HashAlgorithmName.SHA256, 32);
        var expected = Convert.FromHexString(parts[1]);
        return expected.Length == actual.Length && CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    public static async Task<Account> CreateAsync(QBankDbContext db, string identifier, string password, long now,
        string role = "admin", string displayName = "", string? classId = null)
    {
        var account = new Account
        {
            Id = Guid.NewGuid().ToString(),
            Identifier = identifier,
            PasswordHash = HashPassword(password),
            Role = role,
            DisplayName = string.IsNullOrWhiteSpace(displayName) ? identifier : displayName.Trim(),
            ClassId = role == "student" ? classId : null,
            Status = "active",
            CreatedAt = now,
            UpdatedAt = now,
            PasswordChangedAt = now,
        };
        db.Accounts.Add(account);
        await db.SaveChangesAsync();
        return account;
    }

    public static async Task<IssuedToken> IssueTokenAsync(QBankDbContext db, string accountId, long now,
        long ttlMs = 24 * 60 * 60 * 1000)
    {
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        var expiresAt = now + ttlMs;
        db.Tokens.Add(new Token
        {
            Value = token,
            AccountId = accountId,
            CreatedAt = now,
            ExpiresAt = expiresAt,
        });
        await db.SaveChangesAsync();
        return new IssuedToken(token, expiresAt);
    }

    /// <summary>登记到变更表；调用方 SaveChanges 后可通过返回值的 Seq 拿到游标。</summary>
    public static Change RecordChange(QBankDbContext db, string accountId, string entity, string gid, string op,
        int rev, long now, string contextGid = "")
    {
        var change = new Change
        {
            AccountId = accountId,
            Entity = entity,
            Gid = gid,
            ContextGid = contextGid,
            Op = op,
            Rev = rev,
            UpdatedAt = now,
        };
        db.Changes.Add(change);
        return change;
    }

    public static async Task<(string Identifier, string Password, bool Generated)?> EnsureBootstrapAdminAsync(
        QBankDbContext db, IConfiguration config, long now)
    {
        if (await db.Accounts.AnyAsync()) return null;

        var identifier = config["QBANK_ADMIN_ID"] ?? "admin";
        var configured = config["QBANK_ADMIN_PASSWORD"];
        var password = string.IsNullOrWhiteSpace(configured)
            ? Convert.ToBase64String(RandomNumberGenerator.GetBytes(12)).Replace("+", "").Replace("/", "")
            : configured!;
        await CreateAsync(db, identifier, password, now);
        return (identifier, password, string.IsNullOrWhiteSpace(configured));
    }
}
