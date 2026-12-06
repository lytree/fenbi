using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Http;

/// <summary>跨端点共用的请求上限、认证与 JSON / HTTP 辅助。</summary>
public static class Api
{
    public const long MaxJsonBytes = 25L * 1024 * 1024;
    public const long MaxZipBytes = 50L * 1024 * 1024;
    public const long MaxFileBytes = 25L * 1024 * 1024;

    /// <summary>同步 / 变更流共用的序列化口径：Web 默认 + 忽略 null。</summary>
    public static readonly JsonSerializerOptions PushJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    public static IResult Unauthorized() => Error(401, "UNAUTHORIZED", "需要登录：Bearer 设备令牌");

    public static IResult Error(int status, string code, string message, object? details = null) =>
        Results.Json(new { error = new { code, message, details } }, statusCode: status);

    public static string? Bearer(HttpRequest request)
    {
        var header = request.Headers.Authorization.ToString();
        return header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
            ? header["Bearer ".Length..].Trim()
            : null;
    }

    public static async Task<Account?> Auth(HttpRequest request, QBankDbContext db, long now)
    {
        var token = Bearer(request);
        if (string.IsNullOrWhiteSpace(token)) return null;
        return await db.Tokens.AsNoTracking()
            .Where(t => t.Value == token && t.ExpiresAt > now)
            .Join(db.Accounts.AsNoTracking(), t => t.AccountId, a => a.Id, (t, a) => a)
            .Where(a => a.Status == "active")
            .FirstOrDefaultAsync();
    }

    public static async Task<JsonElement?> ReadJson(HttpRequest request, long maxBytes)
    {
        if (request.ContentLength is { } length && length > maxBytes) return null;
        using var reader = new StreamReader(request.Body, Encoding.UTF8);
        var raw = await reader.ReadToEndAsync();
        if (string.IsNullOrWhiteSpace(raw)) return null;
        if (Encoding.UTF8.GetByteCount(raw) > maxBytes) return null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            return doc.RootElement.Clone();
        }
        catch
        {
            return null;
        }
    }

    public static string Text(JsonElement element, string name, string fallback = "") =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? fallback
            : fallback;

    public static int Int(JsonElement element, string name, int fallback = 0) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var n)
            ? n : fallback;

    public static double Number(JsonElement element, string name, double fallback = 0) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var n)
            ? n : fallback;

    public static string JsonText(JsonElement element, params string[] names)
    {
        foreach (var name in names)
        {
            if (!element.TryGetProperty(name, out var value)) continue;
            return value.ValueKind == JsonValueKind.String
                ? value.GetString() ?? ""
                : value.GetRawText();
        }
        return "";
    }

    public static object? ParseJson(string raw, object? fallback)
    {
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            return doc.RootElement.Clone();
        }
        catch
        {
            return raw;
        }
    }

    public static string EscapeLike(string raw) =>
        raw.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");

    public static string DecodeManifest(string header)
    {
        if (string.IsNullOrWhiteSpace(header)) return "{}";
        try
        {
            return Encoding.UTF8.GetString(Convert.FromBase64String(header));
        }
        catch
        {
            return "{}";
        }
    }

    public static string? MediaKind(string contentType, string fileName)
    {
        var type = contentType.ToLowerInvariant();
        if (type.StartsWith("image/")) return "image";
        if (type.StartsWith("audio/")) return "audio";
        if (type.StartsWith("video/")) return "video";
        return Path.GetExtension(fileName).ToLowerInvariant() switch
        {
            ".png" or ".jpg" or ".jpeg" or ".gif" or ".webp" or ".bmp" or ".heic" => "image",
            ".mp3" or ".m4a" or ".wav" or ".aac" or ".ogg" or ".flac" => "audio",
            ".mp4" or ".mov" or ".webm" or ".mkv" => "video",
            _ => null,
        };
    }

    public static string SafeExtension(string fileName, string contentType)
    {
        var ext = Path.GetExtension(fileName);
        if (ext.Length is > 1 and <= 10 && ext[1..].All(char.IsAsciiLetterOrDigit)) return ext.ToLowerInvariant();
        return contentType.ToLowerInvariant() switch
        {
            "image/png" => ".png",
            "image/jpeg" => ".jpg",
            "image/gif" => ".gif",
            "image/webp" => ".webp",
            "image/bmp" => ".bmp",
            "image/heic" => ".heic",
            "audio/mpeg" => ".mp3",
            "audio/mp4" or "audio/x-m4a" => ".m4a",
            "audio/wav" or "audio/x-wav" => ".wav",
            "audio/aac" => ".aac",
            "audio/ogg" => ".ogg",
            "audio/flac" => ".flac",
            "video/mp4" => ".mp4",
            "video/quicktime" => ".mov",
            "video/webm" => ".webm",
            "video/x-matroska" => ".mkv",
            _ => "",
        };
    }

    public static async Task<string> HashFileAsync(string path)
    {
        await using var stream = File.OpenRead(path);
        var hash = await SHA256.HashDataAsync(stream);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    public static MediaDto MediaDto(MediaFile file) => new(
        file.Id, file.Name, file.ContentType, file.Kind, file.Bytes, file.Sha256,
        $"/v1/files/{file.Id}", file.CreatedAt);
}

public sealed record MediaDto(string Id, string Name, string ContentType, string Kind, long Bytes,
    string Sha256, string Url, long CreatedAt);
