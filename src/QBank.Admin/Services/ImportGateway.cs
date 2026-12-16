using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace QBank.Admin.Services;

/// <summary>一次导入的结局。两种后端返回同一形状，界面层不需要关心是 HTTP 还是 CLI。</summary>
public sealed record ImportRunResult(bool Ok, string Message, string Kind, string? Error);

/// <summary>
/// 导入后端：本地模式交给 <c>QBank.Cli</c> 子进程，远程模式仍走 <c>/v1</c> HTTP。
/// </summary>
public interface IImportGateway : IDisposable
{
    /// <summary>界面展示用：当前走的是哪条通道。</summary>
    string ModeText { get; }

    /// <summary>连接 / 校验身份；命令行模式下只检查 CLI 存在与否。</summary>
    Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default);

    /// <summary>
    /// 导入一个文件（题库文件 / 图片 / zip 试卷包），完成即返回。
    /// <paramref name="progress"/> 收到的是给人看的进度文案（"解析文件…"）。
    /// </summary>
    Task<ImportRunResult> ImportFileAsync(
        string filePath, string? paperName, IProgress<string>? progress, CancellationToken ct = default);
}

/// <summary>
/// 远程模式：上传解析 → 读候选 → 图片换媒体地址 → 整批提交，全部走 <c>/v1</c> HTTP。
/// 逻辑与旧版 ImportViewModel 一一对应，只是搬到了后端类里（界面层不再管格式与图片改写）。
/// </summary>
public sealed class HttpImportGateway(QBankApiClient api, AdminSettings settings) : IImportGateway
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

    public string ModeText => $"HTTP · {settings.BaseUrl}";

    public async Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default)
    {
        if (api.HasToken) return (true, null);
        var result = await api.LoginAsync(settings.BaseUrl, settings.AdminIdentifier, settings.AdminPassword, ct);
        return (result.Ok, result.Error);
    }

    public async Task<ImportRunResult> ImportFileAsync(
        string filePath, string? paperName, IProgress<string>? progress, CancellationToken ct = default)
    {
        var ext = Path.GetExtension(filePath).ToLowerInvariant();

        if (ImageExtensions.Contains(ext))
        {
            var (urls, failed) = await UploadImagesAsync([filePath], progress, ct);
            return MediaResult(urls, failed);
        }

        if (ext == ".zip") return await ProcessZipAsync(filePath, paperName, progress, ct);

        if (DocumentExtensions.Contains(ext))
        {
            var name = string.IsNullOrWhiteSpace(paperName) ? Path.GetFileNameWithoutExtension(filePath) : paperName!;
            return await ImportDocumentAsync(filePath, name, null, progress, ct);
        }

        throw new InvalidOperationException(
            "不支持的文件类型，请选择 xlsx / docx / csv / tsv / txt、zip 或图片");
    }

    // ---------------------------------------------------------------- 题库文件

    private async Task<ImportRunResult> ImportDocumentAsync(
        string filePath,
        string paperName,
        Dictionary<string, string>? packageImages,
        IProgress<string>? progress,
        CancellationToken ct)
    {
        progress?.Report("解析文件…");
        var upload = await api.UploadImportAsync(settings.BaseUrl, filePath, ct)
                     ?? throw new InvalidOperationException("上传失败，请确认服务端已启动并已登录");
        if (upload.Status == "failed" || upload.Error.Length > 0)
            throw new InvalidOperationException(upload.Error.Length > 0 ? upload.Error : "文件解析失败");

        var detail = await api.GetImportAsync(settings.BaseUrl, upload.ImportId, ct)
                     ?? throw new InvalidOperationException("读取解析结果失败");

        var status = StringOf(detail["status"]);
        if (status == "failed") throw new InvalidOperationException(StringOf(detail["error"]));
        if (detail["candidates"] is not JsonArray candidates || candidates.Count == 0)
            throw new InvalidOperationException("没有解析到可导入的题目，请检查文件内容");

        var chosen = candidates
            .OfType<JsonObject>()
            .OrderByDescending(QuestionCountOf)
            .First();
        if (chosen["questions"] is not JsonArray questions || questions.Count == 0)
            throw new InvalidOperationException("没有解析到可导入的题目，请检查文件内容");

        progress?.Report("处理图片路径…");
        var baseDir = Path.GetDirectoryName(filePath) ?? AppContext.BaseDirectory;
        var imageNote = await RewriteImagesAsync(questions, baseDir, packageImages, progress, ct);

        progress?.Report($"提交 {questions.Count} 题…");
        var payload = BuildCommitPayload(questions, paperName);
        var outcome = await api.CommitImportAsync(settings.BaseUrl, upload.ImportId, payload, ct);
        if (!outcome.Ok) return new ImportRunResult(false, "", "failed", outcome.Error);

        var parts = new List<string> { $"试卷「{paperName}」新建 {outcome.Created} 题" };
        if (outcome.Updated > 0) parts.Add($"更新 {outcome.Updated} 题");
        if (outcome.Skipped > 0) parts.Add($"跳过 {outcome.Skipped} 题");
        if (outcome.Invalid > 0) parts.Add($"失败 {outcome.Invalid} 题");
        if (candidates.Count > 1) parts.Add($"共 {candidates.Count} 个解析候选组，已选用题量最多的一组");
        if (imageNote.Length > 0) parts.Add(imageNote);

        return new ImportRunResult(true, string.Join("；", parts), "paper", null);
    }

    private static int QuestionCountOf(JsonObject candidate)
    {
        if (candidate["questionCount"] is JsonValue value && value.TryGetValue<int>(out var count) && count > 0)
            return count;
        return (candidate["questions"] as JsonArray)?.Count ?? 0;
    }

    private static JsonObject BuildCommitPayload(JsonArray questions, string paperName)
    {
        var rows = new JsonArray();
        var index = 0;
        foreach (var node in questions)
        {
            if (node is not JsonObject question) continue;
            var row = (JsonObject)question.DeepClone();
            row["selected"] = true;
            row["action"] = "new";
            row["position"] = index;
            if (row["tempId"] is null) row["tempId"] = $"t{index + 1}";
            rows.Add(row);
            index += 1;
        }

        return new JsonObject
        {
            ["target"] = new JsonObject { ["paperName"] = paperName },
            ["duplicateStrategy"] = "new",
            ["questions"] = rows,
        };
    }

    // ---------------------------------------------------------------- 压缩包

    private async Task<ImportRunResult> ProcessZipAsync(
        string zipPath, string? paperName, IProgress<string>? progress, CancellationToken ct)
    {
        progress?.Report("解包…");
        var temp = Path.Combine(Path.GetTempPath(), "qbank-admin-import", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try
        {
            await Task.Run(() => ExtractZip(zipPath, temp), ct);

            if (TryFindAndroidBackup(temp, out var manifestPath))
            {
                progress?.Report("上传整库备份…");
                var manifest = await File.ReadAllTextAsync(manifestPath, ct);
                var snapshotId = await api.UploadBackupAsync(settings.BaseUrl, zipPath, manifest, ct);
                if (string.IsNullOrEmpty(snapshotId)) throw new InvalidOperationException("备份包上传失败");
                return new ImportRunResult(true, $"已写入服务端云端备份（快照 {snapshotId}）", "backup", null);
            }

            var workbook = FindWorkbook(temp);
            if (workbook is not null)
            {
                var images = BuildImageMap(temp);
                var name = string.IsNullOrWhiteSpace(paperName) ? PackageName(zipPath, temp) : paperName!;
                return await ImportDocumentAsync(workbook, name, images, progress, ct);
            }

            var imageFiles = Directory.EnumerateFiles(temp, "*", SearchOption.AllDirectories)
                .Where(file => ImageExtensions.Contains(Path.GetExtension(file)))
                .ToList();
            if (imageFiles.Count > 0)
            {
                var (urls, failed) = await UploadImagesAsync(imageFiles, progress, ct);
                return MediaResult(urls, failed);
            }

            throw new InvalidOperationException(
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

    // ---------------------------------------------------------------- 图片

    private static ImportRunResult MediaResult(List<string> urls, int failed)
    {
        if (urls.Count == 0)
            throw new InvalidOperationException("图片上传失败，请确认文件格式与服务端状态");

        var preview = string.Join("  ", urls.Take(5));
        var message = $"已上传 {urls.Count} 张图片" + (failed > 0 ? $"（{failed} 张失败）" : "")
            + "：" + preview + (urls.Count > 5 ? " …" : "");
        return new ImportRunResult(true, message, "media", null);
    }

    private async Task<(List<string> Urls, int Failed)> UploadImagesAsync(
        IReadOnlyList<string> files, IProgress<string>? progress, CancellationToken ct)
    {
        var urls = new List<string>();
        var failed = 0;
        for (var i = 0; i < files.Count; i++)
        {
            progress?.Report(files.Count == 1 ? "上传图片…" : $"上传图片 {i + 1}/{files.Count}");
            var media = await api.UploadMediaAsync(settings.BaseUrl, files[i], ct);
            if (media is null || media.Url.Length == 0) failed += 1;
            else urls.Add(media.Url);
        }
        return (urls, failed);
    }

    /// <summary>
    /// 把题目里所有图片引用换成服务端媒体地址。
    /// 支持：包内相对路径、只写文件名、Windows 绝对路径、file://、百分号转义、反斜杠；
    /// http(s) / data: / 已经是 /v1/files/ 的引用保持不动。
    /// </summary>
    private async Task<string> RewriteImagesAsync(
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
                var next = await RewriteTextAsync(text, baseDir, packageImages, uploaded, missing, ct);
                if (!ReferenceEquals(next, text)) question[field] = next;
            }

            if (question["options"] is JsonArray options)
            {
                foreach (var option in options.OfType<JsonObject>())
                {
                    var text = StringOf(option["text"]);
                    if (text.Length == 0) continue;
                    var next = await RewriteTextAsync(text, baseDir, packageImages, uploaded, missing, ct);
                    if (!ReferenceEquals(next, text)) option["text"] = next;
                }
            }
        }

        var parts = new List<string>();
        if (uploaded.Count > 0) parts.Add($"图片已上传 {uploaded.Count} 张并改写路径");
        if (missing.Count > 0) parts.Add($"{missing.Count} 处图片没找到本地文件，保留原引用");
        return string.Join("；", parts);
    }

    private async Task<string> RewriteTextAsync(
        string text, string baseDir, Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded, HashSet<string> missing, CancellationToken ct)
    {
        var result = await ReplaceMarkdownAsync(text, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(result, BareImagesPath, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(result, WindowsAbsolute, baseDir, packageImages, uploaded, missing, ct);
        result = await ReplaceBareAsync(result, BareImageFile, baseDir, packageImages, uploaded, missing, ct);
        return result;
    }

    private async Task<string> ReplaceMarkdownAsync(
        string text, string baseDir, Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded, HashSet<string> missing, CancellationToken ct)
    {
        if (!MarkdownImage.IsMatch(text)) return text;

        var builder = new StringBuilder(text.Length);
        var last = 0;
        foreach (Match match in MarkdownImage.Matches(text))
        {
            builder.Append(text, last, match.Index - last);
            var alt = match.Groups[1].Value;
            var src = match.Groups[2].Value.Trim();
            var url = await ResolveImageAsync(src, baseDir, packageImages, uploaded, missing, ct);
            builder.Append(url is null ? match.Value : $"![{alt}]({url})");
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private async Task<string> ReplaceBareAsync(
        string text, Regex pattern, string baseDir, Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded, HashSet<string> missing, CancellationToken ct)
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
                : await ResolveImageAsync(trimmed, baseDir, packageImages, uploaded, missing, ct);
            builder.Append(url is null ? token : url + suffix);
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private async Task<string?> ResolveImageAsync(
        string src, string baseDir, Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded, HashSet<string> missing, CancellationToken ct)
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
            if (packageImages.TryGetValue(key, out var packed)) return await UploadOnceAsync(packed, uploaded, ct);
            var baseName = Path.GetFileName(key);
            if (baseName.Length > 0 && packageImages.TryGetValue(baseName, out packed))
                return await UploadOnceAsync(packed, uploaded, ct);
        }

        foreach (var candidate in CandidatePaths(decoded, rel, baseDir))
        {
            if (!File.Exists(candidate)) continue;
            return await UploadOnceAsync(candidate, uploaded, ct);
        }

        missing.Add(raw);
        return null;
    }

    private async Task<string?> UploadOnceAsync(
        string filePath, Dictionary<string, string> uploaded, CancellationToken ct)
    {
        if (uploaded.TryGetValue(filePath, out var cached)) return cached;
        var media = await api.UploadMediaAsync(settings.BaseUrl, filePath, ct);
        if (media is null || media.Url.Length == 0) return null;
        uploaded[filePath] = media.Url;
        return media.Url;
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

    public void Dispose()
    {
        // 资源都由 QBankApiClient 持有，这里不用释放。
    }
}

/// <summary>
/// 本地模式：把文件交给独立的 <c>QBank.Cli</c> 子进程，导完即退出。
///
/// <para>
/// 好处是三件事一起解决：管理端不再引用 EF Core / Sqlite（少几十个程序集，也不在 GUI 进程里
/// 建 DbContext）；一次导入的内存尖峰（整份题库 JSON）全在短命进程里，退出即归还；
/// 导入逻辑只有一份（服务端领域代码），不会出现「管理端直连」和「HTTP 导入」两套行为分叉。
/// </para>
/// </summary>
public sealed class CliImportGateway(AdminSettings settings, ServerHost host, LogBus log) : IImportGateway
{
    private const string ProgressPrefix = "[qbank:progress] ";
    private const string ResultPrefix = "[qbank:result] ";

    public string ModeText => "本地 CLI · 导入完即退出";

    public Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default)
    {
        var exe = host.ResolveCliPath();
        return Task.FromResult(exe is null
            ? (false, "找不到 QBank.Cli（应与 QBank.Server 放在同一目录）")
            : (true, (string?)null));
    }

    public async Task<ImportRunResult> ImportFileAsync(
        string filePath, string? paperName, IProgress<string>? progress, CancellationToken ct = default)
    {
        if (host.DatabaseRestartPending)
            return new ImportRunResult(false, "", "failed", "数据库配置已变更，请先重启服务端再导入");
        var exe = host.ResolveCliPath();
        if (exe is null)
            return new ImportRunResult(false, "", "failed", "找不到 QBank.Cli 可执行文件");

        var psi = new ProcessStartInfo
        {
            FileName = exe,
            WorkingDirectory = Path.GetDirectoryName(exe)!,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        if (exe.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
        {
            psi.ArgumentList.Add(exe);
            psi.FileName = "dotnet";
        }

        psi.ArgumentList.Add("import");
        psi.ArgumentList.Add(filePath);
        if (!string.IsNullOrWhiteSpace(paperName))
        {
            psi.ArgumentList.Add("--paper");
            psi.ArgumentList.Add(paperName!.Trim());
        }
        psi.ArgumentList.Add("--device");
        psi.ArgumentList.Add("admin-desktop");

        // 密码只走环境变量：命令行参数在进程列表里人人可见。
        settings.Database.Apply(psi, host.ResolveDbPath());
        psi.Environment["QBANK_ADMIN_ID"] = settings.AdminIdentifier;
        psi.Environment["QBANK_ADMIN_PASSWORD"] = settings.AdminPassword;

        var stderr = new StringBuilder();
        ImportRunResult? outcome = null;

        using var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        proc.OutputDataReceived += (_, e) =>
        {
            var line = e.Data;
            if (line is null) return;

            if (line.StartsWith(ResultPrefix, StringComparison.Ordinal))
            {
                outcome = ParseResult(line[ResultPrefix.Length..]);
                return;
            }
            if (line.StartsWith(ProgressPrefix, StringComparison.Ordinal))
            {
                progress?.Report(line[ProgressPrefix.Length..]);
                return;
            }
            // CLI 的杂项输出（异常栈等）进日志，不占用进度位置
            log.Info(LogSources.Admin, "[cli] " + line);
        };
        proc.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (stderr) stderr.AppendLine(e.Data);
            log.Warn(LogSources.Admin, "[cli] " + e.Data);
        };

        if (!proc.Start())
            return new ImportRunResult(false, "", "failed", "CLI 进程启动失败");

        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        try
        {
            await proc.WaitForExitAsync(ct);
        }
        catch (OperationCanceledException)
        {
            TryKill(proc);
            throw;
        }

        if (outcome is null)
        {
            var tail = stderr.Length > 0 ? stderr.ToString().Trim() : "CLI 没有返回结果";
            return new ImportRunResult(false, "", "failed", tail);
        }

        return outcome;
    }

    private static ImportRunResult ParseResult(string json)
    {
        try
        {
            var node = JsonNode.Parse(json) as JsonObject;
            if (node is null) return new ImportRunResult(false, "", "failed", "CLI 返回的不是合法 JSON");

            var ok = node["ok"] is JsonValue v && v.TryGetValue<bool>(out var flag) && flag;
            var message = StringOf(node["message"]);
            var kind = StringOf(node["kind"]);
            var error = StringOf(node["error"]);
            return new ImportRunResult(ok, message, kind, error.Length > 0 ? error : null);
        }
        catch (JsonException)
        {
            return new ImportRunResult(false, "", "failed", "CLI 返回的 JSON 解析失败");
        }
    }

    private static string StringOf(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) ? text : "";

    private static void TryKill(Process process)
    {
        try { process.Kill(entireProcessTree: true); }
        catch { /* 已经退出 */ }
    }

    public void Dispose()
    {
        // 每次导入起一个短命进程，没有长期持有的资源。
    }
}

/// <summary>按当前连接模式创建导入后端：本地 CLI / 远程 HTTP。</summary>
public sealed class ImportGatewayFactory(QBankApiClient api, AdminSettings settings, ServerHost host, LogBus log)
{
    public IImportGateway Create() => settings.IsLocal
        ? new CliImportGateway(settings, host, log)
        : new HttpImportGateway(api, settings);
}
