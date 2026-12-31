using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>
/// 概览页：服务端状态、监听地址、运行时长、渲染能力、题库规模，以及启动 / 停止 / 重启、
/// 打开 Web 管理台这些一键操作。
///
/// <para>
/// 数据分三层：进程状态来自 <see cref="ServerHost"/>（本地托管时才由它管），
/// 能力与统计来自服务端 HTTP 接口（远程模式同样适用），运行时长 / 启动时间只有本地模式知道。
/// </para>
/// </summary>
public sealed partial class DashboardViewModel : ObservableObject
{
    private readonly ServerHost _host;
    private readonly QBankApiClient _api;
    private readonly AdminSettings _settings;
    private readonly LogBus _log;
    private readonly NotificationCenter _toast;
    private readonly DispatcherTimer _timer;

    private bool _refreshing;

    public DashboardViewModel(ServerHost host, QBankApiClient api, AdminSettings settings, LogBus log, NotificationCenter toast)
    {
        _host = host;
        _api = api;
        _settings = settings;
        _log = log;
        _toast = toast;

        _timer = new DispatcherTimer { Interval = settings.HealthInterval };
        _timer.Tick += async (_, _) => await RefreshAsync();
        _timer.Start();

        _host.StatusChanged += _ => Dispatcher.UIThread.Post(ApplyHostState);
        _host.BootstrapPasswordFound += password => Dispatcher.UIThread.Post(() =>
        {
            AdminPassword = password;
            AdminIdentifier = _settings.AdminIdentifier;
            _toast.Success("已获取初始管理员密码", "服务端首次建号打印的密码已保存在本机，「概览 → 管理员凭据」可复制。");
        });

        Endpoint = settings.BaseUrl;
        ApplyHostState();
        _ = RefreshAsync();
    }

    // ---------------------------------------------------------------- 服务状态

    [ObservableProperty]
    private string _statusText = "未启动";

    [ObservableProperty]
    private bool _isRunning;

    [ObservableProperty]
    private string _statusDetail = "服务端还没有起来";

    [ObservableProperty]
    private string _endpoint = "";

    [ObservableProperty]
    private string _latencyText = "—";

    [ObservableProperty]
    private string _uptimeText = "—";

    [ObservableProperty]
    private string _serverPathText = "";

    [ObservableProperty]
    private string _dataDirText = "";

    [ObservableProperty]
    private string _dbSizeText = "—";

    [ObservableProperty]
    private bool _isLocal = true;

    public bool IsRemote => !IsLocal;

    public bool CanStart => IsLocal && _host.Status == ServerStatus.Stopped;

    public bool CanStop => IsLocal && _host.Status != ServerStatus.Stopped;

    // ---------------------------------------------------------------- 渲染能力

    [ObservableProperty]
    private bool _formulaReady;

    [ObservableProperty]
    private bool _paperReady;

    [ObservableProperty]
    private string _rendererText = "—";

    [ObservableProperty]
    private string _templateText = "—";

    public string FormulaText => FormulaReady ? "可用" : "不可用";

    public string PaperText => PaperReady ? "可用" : "不可用";

    // ---------------------------------------------------------------- 题库规模

    [ObservableProperty]
    private int _libraryCount;

    [ObservableProperty]
    private int _setCount;

    [ObservableProperty]
    private int _paperCount;

    [ObservableProperty]
    private int _questionCount;

    [ObservableProperty]
    private int _deviceCount;

    [ObservableProperty]
    private int _snapshotCount;

    [ObservableProperty]
    private string _statsHint = "登录后可看到题库规模";

    // ---------------------------------------------------------------- 管理员凭据

    [ObservableProperty]
    private string _adminIdentifier = "";

    [ObservableProperty]
    private string _adminPassword = "";

    [ObservableProperty]
    private string _loginHint = "";

    public bool HasLoginHint => LoginHint.Length > 0;

    partial void OnLoginHintChanged(string value) => OnPropertyChanged(nameof(HasLoginHint));

    public bool HasPassword => AdminPassword.Length > 0;

    partial void OnFormulaReadyChanged(bool value) => OnPropertyChanged(nameof(FormulaText));

    partial void OnPaperReadyChanged(bool value) => OnPropertyChanged(nameof(PaperText));

    partial void OnAdminPasswordChanged(string value)
    {
        OnPropertyChanged(nameof(HasPassword));
        OnPropertyChanged(nameof(PasswordMasked));
    }

    /// <summary>界面上默认打码显示，点「复制」拿到明文。</summary>
    public string PasswordMasked => AdminPassword.Length == 0 ? "（尚未获取）" : new string('•', Math.Min(12, AdminPassword.Length));

