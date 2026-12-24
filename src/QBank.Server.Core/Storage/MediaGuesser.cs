namespace QBank.Server.Storage;

/// <summary>
/// 按扩展名猜 Content-Type。HTTP 上传时浏览器会带真实类型，静默导入（CLI）没有 HTTP 头，
/// 只能从文件名推断 —— 猜错的后果只是媒体记录的 content_type 不准确，
/// 图片 / 音频 / 视频的分类由 <see cref="Http.Api.MediaKind"/> 兜底。
/// </summary>
public static class MediaGuesser
{
    public static string ContentType(string filePath) => Path.GetExtension(filePath).ToLowerInvariant() switch
    {
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".heic" => "image/heic",
        ".svg" => "image/svg+xml",
        ".mp3" => "audio/mpeg",
        ".m4a" => "audio/mp4",
        ".wav" => "audio/wav",
        ".aac" => "audio/aac",
        ".ogg" => "audio/ogg",
        ".flac" => "audio/flac",
        ".mp4" => "video/mp4",
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        ".mkv" => "video/x-matroska",
        _ => "application/octet-stream",
    };
}
