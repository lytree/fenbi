using Avalonia.Platform.Storage;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>
/// 设置页：连接方式、服务进程、账号、外观与行为。
///
/// <para>
/// 端口 / 数据目录 / 账号这类改完要重启服务端的项，页面上明确写出来 ——
/// 服务端只在进程启动时读一次环境变量，热改没有任何意义。
/// </para>
/// </summary>
public sealed partial class SettingsViewModel : ObservableObject
{
    private readonly AdminSettings _settings;
    private readonly ServerHost _host;
    private readonly NotificationCenter _toast;

    public SettingsViewModel(AdminSettings settings, ServerHost host, NotificationCenter toast)
    {
        _settings = settings;
        _host = host;
        _toast = toast;
        LoadFromSettings();
    }

    /// <summary>保存后广播，供概览页重读模式与地址。</summary>
    public event Action? Saved;

    [ObservableProperty] private bool _backupBusy;
    [ObservableProperty] private string _backupStatus = "";

    [RelayCommand]
    private Task ExportBackupAsync() => RunBackupAsync(false);

    [RelayCommand]
    private Task ImportBackupAsync() => RunBackupAsync(true);

    private async Task RunBackupAsync(bool restore)
    {
        if (BackupBusy || Ui.MainWindow is not { } window) return;
        BackupBusy = true;
        try
        {
            if (!_settings.IsLocal) throw new InvalidOperationException("请先保存本地托管模式");
            var exe = _host.ResolveCliPath() ?? throw new FileNotFoundException("找不到 QBank.Cli，请检查管理端安装目录");
            var storage = window.StorageProvider;
            var filter = new FilePickerFileType("系统备份包") { Patterns = ["*.zip"] };
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            string? destination = null;
            string? path;
            var config = _settings.Database;
            if (restore)
            {
                config = ReadDatabase();
                var files = await storage.OpenFilePickerAsync(new FilePickerOpenOptions
                    { Title = "选择可信的系统备份包", FileTypeFilter = [filter], AllowMultiple = false });
                path = files.FirstOrDefault()?.TryGetLocalPath();
                if (path == null) return;
                var kind = await Task.Run(() => BackupTool.PackageKind(path));
                if (kind != "系统备份包") throw new InvalidDataException(kind == "做题包"
                    ? "这是做题包，请到批改页导入" : $"识别为{kind}，请选择系统备份包");
                var folders = await storage.OpenFolderPickerAsync(new FolderPickerOpenOptions
                {
                    Title = config.PostgreSql ? $"选择目录后将导入空库 {config.Host}/{config.Database}" : "选择存放恢复数据的父目录",
                    AllowMultiple = false,
                });
                if (folders.FirstOrDefault()?.TryGetLocalPath() is not { } parent) return;
                destination = Path.Combine(parent, $"qbank-restore-{stamp}");
            }
            else
            {
                if (_host.DatabaseRestartPending) throw new InvalidOperationException("请先重启服务端使数据库配置生效");
                var file = await storage.SaveFilePickerAsync(new FilePickerSaveOptions
                {
                    Title = "保存系统备份包", SuggestedFileName = $"qbank-system-backup-{stamp}.zip",
                    DefaultExtension = "zip", FileTypeChoices = [filter],
                });
                path = file?.TryGetLocalPath();
                if (path == null) return;
                if (File.Exists(path)) throw new IOException("文件已存在，请换一个文件名");
            }
            BackupStatus = restore ? "正在导入并校验系统备份包…" : "正在生成系统备份包…";
            await BackupTool.RunAsync(exe, config, _host.ResolveDbPath(), path, destination);
            if (destination != null)
            {
                DataDir = destination;
                BackupStatus = $"已恢复至 {destination}。请核对数据库和数据目录，保存后重启服务端。";
            }
            else BackupStatus = $"系统备份包已保存至 {path}";
            _toast.Success(restore ? "导入完成" : "备份完成", BackupStatus);
        }
        catch (Exception ex)
        {
            BackupStatus = ex.Message;
            _toast.Error(restore ? "导入失败" : "备份失败", BackupStatus);
        }
        finally { BackupBusy = false; }
    }

    // ---------------------------------------------------------------- 连接

    /// <summary>0 = 本地托管，1 = 远程连接（ComboBox 的 SelectedIndex）。</summary>
    [ObservableProperty]
    private int _modeIndex;

    [ObservableProperty]
    private string _remoteUrl = "";

    [ObservableProperty]
    private string _portText = "8787";

    public bool IsRemoteMode => ModeIndex == 1;

    partial void OnModeIndexChanged(int value) => OnPropertyChanged(nameof(IsRemoteMode));

