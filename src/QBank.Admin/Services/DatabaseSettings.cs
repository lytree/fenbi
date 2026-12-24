using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Npgsql;

namespace QBank.Admin.Services;

public sealed record DatabaseSettings
{
    public bool PostgreSql { get; init; }
    public string Host { get; init; } = "127.0.0.1";
    public int Port { get; init; } = 5432;
    public string Database { get; init; } = "qbank";
    public string Username { get; init; } = "postgres";
    public string ProtectedPassword { get; init; } = "";

    public string ReadPassword()
    {
        if (ProtectedPassword.Length == 0 || !OperatingSystem.IsWindows()) return "";
        return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(ProtectedPassword),
            null, DataProtectionScope.CurrentUser));
    }

    public static string Protect(string password)
    {
        if (password.Length == 0) return "";
        if (!OperatingSystem.IsWindows()) throw new InvalidOperationException("请留空密码并使用 PostgreSQL 密码文件。");
        return Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(password),
            null, DataProtectionScope.CurrentUser));
    }

    public string ConnectionString(string password) => new NpgsqlConnectionStringBuilder
    {
        Host = Host, Port = Port, Database = Database, Username = Username,
        Password = password.Length == 0 ? null : password,
    }.ConnectionString;

    public void Apply(ProcessStartInfo start, string dbPath)
    {
        var env = start.Environment;
        env["Db__Provider"] = PostgreSql ? "postgresql" : "sqlite";
        env["QBANK_DB"] = env["Db__Path"] = Path.GetFullPath(dbPath);
        env["Files__Path"] = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(dbPath))!, "media");
        if (PostgreSql) env["Db__ConnectionString"] = ConnectionString(ReadPassword());
        else env.Remove("Db__ConnectionString");
    }
}