    partial void OnIsLocalChanged(bool value)
    {
        OnPropertyChanged(nameof(IsRemote));
        OnPropertyChanged(nameof(CanStart));
        OnPropertyChanged(nameof(CanStop));
    }

    /// <summary>设置改完后由设置页调用：重读模式 / 地址 / 刷新间隔，并让按钮状态跟着变。</summary>
    public void OnSettingsChanged()
    {
        IsLocal = _settings.IsLocal;
        Endpoint = _settings.BaseUrl;
        _timer.Interval = _settings.HealthInterval;
        ApplyHostState();
        _ = RefreshAsync();
    }

    private void ApplyHostState()
    {
        IsLocal = _settings.IsLocal;
        CanStartChanged();
        CanStopChanged();

        StatusText = IsRemote ? "检测中" : _host.Status switch
        {
            ServerStatus.Running => "运行中",
            ServerStatus.Starting => "启动中",
            ServerStatus.Stopping => "停止中",
            _ => "未启动",
        };

        StatusDetail = IsRemote ? "远程模式下由对方主机负责进程" : _host.Status switch
        {
            ServerStatus.Running => $"监听 {_settings.BaseUrl}",
            ServerStatus.Starting => "正在拉起 QBank.Server 并等待就绪…",
            ServerStatus.Stopping => "正在停止服务端…",
            _ => IsLocal ? "点「启动」拉起服务端" : "远程模式下由对方主机负责进程",
        };

        IsRunning = IsLocal && _host.Status == ServerStatus.Running;
        ServerPathText = _host.ResolveServerPath() ?? "未找到 QBank.Server（可在设置里指定路径）";
        DataDirText = _host.ResolveDataDir();
        UptimeText = _host.UptimeText ?? "—";
    }

    private void CanStartChanged() => OnPropertyChanged(nameof(CanStart));

    private void CanStopChanged() => OnPropertyChanged(nameof(CanStop));

    // ---------------------------------------------------------------- 刷新