    // ---------------------------------------------------------------- 服务进程

    [ObservableProperty]
    private string _serverExePath = "";

    [ObservableProperty]
    private string _dataDir = "";

    [ObservableProperty]
    private string _resolvedServerPath = "";

    [ObservableProperty]
    private string _resolvedDataDir = "";

    [ObservableProperty]
    private bool _autoStartServer;

    [ObservableProperty]
    private bool _autoRestartServer;

    [ObservableProperty, NotifyPropertyChangedFor(nameof(IsPostgres))]
    private int _databaseIndex;
    public bool IsPostgres => DatabaseIndex == 1;

    [ObservableProperty] private string _pgHost = "";
    [ObservableProperty] private string _pgPort = "";
    [ObservableProperty] private string _pgDatabase = "";
    [ObservableProperty] private string _pgUser = "";
    [ObservableProperty] private string _pgPassword = "";
    private string? _loadedPassword;

    private DatabaseSettings ReadDatabase()
    {
        var old = _settings.Database;
        if (!IsPostgres) return old with { PostgreSql = false };
        if (string.IsNullOrWhiteSpace(PgHost) || string.IsNullOrWhiteSpace(PgUser)
            || string.IsNullOrWhiteSpace(PgDatabase) || !int.TryParse(PgPort, out var port) || port is < 1 or > 65535)
            throw new ArgumentException("请填写主机、数据库、用户名和有效端口（1–65535）。");
        return old with
        {
            PostgreSql = true, Host = PgHost.Trim(), Port = port,
            Database = PgDatabase.Trim(), Username = PgUser.Trim(),
            ProtectedPassword = PgPassword == _loadedPassword ? old.ProtectedPassword : DatabaseSettings.Protect(PgPassword),
        };
    }

    [RelayCommand]
    private async Task TestDatabaseAsync()
    {
        try
        {
            var config = ReadDatabase();
            var options = new Npgsql.NpgsqlConnectionStringBuilder(config.ConnectionString(PgPassword))
                { Timeout = 5, Pooling = false };
            await using var connection = new Npgsql.NpgsqlConnection(options.ConnectionString);
            await connection.OpenAsync();
            _toast.Success("连接成功", $"PostgreSQL {connection.PostgreSqlVersion} · {connection.Database}");
        }
        catch (Exception ex) { _toast.Error("连接失败", ex.Message); }
    }

    // ---------------------------------------------------------------- 账号

    [ObservableProperty]
    private string _adminIdentifier = "";

    [ObservableProperty]
    private string _adminPassword = "";

    [ObservableProperty]
    private bool _autoLogin;

    // ---------------------------------------------------------------- 外观与行为

    [ObservableProperty]
    private string _healthIntervalText = "5";

    [ObservableProperty]
    private bool _launchOnSystemStartup;

    [ObservableProperty]
    private bool _closeToTray;

    [ObservableProperty]
    private bool _startMinimized;

    // ---------------------------------------------------------------- 读取 / 保存

    private void LoadFromSettings()
    {
        ModeIndex = _settings.Mode == ManageMode.Remote ? 1 : 0;
        RemoteUrl = _settings.RemoteUrl;
        PortText = _settings.Port.ToString();
        ServerExePath = _settings.ServerExePath;
        DataDir = _settings.DataDir;
        var database = _settings.Database;
        DatabaseIndex = database.PostgreSql ? 1 : 0;
        PgHost = database.Host;
        PgPort = database.Port.ToString();
        PgDatabase = database.Database;
        PgUser = database.Username;
        try { PgPassword = _loadedPassword = database.ReadPassword(); }
        catch { _loadedPassword = null; PgPassword = ""; _toast.Warn("数据库密码无法读取", "请重新输入并保存。"); }
        AutoStartServer = _settings.AutoStartServer;
        AutoRestartServer = _settings.AutoRestartServer;
        AdminIdentifier = _settings.AdminIdentifier;
        AdminPassword = _settings.AdminPassword;
        AutoLogin = _settings.AutoLogin;
        HealthIntervalText = _settings.HealthIntervalSeconds.ToString();
        LaunchOnSystemStartup = Autostart.IsEnabled();
        CloseToTray = _settings.CloseToTray;
        StartMinimized = _settings.StartMinimized;
        RefreshResolvedPaths();
    }

    /// <summary>重新展示自动探测结果（点「探测」或保存后刷新）。</summary>
    private void RefreshResolvedPaths()
    {
        ResolvedServerPath = _host.ResolveServerPath() ?? "未找到 QBank.Server";
        ResolvedDataDir = _host.ResolveDataDir();
    }

