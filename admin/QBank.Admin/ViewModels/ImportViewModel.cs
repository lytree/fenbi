using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>导入队列里的一条文件。</summary>
public sealed partial class ImportItem : ObservableObject
{
    public ImportItem(string filePath)
    {
        FilePath = filePath;
        Name = Path.GetFileName(filePath);
        KindText = ImportViewModel.KindOf(filePath);
    }

    public string FilePath { get; }

    public string Name { get; }

    public string KindText { get; }

    [ObservableProperty]
    private string _status = "等待处理";

    [ObservableProperty]
    private string _message = "";

    [ObservableProperty]
    private bool _isError;

    [ObservableProperty]
    private bool _isDone;
}

/// <summary>
/// 导入页：把题库文件 / 图片 / zip 试卷包交给服务端。
///
/// <para>
/// 真正写库的是服务端 <c>/v1/imports</c>；这里只负责挑文件、上传、选候选组和提交。
/// 图片路径在提交前统一改写：包内 <c>images/x.png</c>、本地绝对路径、百分号转义和反斜杠
/// 都先上传成服务端媒体，再把引用换成 <c>/v1/files/&lt;id&gt;</c>，避免换台机器后图全丢。
/// </para>
/// </summary>
public sealed partial class ImportViewModel : ObservableObject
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

    private readonly ImportGatewayFactory _gateways;
    private readonly LogBus _log;
    private readonly NotificationCenter _toast;

    public ImportViewModel(
        QBankApiClient api, AdminSettings settings, ServerHost host, LogBus log, NotificationCenter toast)
    {
        _gateways = new ImportGatewayFactory(api, settings, host);
        _log = log;
        _toast = toast;
        ModeText = settings.IsLocal ? "本地直连 · 服务端方法" : $"HTTP · {settings.BaseUrl}";
        Items.CollectionChanged += OnItemsChanged;
    }

    public ObservableCollection<ImportItem> Items { get; } = [];

    public bool HasItems => Items.Count > 0;

    public bool IsEmpty => Items.Count == 0;

    /// <summary>当前导入走的通道：本地直连服务端方法 / 远程 HTTP。</summary>
    [ObservableProperty]
    private string _modeText = "";

    /// <summary>可选：本次导入使用的新试卷名；留空用文件名（压缩包用包名）。</summary>
    [ObservableProperty]
    private string _paperName = "";

    [ObservableProperty]
    private bool _busy;

    public string BusyText => Busy ? "正在处理，请稍候…" : "";

    partial void OnBusyChanged(bool value) => OnPropertyChanged(nameof(BusyText));

    private void OnItemsChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        OnPropertyChanged(nameof(HasItems));
        OnPropertyChanged(nameof(IsEmpty));
    }

    // ---------------------------------------------------------------- 命令

    [RelayCommand]
    private async Task PickFilesAsync()
    {
        if (Busy) return;
        var paths = await Ui.PickFilesAsync();
        if (paths.Count == 0) return;

        var added = new List<ImportItem>();
        foreach (var path in paths)
        {
            var item = new ImportItem(path);
            Items.Add(item);
            added.Add(item);
        }
        await ProcessItemsAsync(added);
    }

    [RelayCommand]
    private void Clear()
    {
        if (Busy) return;
        Items.Clear();
    }

    /// <summary>测试 / 外部入口：直接导入一批本地路径。</summary>
    public async Task AddFilesAsync(IEnumerable<string> paths)
    {
        if (Busy) return;
        var added = new List<ImportItem>();
        foreach (var path in paths.Where(File.Exists))
        {
            var item = new ImportItem(path);
            Items.Add(item);
            added.Add(item);
        }
        if (added.Count == 0) return;
        await ProcessItemsAsync(added);
    }

    /// <summary>整批共用一个导入后端：本地直连只建一次数据库连接的初始化。</summary>
    private async Task ProcessItemsAsync(IReadOnlyList<ImportItem> items)
    {
        Busy = true;
        try
        {
            using var gateway = _gateways.Create();
            ModeText = gateway.ModeText;

            (bool Ok, string? Error) session;
            try
            {
                session = await gateway.ConnectAsync();
            }
            catch (Exception ex)
            {
                session = (false, ex.Message);
            }

            if (!session.Ok)
            {
                foreach (var item in items)
                {
                    item.IsError = true;
                    item.Status = "失败";
                    item.Message = "需要管理员身份：" + (session.Error ?? "未知原因")
                        + "。可在「设置」里填写管理员账号与口令。";
                }
                return;
            }

            foreach (var item in items) await ProcessItemAsync(gateway, item);
        }
        finally
        {
            Busy = false;
        }
    }

    // ---------------------------------------------------------------- 处理入口

    private async Task ProcessItemAsync(IImportGateway gateway, ImportItem item)
    {
        item.IsError = false;
        item.IsDone = false;
        item.Message = "";
        item.Status = gateway is DirectImportGateway ? "直连本地服务端…" : "登录服务端…";

        try
        {
            var ext = Path.GetExtension(item.FilePath).ToLowerInvariant();
            if (ImageExtensions.Contains(ext))
            {
                await UploadImagesAsync(gateway, item, [item.FilePath]);
            }
            else if (ext == ".zip")
            {
                await ProcessZipAsync(gateway, item);
            }
            else if (DocumentExtensions.Contains(ext))
            {
                await ImportDocumentAsync(gateway, item, item.FilePath, null, null);
            }
            else
            {
                throw new InvalidOperationException(
                    "不支持的文件类型，请选择 xlsx / docx / csv / tsv / txt、zip 或图片");
            }

            item.IsDone = true;
            item.Status = "完成";
            _toast.Success("导入完成", item.Name + (item.Message.Length > 0 ? "：" + item.Message : ""));
        }
        catch (Exception ex)
        {
            item.IsError = true;
            item.Status = "失败";
            item.Message = ex.Message;
            _log.Warn(LogSources.Admin, $"导入失败 {item.Name}: {ex.Message}");
        }
    }

    // ---------------------------------------------------------------- 文档导入

    private async Task ImportDocumentAsync(
        IImportGateway gateway,
        ImportItem item,
        string filePath,
        Dictionary<string, string>? packageImages,
        string? paperNameOverride)
    {
        item.Status = "解析文件…";
        var upload = await gateway.UploadImportAsync(filePath);
        if (upload is null) throw new InvalidOperationException("上传失败，请确认服务端已启动并已登录");
        if (upload.Status == "failed" || upload.Error.Length > 0)
            throw new InvalidOperationException(upload.Error.Length > 0 ? upload.Error : "文件解析失败");

        var detail = await gateway.GetImportAsync(upload.ImportId);
        if (detail is null) throw new InvalidOperationException("读取解析结果失败");

        var status = StringOf(detail["status"]);
        if (status == "failed") throw new InvalidOperationException(StringOf(detail["error"]));
        if (detail["candidates"] is not JsonArray candidates || candidates.Count == 0)
            throw new InvalidOperationException("没有解析到可导入的题目，请检查文件内容");

        var chosen = candidates
            .OfType<JsonObject>()
            .OrderByDescending(c => QuestionCountOf(c))
            .First();
        if (chosen["questions"] is not JsonArray questions || questions.Count == 0)
            throw new InvalidOperationException("没有解析到可导入的题目，请检查文件内容");

        item.Status = "处理图片路径…";
        var baseDir = Path.GetDirectoryName(filePath) ?? AppContext.BaseDirectory;
        var imageNote = await RewriteImagesAsync(gateway, questions, baseDir, packageImages);

        var paperName = ResolvePaperName(paperNameOverride, filePath);
        item.Status = $"提交 {questions.Count} 题…";
        var payload = BuildCommitPayload(questions, paperName);
        var outcome = await gateway.CommitImportAsync(upload.ImportId, payload);
        if (!outcome.Ok) throw new InvalidOperationException(outcome.Error);

        var parts = new List<string> { $"试卷「{paperName}」新建 {outcome.Created} 题" };
        if (outcome.Skipped > 0) parts.Add($"跳过 {outcome.Skipped} 题");
        if (outcome.Invalid > 0) parts.Add($"失败 {outcome.Invalid} 题");
        if (candidates.Count > 1) parts.Add($"共 {candidates.Count} 个解析候选组，已选用题量最多的一组");
        if (imageNote.Length > 0) parts.Add(imageNote);
        item.Message = string.Join("；", parts);
    }

    private string ResolvePaperName(string? overrideName, string filePath)
    {
        if (!string.IsNullOrWhiteSpace(overrideName)) return overrideName.Trim();
        var typed = PaperName.Trim();
        if (Items.Count == 1 && typed.Length > 0) return typed;
        return Path.GetFileNameWithoutExtension(filePath);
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

    private async Task ProcessZipAsync(IImportGateway gateway, ImportItem item)
    {
        item.Status = "解包…";
        var temp = Path.Combine(Path.GetTempPath(), "qbank-admin-import", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try
        {
            await Task.Run(() => ExtractZip(item.FilePath, temp));

            if (TryFindAndroidBackup(temp, out var manifestPath))
            {
                item.Status = gateway is DirectImportGateway ? "写入本地备份…" : "上传整库备份…";
                var manifest = await File.ReadAllTextAsync(manifestPath);
                var snapshotId = await gateway.UploadBackupAsync(item.FilePath, manifest);
                if (string.IsNullOrEmpty(snapshotId))
                    throw new InvalidOperationException("备份包上传失败");
                item.Message = $"已写入服务端云端备份（快照 {snapshotId}）";
                return;
            }

            var workbook = FindWorkbook(temp);
            if (workbook is not null)
            {
                var images = BuildImageMap(temp);
                var name = Items.Count == 1 && PaperName.Trim().Length > 0
                    ? PaperName.Trim()
                    : PackageName(item.FilePath, temp);
                await ImportDocumentAsync(gateway, item, workbook, images, name);
                return;
            }

            var imageFiles = Directory.EnumerateFiles(temp, "*", SearchOption.AllDirectories)
                .Where(file => ImageExtensions.Contains(Path.GetExtension(file)))
                .ToList();
            if (imageFiles.Count > 0)
            {
                await UploadImagesAsync(gateway, item, imageFiles);
                return;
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

    private async Task UploadImagesAsync(IImportGateway gateway, ImportItem item, IReadOnlyList<string> files)
    {
        var urls = new List<string>();
        var failed = 0;
        for (var i = 0; i < files.Count; i++)
        {
            item.Status = files.Count == 1 ? "上传图片…" : $"上传图片 {i + 1}/{files.Count}";
            var media = await gateway.UploadMediaAsync(files[i]);
            if (media is null || media.Url.Length == 0) failed += 1;
            else urls.Add(media.Url);
        }

        if (urls.Count == 0)
            throw new InvalidOperationException(failed > 0 ? "图片上传失败，请确认文件格式与服务端状态" : "没有可上传的图片");

        var preview = string.Join("  ", urls.Take(5));
        item.Message = $"已上传 {urls.Count} 张图片" + (failed > 0 ? $"（{failed} 张失败）" : "")
            + "：" + preview + (urls.Count > 5 ? " …" : "");
    }

    /// <summary>
    /// 把题目里所有图片引用换成服务端媒体地址。
    /// 支持：包内相对路径、只写文件名、Windows 绝对路径、file://、百分号转义、反斜杠；
    /// http(s) / data: / 已经是 /v1/files/ 的引用保持不动。
    /// </summary>
    private async Task<string> RewriteImagesAsync(
        IImportGateway gateway,
        JsonArray questions,
        string baseDir,
        Dictionary<string, string>? packageImages)
    {
        var uploaded = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var missing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var node in questions)
        {
            if (node is not JsonObject question) continue;

            foreach (var field in new[] { "stem", "material", "analysis" })
            {
                var text = StringOf(question[field]);
                if (text.Length == 0) continue;
                var next = await RewriteTextAsync(gateway, text, baseDir, packageImages, uploaded, missing);
                if (!ReferenceEquals(next, text)) question[field] = next;
            }

            if (question["options"] is JsonArray options)
            {
                foreach (var option in options.OfType<JsonObject>())
                {
                    var text = StringOf(option["text"]);
                    if (text.Length == 0) continue;
                    var next = await RewriteTextAsync(gateway, text, baseDir, packageImages, uploaded, missing);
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
        IImportGateway gateway,
        string text,
        string baseDir,
        Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded,
        HashSet<string> missing)
    {
        var result = await ReplaceMarkdownAsync(gateway, text, baseDir, packageImages, uploaded, missing);
        result = await ReplaceBareAsync(gateway, result, BareImagesPath, baseDir, packageImages, uploaded, missing);
        result = await ReplaceBareAsync(gateway, result, WindowsAbsolute, baseDir, packageImages, uploaded, missing);
        result = await ReplaceBareAsync(gateway, result, BareImageFile, baseDir, packageImages, uploaded, missing);
        return result;
    }

    private async Task<string> ReplaceMarkdownAsync(
        IImportGateway gateway,
        string text,
        string baseDir,
        Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded,
        HashSet<string> missing)
    {
        var builder = new StringBuilder(text.Length);
        var last = 0;
        foreach (Match match in MarkdownImage.Matches(text))
        {
            builder.Append(text, last, match.Index - last);
            var alt = match.Groups[1].Value;
            var src = match.Groups[2].Value.Trim();
            var url = await ResolveImageAsync(gateway, src, baseDir, packageImages, uploaded, missing);
            builder.Append(url is null ? match.Value : $"![{alt}]({url})");
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private async Task<string> ReplaceBareAsync(
        IImportGateway gateway,
        string text,
        Regex pattern,
        string baseDir,
        Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded,
        HashSet<string> missing)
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
                : await ResolveImageAsync(gateway, trimmed, baseDir, packageImages, uploaded, missing);
            builder.Append(url is null ? token : url + suffix);
            last = match.Index + match.Length;
        }
        builder.Append(text, last, text.Length - last);
        return builder.ToString();
    }

    private async Task<string?> ResolveImageAsync(
        IImportGateway gateway,
        string src,
        string baseDir,
        Dictionary<string, string>? packageImages,
        Dictionary<string, string> uploaded,
        HashSet<string> missing)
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
            if (packageImages.TryGetValue(key, out var packed)) return await UploadOnceAsync(gateway, packed, uploaded);
            var baseName = Path.GetFileName(key);
            if (baseName.Length > 0 && packageImages.TryGetValue(baseName, out packed))
                return await UploadOnceAsync(gateway, packed, uploaded);
        }

        foreach (var candidate in CandidatePaths(decoded, rel, baseDir))
        {
            if (!File.Exists(candidate)) continue;
            return await UploadOnceAsync(gateway, candidate, uploaded);
        }

        missing.Add(raw);
        return null;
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

    private async Task<string?> UploadOnceAsync(
        IImportGateway gateway,
        string filePath,
        Dictionary<string, string> uploaded)
    {
        if (uploaded.TryGetValue(filePath, out var cached)) return cached;
        var media = await gateway.UploadMediaAsync(filePath);
        if (media is null || media.Url.Length == 0) return null;
        uploaded[filePath] = media.Url;
        return media.Url;
    }

    // ---------------------------------------------------------------- 小工具

    private static string StringOf(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) ? text : "";

    public static string KindOf(string filePath)
    {
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext == ".zip") return "压缩包";
        if (ImageExtensions.Contains(ext)) return "图片";
        if (DocumentExtensions.Contains(ext)) return "题库文件";
        return "文件";
    }
}
