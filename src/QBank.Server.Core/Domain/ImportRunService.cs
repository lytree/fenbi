using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Http;
using QBank.Server.Storage;

namespace QBank.Server.Domain;

/// <summary>
/// 一次静默导入的结果。CLI 把它序列化成一行 JSON 交给管理端，管理端只负责展示。
/// </summary>
public sealed record ImportRunResult(
    bool Ok,
    string Kind,
    string Message,
    string PaperName,
    string SnapshotId,
    int Created,
    int Updated,
    int Skipped,
    int Invalid,
    int Candidates,
    int ImagesUploaded,
    int ImagesMissing,
    int MediaUploaded,
    int MediaFailed,
    string Error)
{
    public static ImportRunResult Fail(string error) =>
        new(false, "failed", "", "", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, error);
}

/// <summary>
/// 无宿主（headless）导入：管理端把文件交给服务端进程，进程自己解析 / 改写图片 / 入库，
/// 打完结果就退出。这样管理端不需要引用 EF Core 与 Sqlite，也不必在 Avalonia 进程里
/// 把整份题库 JSON 复制三四遍。
///
/// <para>
/// 逻辑与 HTTP 导入端点等价：上传解析 → 选题量最多的候选 → 图片引用换成 /v1/files/&lt;id&gt;
/// → ImportCommitService 整批事务入库。差别只有两处：不经过 HTTP，以及内存里只有一份
/// 题库 JSON（进程结束就还回去了）。
/// </para>
/// </summary>
public static class ImportRunService
{
    private static readonly HashSet<string> ImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".svg",
    };

    private static readonly HashSet<string> DocumentExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".xlsx", ".docx", ".csv", ".tsv", ".txt",
    };

    /// <summary>Markdown 图片：![alt](src)。</summary>
    private static readonly Regex MarkdownImage = new(
        @"!\[([^\]]*)\]\(\s*([^)\n]+?)\s*\)", RegexOptions.Compiled);

    /// <summary>裸的 images/xxx.png 引用（题干、材料里直接写的相对路径）。</summary>
    private static readonly Regex BareImagesPath = new(
        @"(?<![\w./\\-])(?:\./)?images[\\/][^\s)\""'<>]+", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>Windows 绝对路径：C:\dir\x.png。</summary>
    private static readonly Regex WindowsAbsolute = new(
        @"[A-Za-z]:[\\/][^\s)\""'<>]+", RegexOptions.Compiled);

    /// <summary>只写文件名的图片引用：chart-01.png。</summary>
    private static readonly Regex BareImageFile = new(
        @"(?<![\w./\\-])[^\s)\""'<>]+\.(?:png|jpe?g|gif|webp|bmp|heic|svg)",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>裸引用后面常跟着中文标点；解析文件名时先剥掉，替换时再拼回去。</summary>
    private static readonly char[] TokenPunctuation =
        ['。', '，', '；', '：', '、', '.', ',', ';', ':', '!', '?', '！', '？', ')', '）', ']', '】', '」', '』'];

    // ================================================================ 入口

    /// <summary>识别文件类型并走对应通道：图片 / 压缩包 / 题库文件。</summary>
    public static async Task<ImportRunResult> RunAsync(
        QBankDbContext db,
        Account account,
        MediaStore media,
        string filePath,
        string? paperName,
        string deviceId,
        IProgress<string>? progress = null,
        CancellationToken ct = default)
    {
        if (!File.Exists(filePath)) return ImportRunResult.Fail("找不到要导入的文件");

        var ext = Path.GetExtension(filePath).ToLowerInvariant();

        if (ImageExtensions.Contains(ext))
        {
            var (urls, failed) = await UploadImagesAsync(db, account, media, [filePath], progress, ct);
            return MediaResult(urls, failed);
        }

        if (ext == ".zip") return await RunZipAsync(db, account, media, filePath, paperName, deviceId, progress, ct);

        if (DocumentExtensions.Contains(ext))
        {
            var name = string.IsNullOrWhiteSpace(paperName) ? Path.GetFileNameWithoutExtension(filePath) : paperName!;
            return await RunPaperAsync(db, account, media, filePath, name, Path.GetDirectoryName(filePath), null,
                deviceId, progress, ct);
        }

        return ImportRunResult.Fail("不支持的文件类型，请选择 xlsx / docx / csv / tsv / txt、zip 或图片");
    }

    // ================================================================ 压缩包

    private static async Task<ImportRunResult> RunZipAsync(
        QBankDbContext db,
        Account account,
        MediaStore media,
        string zipPath,
        string? paperName,
        string deviceId,
        IProgress<string>? progress,
        CancellationToken ct)
    {
        progress?.Report("解包…");
        var temp = Path.Combine(Path.GetTempPath(), "qbank-cli-import", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try
        {
            ExtractZip(zipPath, temp);

            if (TryFindAndroidBackup(temp, out var manifestPath))
            {
                progress?.Report("写入整库备份…");
                var manifest = await File.ReadAllTextAsync(manifestPath, ct);
                var bytes = await File.ReadAllBytesAsync(zipPath, ct);
                var id = Guid.NewGuid().ToString();
                db.SnapshotFiles.Add(new SnapshotFile
                {
                    Id = id,
                    AccountId = account.Id,
                    DeviceId = deviceId,
                    ManifestJson = string.IsNullOrWhiteSpace(manifest) ? "{}" : manifest,
                    Bytes = bytes.Length,
                    Sha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(),
                    Data = bytes,
                    CreatedAt = Api.Now(),
                });
                await db.SaveChangesAsync(ct);
                return new ImportRunResult(true, "backup", $"已写入服务端云端备份（快照 {id}）", "", id,
                    0, 0, 0, 0, 0, 0, 0, 0, 0, "");
            }

            var workbook = FindWorkbook(temp);
            if (workbook is not null)
            {
                var images = BuildImageMap(temp);
                var name = string.IsNullOrWhiteSpace(paperName) ? PackageName(zipPath, temp) : paperName!;
                return await RunPaperAsync(db, account, media, workbook, name, temp, images,
                    deviceId, progress, ct);
            }

            var imageFiles = Directory.EnumerateFiles(temp, "*", SearchOption.AllDirectories)
                .Where(file => ImageExtensions.Contains(Path.GetExtension(file)))
                .ToList();
            if (imageFiles.Count > 0)
            {
                var (urls, failed) = await UploadImagesAsync(db, account, media, imageFiles, progress, ct);
                return MediaResult(urls, failed);
            }

            return ImportRunResult.Fail(
                "压缩包里没有找到 Excel 试卷、images 配图或可识别的整库备份（manifest.json + qbank.db）");
        }
        finally
        {
            try { Directory.Delete(temp, true); }
            catch { /* 临时目录清不掉不影响导入结果 */ }
        }
    }

    private static void ExtractZip(string zipPath, string destDir)
    {
        var root = Path.GetFullPath(destDir);
        using var archive = ZipFile.OpenRead(zipPath);
        if (archive.GetEntry("manifest.json") != null &&
            (archive.GetEntry("qbank.sqlite") != null || archive.GetEntry("qbank.dump") != null))
            throw new InvalidDataException("这是系统备份包，请使用 QBank.Cli restore 并指定 --destination 新目录");
        foreach (var entry in archive.Entries)
        {
            if (string.IsNullOrEmpty(entry.Name)) continue;

            var name = entry.FullName.Replace('\\', '/');
            if (name.StartsWith("__MACOSX/", StringComparison.OrdinalIgnoreCase)) continue;
            if (name.StartsWith('/')) continue;
            if (name.Split('/').Any(segment => segment == "..")) continue;

            var full = Path.GetFullPath(Path.Combine(root, name));
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) continue;

            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            entry.ExtractToFile(full, true);
        }
    }

    private static bool TryFindAndroidBackup(string root, out string manifestPath)
    {
        manifestPath = "";
        foreach (var manifest in Directory.EnumerateFiles(root, "manifest.json", SearchOption.AllDirectories))
        {
            var dir = Path.GetDirectoryName(manifest);
            if (dir is null) continue;
            if (!File.Exists(Path.Combine(dir, "qbank.db"))) continue;
            manifestPath = manifest;
            return true;
        }
        return false;
    }

    private static string? FindWorkbook(string root)
    {
        var files = Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories)
            .Where(file => file.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase))
            .Select(file => (Path: file, Rel: Path.GetRelativePath(root, file)))
            .Where(x => x.Rel.Count(c => c is '/' or '\\') <= 1)
            .ToList();
        if (files.Count == 0) return null;

        var preferred = files.FirstOrDefault(x =>
            Path.GetFileName(x.Path).Equals("试卷.xlsx", StringComparison.OrdinalIgnoreCase)
            || Path.GetFileName(x.Path).Equals("qbank.xlsx", StringComparison.OrdinalIgnoreCase));
        return preferred.Path ?? files[0].Path;
    }

    private static string PackageName(string zipPath, string root)
    {
        var entries = Directory.GetFileSystemEntries(root);
        if (entries.Length == 1 && Directory.Exists(entries[0])) return Path.GetFileName(entries[0]);
        return Path.GetFileNameWithoutExtension(zipPath);
    }

    /// <summary>包内图片索引：相对路径与文件名都映射到解出来的本地文件。</summary>
    private static Dictionary<string, string> BuildImageMap(string root)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
        {
            if (!ImageExtensions.Contains(Path.GetExtension(file))) continue;
            var rel = Path.GetRelativePath(root, file).Replace('\\', '/').ToLowerInvariant();
            map.TryAdd(rel, file);
            map.TryAdd(Path.GetFileName(rel), file);
        }
        return map;
    }

    // ================================================================ 题库文件

    private static async Task<ImportRunResult> RunPaperAsync(
        QBankDbContext db,
        Account account,
        MediaStore media,
        string filePath,
        string paperName,
        string? baseDir,
        Dictionary<string, string>? packageImages,
        string deviceId,
        IProgress<string>? progress,
        CancellationToken ct)
    {
        progress?.Report("解析文件…");
        var bytes = await File.ReadAllBytesAsync(filePath, ct);
        var now = Api.Now();
        var row = new ImportRow
        {
            ImportId = Guid.NewGuid().ToString(),
            AccountId = account.Id,
            DeviceId = deviceId,
            FileName = Path.GetFileName(filePath),
            Status = "parsing",
            CreatedAt = now,
            UpdatedAt = now,
        };

        ImportParser.ParseResult parsed;
        try
        {
            parsed = ImportParser.Parse(row.FileName, bytes);
            row.Status = "ready";
            // 落库的是「原始候选」：图片路径还是文件里的写法，方便 Web 端预览与二次确认。
            row.CandidatesJson = JsonSerializer.Serialize(parsed.Candidates, Api.PushJson);
            row.IssuesJson = JsonSerializer.Serialize(parsed.Issues, Api.PushJson);
        }
        catch (InvalidOperationException ex)
        {
            // 解析器主动给出的用户可读提示（文件类型、表头、空内容）。
            row.Status = "failed";
            row.Error = ex.Message;
            db.Imports.Add(row);
            Audit.Write(db, account.Id, deviceId, "imports.parse", "import", row.ImportId, row.Status, now);
            await db.SaveChangesAsync(ct);
            return ImportRunResult.Fail(ex.Message);
        }
        catch
        {
            row.Status = "failed";
            row.Error = "文件解析失败，请检查格式后重试";
            db.Imports.Add(row);
            Audit.Write(db, account.Id, deviceId, "imports.parse", "import", row.ImportId, row.Status, now);
            await db.SaveChangesAsync(ct);
            return ImportRunResult.Fail(row.Error);
        }

        db.Imports.Add(row);
        Audit.Write(db, account.Id, deviceId, "imports.parse", "import", row.ImportId, row.Status, now);
        await db.SaveChangesAsync(ct);

        if (parsed.Candidates.Count == 0)
            return ImportRunResult.Fail("没有解析到可导入的题目，请检查文件内容");

        // 候选节点全程复用一份：不再 JSON → 存库 → 取回 → 深拷贝 → 再序列化，
        // 一次导入只有一份题库 JSON 常驻。
        var candidatesNode = JsonSerializer.SerializeToNode(parsed.Candidates, Api.PushJson) as JsonArray ?? [];
        var chosen = candidatesNode.OfType<JsonObject>()
            .OrderByDescending(QuestionCountOf)
            .FirstOrDefault();
        if (chosen?["questions"] is not JsonArray questions || questions.Count == 0)
            return ImportRunResult.Fail("没有解析到可导入的题目，请检查文件内容");

        // 把这份 questions 数组从候选节点上摘下来，直接当成提交负载用 —— JsonNode 一个节点
        // 只能有一个父节点，摘掉父级就不用 DeepClone 出第二份题库。
        // （候选 JSON 在上面已经序列化进 import 行了，这里摘不影响存库内容。）
        chosen.Remove("questions");

        progress?.Report("处理图片路径…");
        var (imageNote, imagesUploaded, imagesMissing) = await RewriteImagesAsync(db, account, media, questions,
            baseDir ?? Path.GetDirectoryName(filePath) ?? AppContext.BaseDirectory, packageImages, progress, ct);
        if (db.ChangeTracker.HasChanges()) await db.SaveChangesAsync(ct);

        progress?.Report($"提交 {questions.Count} 题…");
        var payload = BuildCommitPayload(questions, paperName);
        var root = JsonSerializer.SerializeToElement(payload, Api.PushJson);
        var (results, error) = await ImportCommitService.CommitAsync(
            db, account, row, root, deviceId, Api.Now(), ct);
        if (error is not null)
        {
            return ImportRunResult.Fail(error switch
            {
                "IMPORT_REVISION_CONFLICT" => "导入任务已更新，请重新上传后再试",
                "DUPLICATE_CHOICE_REQUIRED" => "存在重复题，需要先选择处理方式",
                _ => error,
            });
        }

        var list = results ?? [];
        var created = list.Count(r => r.Action == "created");
        var updated = list.Count(r => r.Action == "updated");
        var skipped = list.Count(r => r.Action == "skipped");
        var invalid = list.Count(r => r.Action == "invalid");

        var parts = new List<string> { $"试卷「{paperName}」新建 {created} 题" };
        if (updated > 0) parts.Add($"更新 {updated} 题");
        if (skipped > 0) parts.Add($"跳过 {skipped} 题");
        if (invalid > 0) parts.Add($"失败 {invalid} 题");
        if (parsed.Candidates.Count > 1) parts.Add($"共 {parsed.Candidates.Count} 个解析候选组，已选用题量最多的一组");
        if (imageNote.Length > 0) parts.Add(imageNote);

        return new ImportRunResult(true, "paper", string.Join("；", parts), paperName, "",
            created, updated, skipped, invalid, parsed.Candidates.Count,
            imagesUploaded, imagesMissing, 0, 0, "");
    }

    private static int QuestionCountOf(JsonObject candidate)
    {
        if (candidate["questionCount"] is JsonValue value && value.TryGetValue<int>(out var count) && count > 0)
            return count;
        return (candidate["questions"] as JsonArray)?.Count ?? 0;
    }

    private static JsonObject BuildCommitPayload(JsonArray questions, string paperName)
    {
        var index = 0;
        foreach (var node in questions)
        {
            if (node is not JsonObject question) continue;
            // 就地打标：这份 questions 已经脱离候选节点、专属于本次提交，
            // 不需要 DeepClone 出第二份题库（JsonNode 一个节点只能有一个父节点）。
            question["selected"] = true;
            question["action"] = "new";
            question["position"] = index;
            if (question["tempId"] is null) question["tempId"] = $"t{index + 1}";
            index += 1;
        }

        return new JsonObject
        {
            ["target"] = new JsonObject { ["paperName"] = paperName },
            ["duplicateStrategy"] = "new",
            ["questions"] = questions,
        };
    }

    // ================================================================ 媒体

    private static ImportRunResult MediaResult(List<string> urls, int failed)
    {
        if (urls.Count == 0)
            return ImportRunResult.Fail(failed > 0
                ? "图片上传失败，请确认文件格式与服务端状态"
                : "没有可上传的图片");

        var preview = string.Join("  ", urls.Take(5));
        var message = $"已上传 {urls.Count} 张图片" + (failed > 0 ? $"（{failed} 张失败）" : "")
            + "：" + preview + (urls.Count > 5 ? " …" : "");
        return new ImportRunResult(true, "media", message, "", "",
            0, 0, 0, 0, 0, urls.Count, 0, urls.Count, failed, "");
    }

    private static async Task<(List<string> Urls, int Failed)> UploadImagesAsync(
        QBankDbContext db,
        Account account,
        MediaStore media,
        IReadOnlyList<string> files,
        IProgress<string>? progress,
        CancellationToken ct)
    {
        var urls = new List<string>();
        var failed = 0;
        for (var i = 0; i < files.Count; i++)
        {
            progress?.Report(files.Count == 1 ? "上传图片…" : $"上传图片 {i + 1}/{files.Count}");
            try
            {
                var file = await PutMediaAsync(db, account, media, files[i], ct);
                urls.Add($"/v1/files/{file.Id}");
            }
            catch
            {
                failed += 1;
            }
        }

        if (db.ChangeTracker.HasChanges()) await db.SaveChangesAsync(ct);
        return (urls, failed);
    }

    /// <summary>把题目里所有图片引用换成服务端媒体地址（与旧管理端直连实现一一对应）。</summary>
    private static async Task<(string Note, int Uploaded, int Missing)> RewriteImagesAsync(
        QBankDbContext db,
        Account account,
        MediaStore media,
        JsonArray questions,
        string baseDir,
        Dictionary<string, string>? packageImages,
        IProgress<string>? progress,
        CancellationToken ct)
    {
        var uploaded = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var missing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var total = questions.Count;
        var index = 0;
        foreach (var node in questions)
        {
            index += 1;
            if (node is not JsonObject question) continue;
            if (total > 20 && index % 20 == 0) progress?.Report($"改写图片引用 {index}/{total}");

            foreach (var field in new[] { "stem", "material", "analysis" })
            {
                var text = StringOf(question[field]);
                if (text.Length == 0) continue;
                var next = await RewriteTextAsync(db, account, media, text, baseDir, packageImages, uploaded, missing, ct);
                if (!ReferenceEquals(next, text)) question[field] = next;
            }

            if (question["options"] is JsonArray options)
            {
                foreach (var option in options.OfType<JsonObject>())
                {
                    var text = StringOf(option["text"]);
                    if (text.Length == 0) continue;
                    var next = await RewriteTextAsync(db, account, media, text, baseDir, packageImages, uploaded, missing, ct);
                    if (!ReferenceEquals(next, text)) option["text"] = next;
                }
            }
        }

        var parts = new List<string>();
        if (uploaded.Count > 0) parts.Add($"图片已上传 {uploaded.Count} 张并改写路径");
        if (missing.Count > 0) parts.Add($"{missing.Count} 处图片没找到本地文件，保留原引用");
        return (string.Join("；", parts), uploaded.Count, missing.Count);
    }

    private static async Task<string> RewriteTextAsync(
        QBankDbContext db, Account account, MediaStore media, string text, string baseDir,
        Dictionary<string, string>? packageImages, Dictionary<string, string> uploaded,
        HashSet<string> missing, CancellationToken ct)
    {
        var result = await ReplaceMarkdownAsync(db, account, media, text, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(db, account, media, result, BareImagesPath, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(db, account, media, result, WindowsAbsolute, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(db, account, media, result, BareImageFile, baseDir, packageImages, uploaded, missing, ct);
        return result;
    }

    private static async Task<string> ReplaceMarkdownAsync(
        QBankDbContext db, Account account, MediaStore media, string text, string baseDir,
        Dictionary<string, string>? packageImages, Dictionary<string, string> uploaded,
        HashSet<string> missing, CancellationToken ct)
    {
        if (!MarkdownImage.IsMatch(text)) return text;

        var builder = new StringBuilder(text.Length);
        var last = 0;
        foreach (Match match in MarkdownImage.Matches(text))
        {
            builder.Append(text, last, match.Index - last);
            var alt = match.Groups[1].Value;
            var src = match.Groups[2].Value.Trim();
            var url = await ResolveImageAsync(db, account, media, src, baseDir, packageImages, uploaded, missing, ct);
            builder.Append(url is null ? match.Value : $"![{alt}]({url})");
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private static async Task<string> ReplaceBareAsync(
        QBankDbContext db, Account account, MediaStore media, string text, Regex pattern, string baseDir,
        Dictionary<string, string>? packageImages, Dictionary<string, string> uploaded,
        HashSet<string> missing, CancellationToken ct)
    {
        if (!pattern.IsMatch(text)) return text;

        var builder = new StringBuilder(text.Length);
        var last = 0;
        foreach (Match match in pattern.Matches(text))
        {
            builder.Append(text, last, match.Index - last);
            var token = match.Value;
            var trimmed = token.TrimEnd(TokenPunctuation);
            var suffix = token[trimmed.Length..];
            var url = trimmed.Length == 0
                ? null
                : await ResolveImageAsync(db, account, media, trimmed, baseDir, packageImages, uploaded, missing, ct);
            builder.Append(url is null ? token : url + suffix);
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private static async Task<string?> ResolveImageAsync(
        QBankDbContext db, Account account, MediaStore media, string src, string baseDir,
        Dictionary<string, string>? packageImages, Dictionary<string, string> uploaded,
        HashSet<string> missing, CancellationToken ct)
    {
        var raw = src.Trim().Trim('<', '>').Trim('"', '\'');
        if (raw.Length == 0) return null;
        if (IsExternalReference(raw)) return null;

        var local = raw;
        if (raw.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
        {
            try { local = new Uri(raw).LocalPath; }
            catch { return null; }
        }

        string decoded;
        try { decoded = Uri.UnescapeDataString(local); }
        catch { decoded = local; }

        var rel = decoded.Replace('\\', '/').TrimStart('.').TrimStart('/');
        if (rel.Split('/').Any(segment => segment == "..")) rel = Path.GetFileName(rel);

        if (packageImages is { Count: > 0 })
        {
            var key = rel.ToLowerInvariant();
            if (packageImages.TryGetValue(key, out var packed))
                return await UploadOnceAsync(db, account, media, packed, uploaded, ct);
            var baseName = Path.GetFileName(key);
            if (baseName.Length > 0 && packageImages.TryGetValue(baseName, out packed))
                return await UploadOnceAsync(db, account, media, packed, uploaded, ct);
        }

        foreach (var candidate in CandidatePaths(decoded, rel, baseDir))
        {
            if (!File.Exists(candidate)) continue;
            return await UploadOnceAsync(db, account, media, candidate, uploaded, ct);
        }

        missing.Add(raw);
        return null;
    }

    private static async Task<string?> UploadOnceAsync(
        QBankDbContext db, Account account, MediaStore media, string filePath,
        Dictionary<string, string> uploaded, CancellationToken ct)
    {
        if (uploaded.TryGetValue(filePath, out var cached)) return cached;

        MediaFile file;
        try
        {
            file = await PutMediaAsync(db, account, media, filePath, ct);
        }
        catch
        {
            return null;
        }

        var url = $"/v1/files/{file.Id}";
        uploaded[filePath] = url;
        return url;
    }

    /// <summary>落盘 + 入库一条媒体记录（与 /v1/files 端点同一套命名与校验）。</summary>
    private static async Task<MediaFile> PutMediaAsync(
        QBankDbContext db, Account account, MediaStore store, string filePath, CancellationToken ct)
    {
        var fileName = Path.GetFileName(filePath);
        var contentType = MediaGuesser.ContentType(filePath);
        var kind = Api.MediaKind(contentType, fileName)
            ?? throw new InvalidOperationException("只接受图片 / 音频 / 视频文件");

        var id = Guid.NewGuid().ToString();
        var relative = Path.Combine(id[..2], id + Api.SafeExtension(fileName, contentType));
        var full = store.Resolve(relative);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);

        long bytes;
        try
        {
            await using (var input = File.OpenRead(filePath))
            await using (var output = File.Create(full))
            {
                await input.CopyToAsync(output, ct);
                bytes = output.Length;
            }
            var sha = await Api.HashFileAsync(full);
            var media = new MediaFile
            {
                Id = id,
                AccountId = account.Id,
                Name = fileName.Length == 0 ? id : fileName,
                ContentType = contentType,
                Kind = kind,
                Bytes = bytes,
                Sha256 = sha,
                StoragePath = relative,
                CreatedAt = Api.Now(),
            };
            db.MediaFiles.Add(media);
            return media;
        }
        catch
        {
            try { File.Delete(full); } catch { /* 清理失败不影响异常上抛 */ }
            throw;
        }
    }

    private static bool IsExternalReference(string raw) =>
        raw.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
        || raw.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
        || raw.StartsWith("data:", StringComparison.OrdinalIgnoreCase)
        || raw.StartsWith("blob:", StringComparison.OrdinalIgnoreCase)
        || raw.StartsWith("/v1/files/", StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<string> CandidatePaths(string decoded, string rel, string baseDir)
    {
        var list = new List<string>();
        try
        {
            if (Path.IsPathRooted(decoded)) list.Add(decoded);
        }
        catch { /* 非法路径直接走相对解析 */ }

        if (rel.Length > 0) list.Add(Path.Combine(baseDir, rel));
        var name = Path.GetFileName(rel);
        if (name.Length > 0)
        {
            list.Add(Path.Combine(baseDir, name));
            list.Add(Path.Combine(baseDir, "images", name));
        }
        if (!rel.StartsWith("images/", StringComparison.OrdinalIgnoreCase))
        {
            list.Add(Path.Combine(baseDir, "images", rel));
        }

        return list.Distinct(StringComparer.OrdinalIgnoreCase);
    }

    private static string StringOf(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) ? text : "";
}
