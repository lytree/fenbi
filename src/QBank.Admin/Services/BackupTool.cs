using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;

namespace QBank.Admin.Services;

internal static class BackupTool
{
    public static string PackageKind(string path)
    {
        try
        {
            using var file = File.OpenRead(path);
            using var zip = Path.GetExtension(path).Equals(".zip", StringComparison.OrdinalIgnoreCase)
                ? new ZipArchive(file, ZipArchiveMode.Read) : null;
            var entry = zip?.GetEntry("manifest.json");
            if (zip != null && entry == null) return "压缩包";
            if ((entry?.Length ?? file.Length) > 25 * 1024 * 1024) return "未知包";
            using var stream = entry?.Open() ?? file;
            using var json = JsonDocument.Parse(stream);
            var root = json.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return "未知包";
            if (root.TryGetProperty("packageType", out var type))
                return type.GetString() switch
                {
                    "attempt-package" => "做题包",
                    "system-backup" => "系统备份包",
                    _ => "未知包",
                };
            if (root.TryGetProperty("database", out var db) && db.ValueKind == JsonValueKind.String
                && db.GetString() is "qbank.sqlite" or "qbank.dump" && root.TryGetProperty("sha256", out _))
                return "系统备份包";
            if (zip == null) return "未知包";
            return zip.GetEntry("qbank.db") != null ? "客户端备份包" : "压缩包";
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or JsonException or UnauthorizedAccessException or InvalidOperationException)
        {
            return "未知包";
        }
    }

    public static async Task RunAsync(string exe, DatabaseSettings settings, string dbPath, string zip, string? destination)
    {
        var dll = exe.EndsWith(".dll", StringComparison.OrdinalIgnoreCase);
        var start = new ProcessStartInfo(dll ? "dotnet" : exe)
        {
            WorkingDirectory = Path.GetDirectoryName(exe)!,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8,
        };
        if (dll) start.ArgumentList.Add(exe);
        settings.Apply(start, dbPath);
        start.ArgumentList.Add(destination == null ? "backup" : "restore");
        start.ArgumentList.Add(zip);
        if (destination != null)
        {
            start.ArgumentList.Add("--destination");
            start.ArgumentList.Add(destination);
        }
        using var process = Process.Start(start) ?? throw new IOException("无法启动 QBank.Cli");
        var errors = process.StandardError.ReadToEndAsync();
        var output = process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync();
        await output;
        var error = await errors;
        if (process.ExitCode != 0 || !(destination == null ? File.Exists(zip) : Directory.Exists(destination)))
            throw new IOException(error.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()
                ?? $"请检查 QBank.Cli 版本和数据库配置（退出码 {process.ExitCode}）");
    }
}