    /// <summary>探活 + 拉健康信息 + 统计。定时器与「刷新」按钮共用，重入直接忽略。</summary>
    private async Task RefreshAsync()
    {
        if (_refreshing) return;
        _refreshing = true;
        try
        {
            var baseUrl = _settings.BaseUrl;
            Endpoint = baseUrl;

            var (ok, latency) = await _host.PingAsync();
            if (baseUrl != _settings.BaseUrl) return;
            IsRunning = ok;
            if (IsRemote) StatusText = ok ? "已连接" : "未连接";
            LatencyText = ok ? $"{latency} ms" : "—";
            UptimeText = _host.UptimeText ?? (ok ? (IsLocal ? "—" : "对端进程") : "—");

            if (!ok)
            {
                FormulaReady = false;
                PaperReady = false;
                RendererText = "—";
                TemplateText = "—";
                StatsHint = "服务端未响应，统计暂停";
                return;
            }

            var health = await _api.GetHealthAsync(baseUrl);
            if (health is not null)
            {
                FormulaReady = health.FormulaReady;
                PaperReady = health.PaperReady;
                RendererText = string.IsNullOrWhiteSpace(health.Renderer) ? "—" : health.Renderer;
                TemplateText = string.IsNullOrWhiteSpace(health.TemplateVersion) ? "—" : health.TemplateVersion;
                if (!health.FormulaReady || !health.PaperReady)
                    StatsHint = "公式或整卷渲染不可用：题库编辑不受影响，导出会失败";
            }

            await EnsureLoginAsync(baseUrl);

            var stats = await _api.GetStatsAsync(baseUrl);
            if (stats is null)
            {
                // 令牌可能过期：清掉下个周期重新登录，避免一直拿旧令牌撞 401
                _api.ResetToken();
                StatsHint = _api.HasToken ? "统计接口返回失败" : "未登录，统计不可用（可在设置里填写管理员口令）";
            }
            else
            {
                LibraryCount = stats.Libraries;
                SetCount = stats.Sets;
                PaperCount = stats.Papers;
                QuestionCount = stats.Questions;
                DeviceCount = stats.Devices;
                SnapshotCount = stats.Snapshots;
                StatsHint = $"已登录 {_api.Identifier ?? _settings.AdminIdentifier}";
                LoginHint = "";
            }

            UpdateDbSize();
        }
        catch (Exception ex)
        {
            _log.Warn(LogSources.Admin, $"概览刷新失败 {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            _refreshing = false;
        }
    }

    private async Task EnsureLoginAsync(string baseUrl)
    {
        AdminIdentifier = _settings.AdminIdentifier;
        AdminPassword = _settings.AdminPassword;

        if (_api.HasToken || !_settings.AutoLogin) return;
        if (string.IsNullOrWhiteSpace(_settings.AdminIdentifier) || string.IsNullOrWhiteSpace(_settings.AdminPassword))
        {
            LoginHint = "还没有管理员口令：首次启动会自动建号并把密码打进日志，日志里出现后这里会自动填上";
            return;
        }

        var result = await _api.LoginAsync(baseUrl, _settings.AdminIdentifier, _settings.AdminPassword);
        if (result.Ok)
        {
            LoginHint = "";
        }
        else
        {
            LoginHint = "登录失败：" + (result.Error ?? "未知原因") + "（可在设置里更正账号 / 口令）";
            _log.Warn(LogSources.Admin, LoginHint);
        }
    }

    private void UpdateDbSize()
    {
        try
        {
            if (_settings.Database.PostgreSql)
            {
                DbSizeText = $"PostgreSQL · {_settings.Database.Database}";
                return;
            }
            var dbPath = _host.ResolveDbPath();
            DbSizeText = File.Exists(dbPath) ? FormatBytes(new FileInfo(dbPath).Length) : "还没有数据库";
        }
        catch
        {
            DbSizeText = "—";
        }
    }

    private static string FormatBytes(long bytes) => bytes switch
    {
        < 1024 => $"{bytes} B",
        < 1024 * 1024 => $"{bytes / 1024.0:0.#} KB",
        < 1024L * 1024 * 1024 => $"{bytes / 1024.0 / 1024.0:0.#} MB",
        _ => $"{bytes / 1024.0 / 1024.0 / 1024.0:0.##} GB",
    };

    // ---------------------------------------------------------------- 命令

    [RelayCommand]
    private async Task StartAsync()
    {
        await _host.StartAsync();
        ApplyHostState();
        await RefreshAsync();
    }

    [RelayCommand]
    private async Task StopAsync()
    {
        await _host.StopAsync();
        ApplyHostState();
        await RefreshAsync();
    }

    [RelayCommand]
    private async Task RestartAsync()
    {
        _toast.Notify("正在重启服务端", "停止后会自动重新拉起，稍等几秒。");
        await _host.RestartAsync();
        ApplyHostState();
        await RefreshAsync();
    }

    [RelayCommand]
    private async Task RefreshNowAsync()
    {
        _api.ResetToken();
        await RefreshAsync();
    }

    /// <summary>打开 Web 管理台（编辑器）。服务端没起来时只提示，不给浏览器看连接失败页。</summary>
    [RelayCommand]
    private async Task OpenEditorAsync()
    {
        if (!await EnsureServerUpAsync()) return;
        Ui.OpenUrl($"{_settings.BaseUrl}/web/");
    }

    /// <summary>打开 Web 学习端。</summary>
    [RelayCommand]
    private async Task OpenClientAsync()
    {
        if (!await EnsureServerUpAsync()) return;
        Ui.OpenUrl($"{_settings.BaseUrl}/client/");
    }

    private async Task<bool> EnsureServerUpAsync()
    {
        var (ok, _) = await _host.PingAsync();
        if (ok) return true;
        _toast.Warn("服务端未响应", IsLocal ? "先点「启动」把服务端拉起来。" : "检查远程地址与网络连通性。");
        return false;
    }

    [RelayCommand]
    private void OpenDataDir()
    {
        var dir = _host.ResolveDataDir();
        if (!Ui.OpenFolder(dir)) _toast.Warn("打不开数据目录", dir);
    }

    [RelayCommand]
    private async Task CopyEndpointAsync()
    {
        _toast.Notify("已复制", await Ui.CopyAsync(_settings.BaseUrl) ? _settings.BaseUrl : "复制失败：剪贴板不可用");
    }

    [RelayCommand]
    private async Task CopyPasswordAsync()
    {
        if (!HasPassword)
        {
            _toast.Warn("还没有密码", "服务端首次建号时会把初始密码打印到日志，捕获后这里会出现。");
            return;
        }
        _toast.Notify("已复制管理员密码", await Ui.CopyAsync(AdminPassword) ? "只贴到可信的地方。" : "复制失败：剪贴板不可用");
    }

    /// <summary>打开 Web 管理台里的登录页（改密码也在这里做）。</summary>
    [RelayCommand]
    private async Task OpenPasswordPageAsync()
    {
        if (!await EnsureServerUpAsync()) return;
        Ui.OpenUrl($"{_settings.BaseUrl}/web/");
    }
}