    [RelayCommand]
    private void Probe()
    {
        // 用当前输入框的值临时探一次，不落盘：用户只想看看填的路径对不对
        var before = _settings.ServerExePath;
        _settings.ServerExePath = ServerExePath;
        var found = _host.ResolveServerPath();
        _settings.ServerExePath = before;

        ResolvedServerPath = found ?? "未找到 QBank.Server";
        if (found is null) _toast.Warn("没找到服务端", "填错路径或还没构建：先 dotnet build src/QBank.Server/QBank.Server.csproj。");
        else _toast.Success("已找到服务端", found);
    }

    [RelayCommand]
    private void Save()
    {
        if (!int.TryParse(PortText.Trim(), out var port) || port is < 1 or > 65535)
        {
            _toast.Warn("端口不合法", "端口要在 1–65535 之间。");
            return;
        }
        if (!int.TryParse(HealthIntervalText.Trim(), out var interval)
            || interval is < AdminSettings.MinHealthIntervalSeconds or > AdminSettings.MaxHealthIntervalSeconds)
        {
            _toast.Warn("刷新间隔不合法",
                $"刷新间隔要在 {AdminSettings.MinHealthIntervalSeconds}–{AdminSettings.MaxHealthIntervalSeconds} 秒之间。");
            return;
        }
        if (ModeIndex == 1 && string.IsNullOrWhiteSpace(RemoteUrl))
        {
            _toast.Warn("还差远程地址", "远程连接模式要填服务端地址，例如 http://192.168.1.10:8787。");
            return;
        }

        var previousDatabase = _settings.Database;
        try { if (!IsRemoteMode) _settings.Database = ReadDatabase(); }
        catch (Exception ex) { _toast.Warn("数据库设置无效", ex.Message); return; }
        var previousPort = _settings.Port;
        var previousMode = _settings.Mode;
        var previousDataDir = _settings.DataDir;

        _settings.Mode = ModeIndex == 1 ? ManageMode.Remote : ManageMode.Local;
        _settings.RemoteUrl = RemoteUrl.Trim();
        _settings.Port = port;
        _settings.ServerExePath = ServerExePath.Trim();
        _settings.DataDir = DataDir.Trim();
        _settings.AutoStartServer = AutoStartServer;
        _settings.AutoRestartServer = AutoRestartServer;
        _settings.AdminIdentifier = AdminIdentifier.Trim();
        _settings.AdminPassword = AdminPassword;
        _settings.AutoLogin = AutoLogin;
        _settings.HealthIntervalSeconds = interval;
        _settings.LaunchOnSystemStartup = LaunchOnSystemStartup;
        _settings.CloseToTray = CloseToTray;
        _settings.StartMinimized = StartMinimized;

        try
        {
            _settings.Save();
            if (!IsRemoteMode && IsPostgres) _loadedPassword = PgPassword;
        }
        catch (Exception ex)
        {
            _settings.Database = previousDatabase;
            _toast.Error("保存失败", ex.Message);
            return;
        }

        if (LaunchOnSystemStartup && !Autostart.Set(true, StartMinimized))
            _toast.Warn("开机自启没写成", "当前平台不支持或注册表不可写（目前只实现了 Windows）。");
        else if (!LaunchOnSystemStartup)
            Autostart.Set(false);

        RefreshResolvedPaths();
        OnPropertyChanged(nameof(IsRemoteMode));
        Saved?.Invoke();

        var needsRestart =
            previousDatabase != _settings.Database
            || previousPort != _settings.Port
            || previousMode != _settings.Mode
            || !string.Equals(previousDataDir, _settings.DataDir, StringComparison.OrdinalIgnoreCase);

        if (needsRestart && _settings.IsLocal && _host.Status == ServerStatus.Running)
            _toast.Warn("已保存，需要重启服务端", "数据库 / 端口 / 数据目录 / 连接方式的改动要重启服务端才生效。");
        else
            _toast.Success("设置已保存", AdminSettings.FilePath);
    }

    [RelayCommand]
    private void Reload()
    {
        LoadFromSettings();
        _toast.Notify("已重新读取设置", "文件里的改动已载入表单，点「保存」才会写回。");
    }

    [RelayCommand]
    private void OpenSettingsFile()
    {
        var path = AdminSettings.FilePath;
        if (File.Exists(path)) Ui.RevealFile(path);
        else _toast.Notify("设置文件还没生成", "点一次「保存」就会写到 " + path);
    }

    [RelayCommand]
    private void OpenDataDir()
    {
        var dir = _host.ResolveDataDir();
        if (!Ui.OpenFolder(dir)) _toast.Warn("打不开数据目录", dir);
    }
}
