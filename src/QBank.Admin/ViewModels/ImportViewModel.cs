using System.Collections.ObjectModel;
using System.Collections.Specialized;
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
/// 导入页：挑文件 → 交给导入后端 → 显示进度与结果。
///
/// <para>
/// 这里只做界面：格式识别、解包、图片改写、入库全在后端类里（<see cref="IImportGateway"/>）。
/// 本地模式后端是独立的 <c>QBank.Cli</c> 子进程（导入完即退出），远程模式是 <c>/v1</c> HTTP。
/// 这样管理端不必引用 EF Core / Sqlite，界面代码也不会随导入格式增长。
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

    private readonly ImportGatewayFactory _gateways;
    private readonly LogBus _log;
    private readonly NotificationCenter _toast;

    public ImportViewModel(
        QBankApiClient api, AdminSettings settings, ServerHost host, LogBus log, NotificationCenter toast)
    {
        _gateways = new ImportGatewayFactory(api, settings, host, log);
        _log = log;
        _toast = toast;
        ModeText = settings.IsLocal ? "本地 CLI · 导入完即退出" : $"HTTP · {settings.BaseUrl}";
        Items.CollectionChanged += OnItemsChanged;
    }

    public ObservableCollection<ImportItem> Items { get; } = [];

    public bool HasItems => Items.Count > 0;

    public bool IsEmpty => Items.Count == 0;

    private readonly List<ImportItem> _pending = [];
    public bool CanStart => !Busy && _pending.Count > 0;

    /// <summary>当前导入走的通道：本地 CLI / 远程 HTTP。</summary>
    [ObservableProperty]
    private string _modeText = "";

    /// <summary>可选：本次导入使用的新试卷名；留空用文件名（压缩包用包名）。</summary>
    [ObservableProperty]
    private string _paperName = "";

    [ObservableProperty]
    private bool _busy;

    public string BusyText => Busy ? "正在处理，请稍候…" : "";

    partial void OnBusyChanged(bool value)
    {
        OnPropertyChanged(nameof(BusyText));
        OnPropertyChanged(nameof(CanStart));
    }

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
        if (Busy || paths.Count == 0) return;
        foreach (var path in paths)
        {
            if (_pending.Any(p => string.Equals(p.FilePath, path, StringComparison.OrdinalIgnoreCase))) continue;
            var item = new ImportItem(path);
            Items.Add(item);
            var problem = ValidateSelection(item);
            item.IsError = problem != null;
            item.Status = problem == null ? "等待导入" : "校验失败";
            item.Message = problem ?? "文件初检通过";
            if (problem == null) _pending.Add(item);
        }
        OnPropertyChanged(nameof(CanStart));
    }

    public static string? ValidateSelection(ImportItem item)
    {
        if (item.KindText == "系统备份包") return "请到设置导入系统备份";
        if (item.KindText == "做题包") return "请到批改页导入做题包";
        if (item.KindText is "文件" or "未知包" || Path.GetExtension(item.FilePath).Equals(".json", StringComparison.OrdinalIgnoreCase))
            return "无法识别的题库文件";
        try
        {
            using var file = File.OpenRead(item.FilePath);
            return file.Length == 0 ? "文件为空" : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return "无法读取文件，请检查路径和访问权限";
        }
    }

    [RelayCommand]
    private async Task StartImportAsync()
    {
        if (!CanStart) return;
        var batch = _pending.ToArray();
        _pending.Clear();
        await ProcessItemsAsync(batch);
    }

    [RelayCommand]
    private void Clear()
    {
        if (Busy) return;
        _pending.Clear();
        Items.Clear();
        OnPropertyChanged(nameof(CanStart));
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

    // ---------------------------------------------------------------- 处理

    /// <summary>整批共用一个后端：远程模式下只登录一次。</summary>
    private async Task ProcessItemsAsync(IReadOnlyList<ImportItem> items)
    {
        Busy = true;
        try
        {
            using var gateway = _gateways.Create();
            ModeText = gateway.ModeText;
            static bool NeedsOtherEntry(ImportItem item) => item.KindText is "系统备份包" or "做题包"
                || Path.GetExtension(item.FilePath).Equals(".json", StringComparison.OrdinalIgnoreCase);
            foreach (var item in items.Where(NeedsOtherEntry))
            {
                item.IsError = true;
                item.Status = "请选择对应入口";
                item.Message = item.KindText switch
                {
                    "做题包" => "请到批改页导入做题包",
                    "系统备份包" => "请到设置 → 系统备份与导入",
                    _ => "无法识别的 JSON 文件",
                };
            }
            items = items.Where(i => !NeedsOtherEntry(i)).ToArray();
            if (items.Count == 0) return;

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
                    item.Message = "无法开始导入：" + (session.Error ?? "未知原因")
                        + "。可在「设置」里填写管理员账号与口令。";
                }
                return;
            }

            var name = items.Count == 1 && !string.IsNullOrWhiteSpace(PaperName) ? PaperName.Trim() : null;
            foreach (var item in items) await ProcessItemAsync(gateway, item, name);
        }
        finally
        {
            Busy = false;
        }
    }

    private async Task ProcessItemAsync(IImportGateway gateway, ImportItem item, string? name)
    {
        item.IsError = false;
        item.IsDone = false;
        item.Message = "";
        item.Status = "准备中…";

        // Progress 在 UI 线程构造，回调统一回到 UI 线程，可以放心写绑定属性
        var progress = new Progress<string>(text => item.Status = text);

        try
        {
            var result = await gateway.ImportFileAsync(item.FilePath, name, progress);
            if (!result.Ok)
                throw new InvalidOperationException(result.Error ?? "导入失败");

            item.IsDone = true;
            item.Status = "完成";
            item.Message = result.Message;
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

    // ---------------------------------------------------------------- 小工具

    public static string KindOf(string filePath)
    {
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext is ".zip" or ".json") return BackupTool.PackageKind(filePath);
        if (ImageExtensions.Contains(ext)) return "图片";
        if (DocumentExtensions.Contains(ext)) return "题库文件";
        return "文件";
    }
}
