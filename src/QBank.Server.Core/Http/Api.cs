using System.Buffers;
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

    /// <summary>
    /// 读取 JSON 请求体。直接按 UTF-8 字节解析并池化缓冲，避免先转成
    /// UTF-16 字符串再解析造成 2~4 倍瞬时占用；超过上限直接返回 null。
    /// </summary>
    public static async Task<JsonElement?> ReadJson(HttpRequest request, long maxBytes)
    {
        if (request.ContentLength is { } declared && declared > maxBytes) return null;
        if (maxBytes <= 0) return null;
        var limit = (int)Math.Min(maxBytes, Array.MaxLength);
        var buffer = ArrayPool<byte>.Shared.Rent(Math.Min(limit, 16 * 1024));
        var total = 0;
        try
        {
            while (true)
            {
                if (total == buffer.Length)
                {
                    if (buffer.Length >= limit)
                    {
                        // 缓冲刚好等于上限：再探 1 字节判断是否还有数据，避免误拒“恰好等于上限”的请求。
                        var probe = new byte[1];
                        if (await request.Body.ReadAsync(probe) == 0) break;
                        return null;
                    }
                    var grown = ArrayPool<byte>.Shared.Rent(Math.Min(limit, buffer.Length * 2));
                    Buffer.BlockCopy(buffer, 0, grown, 0, total);
                    ArrayPool<byte>.Shared.Return(buffer);
                    buffer = grown;
                }
                var read = await request.Body.ReadAsync(buffer.AsMemory(total), CancellationToken.None);
                if (read == 0) break;
                total += read;
                if (total > limit) return null;
            }
            if (total == 0) return null;
            // StreamReader 会自动跳过 UTF-8 BOM，按字节解析时需要手动处理。
            var start = total >= 3 && buffer[0] == 0xEF && buffer[1] == 0xBB && buffer[2] == 0xBF ? 3 : 0;
            if (total == start) return null;
            using var doc = JsonDocument.Parse(buffer.AsMemory(start, total - start));
            return doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            return null;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    /// <summary>
    /// 读取有大小上限的二进制请求体。Content-Length 已知时只分配一次精确数组；
    /// 分块上传时按上限累积，避免无界 MemoryStream 撑爆进程。
    /// </summary>
    public static async Task<byte[]?> ReadBodyBytes(HttpRequest request, long maxBytes)
    {
        if (maxBytes <= 0) return null;
        if (request.ContentLength is { } declared)
        {
            if (declared > maxBytes || declared > Array.MaxLength) return null;
            if (declared == 0) return null;
            var exact = GC.AllocateUninitializedArray<byte>((int)declared);
            var offset = 0;
            while (offset < exact.Length)
            {
                var read = await request.Body.ReadAsync(exact.AsMemory(offset), CancellationToken.None);
                if (read == 0) break;
                offset += read;
            }
            return offset == exact.Length ? exact : null;
        }

        using var memory = new MemoryStream();
        var chunk = ArrayPool<byte>.Shared.Rent(80 * 1024);
        try
        {
            while (true)
            {
                var read = await request.Body.ReadAsync(chunk.AsMemory(), CancellationToken.None);
                if (read == 0) break;
                if (memory.Length + read > maxBytes) return null;
                memory.Write(chunk, 0, read);
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(chunk);
        }
        return memory.Length == 0 ? null : memory.ToArray();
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
