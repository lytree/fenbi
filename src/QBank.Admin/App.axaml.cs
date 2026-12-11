using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Avalonia.Styling;
using Avalonia.Threading;
using QBank.Admin.Services;
using QBank.Admin.ViewModels;
using QBank.Admin.Views;

namespace QBank.Admin;

public partial class App : Application
{
    /// <summary>退出清理是否已完成（两段式关闭的第二段靠它放行）。</summary>
    private bool _shutdownCleanupDone;

    public static AdminSettings Settings { get; private set; } = default!;

    public static LogBus Log { get; private set; } = default!;

    public static ServerHost Host { get; private set; } = default!;

    public static QBankApiClient Api { get; private set; } = default!;

    public static NotificationCenter Notifications { get; private set; } = default!;

    /// <summary>托盘图标；挂不上时为 null（此时不允许把窗口藏起来）。</summary>
    public static TrayService? Tray { get; private set; }

    /// <summary>正在走退出流程：此时关闭窗口要真的关，不能再缩回托盘。</summary>
    public static bool Exiting { get; private set; }

    /// <summary>首次显示后立刻缩回托盘（--minimized 启动用）。</summary>
    private bool _hideOnFirstOpen;

    /// <summary>第二个实例戳过来的「把窗口叫回来」信号。</summary>
    private EventWaitHandle? _activateEvent;

    private Thread? _activateThread;

    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        BuildServices();

        // 主题要在窗口创建前应用，否则第一帧会闪一下浅色
        RequestedThemeVariant = Settings.Theme == "dark" ? ThemeVariant.Dark : ThemeVariant.Light;

        var dashboard = new DashboardViewModel(Host, Api, Settings, Log, Notifications);
        var imports = new ImportViewModel(Api, Settings, Host, Log, Notifications);
        var logs = new LogsViewModel(Log, Notifications);
        var settings = new SettingsViewModel(Settings, Host, Notifications);
        var about = new AboutViewModel(Settings, Host, Notifications);
        var shell = new MainWindowViewModel(dashboard, imports, logs, settings, about, Notifications, Settings);

        var window = new MainWindow { DataContext = shell };
        Ui.MainWindow = window;

        // 设置保存后让概览页重读模式 / 地址 / 刷新间隔
        settings.Saved += dashboard.OnSettingsChanged;

        // 服务端状态与提示统一走浮层通知：管它是不是当前页，用户都看得到
        Host.StatusChanged += status => Log.Info(LogSources.Admin, $"服务端状态：{status}");
        Host.Notice += notice => Notifications.Notify(
            notice.Title, notice.Body, notice.IsError ? "error" : "success");

        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            desktop.MainWindow = window;

            // 托盘模式下"关掉所有窗口"不等于退出，所以显式关停；
            // 顺带解决一件事：StartWithClassicDesktopLifetime 会在启动时自动 Show 主窗口，
            // 只有 OnExplicitShutdown 时才不会（--minimized 直接进托盘靠它）。
            desktop.ShutdownMode = ShutdownMode.OnExplicitShutdown;

            // 关闭按钮 → 缩到托盘（设置里可关）。真退出只走托盘「退出」/ 系统关机，
            // 那条路会先停子进程，所以这里必须让 Closing 能被取消。
            window.Closing += OnWindowClosing;
            window.Opened += OnWindowOpened;

            // 托盘是"后台运行"的唯一入口：挂上了才敢不显示窗口
            Tray = AttachTray(window, shell, settings);

            // 再点一次程序图标（第二实例被互斥体挡下）时，把藏在托盘里的窗口叫回来
            StartActivationListener(window);

            var startHidden = (desktop.Args ?? []).Any(a =>
                string.Equals(a, "--minimized", StringComparison.OrdinalIgnoreCase)
                || string.Equals(a, "--tray", StringComparison.OrdinalIgnoreCase));

            // 框架在 StartWithClassicDesktopLifetime 里会自己 Show 主窗口（哪怕设了 OnExplicitShutdown），
            // 所以"直接进托盘"不能靠不调 Show：挂个一次性钩子，窗口一露头就收回去。
            _hideOnFirstOpen = startHidden && Tray?.IsAttached == true && Settings.CloseToTray;

            if (_hideOnFirstOpen)
            {
                Log.Info(LogSources.Admin, "带 --minimized 启动：直接进托盘，主界面不显示");
            }
            else
            {
                if (startHidden) Log.Warn(LogSources.Admin, "带 --minimized 启动但托盘没挂上，改为显示主界面");
                window.Show();
            }

            // 退出收尾：ShutdownRequested 是同步事件，不能 await。先 Cancel 这次关闭 →
            // 后台把服务端子进程停掉并等它真的退出 → 再 Shutdown 真正退出，
            // 否则会留下占着端口的孤儿进程。
            desktop.ShutdownRequested += OnShutdownRequested;

            // 兜底：未经 Avalonia 关闭流程就退出（Environment.Exit / 未捕获异常）时也带走子进程
            AppDomain.CurrentDomain.ProcessExit += (_, _) => Host.Dispose();

            if (Settings.AutoStartServer && Settings.IsLocal)
            {
                Log.Info(LogSources.Admin, "按设置自动拉起服务端");
                _ = Host.StartAsync();
            }
            else
            {
                Log.Info(LogSources.Admin, "题库管理端已启动（未自动拉起服务端）");
            }
        }

        base.OnFrameworkInitializationCompleted();
    }

    /// <summary>--minimized 时窗口被框架显示出来的第一瞬间就藏回去，等于开机后静默进托盘。</summary>
    private void OnWindowOpened(object? sender, EventArgs e)
    {
        if (!_hideOnFirstOpen) return;
        _hideOnFirstOpen = false;
        ((Window)sender!).Hide();
        MemoryTrim.TrimWorkingSet();
    }

    /// <summary>监听「第二实例戳我」的事件，收到就把窗口显示出来。</summary>
    private void StartActivationListener(MainWindow window)
    {
        // 命名事件只有 Windows 上有；别的平台单实例靠互斥体仍然生效，
        // 只是第二个实例没法把窗口叫回来（会退到提示弹窗）。
        if (!OperatingSystem.IsWindows()) return;

        try
        {
            _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ActivateEventName);
        }
        catch (Exception ex)
        {
            Log.Warn(LogSources.Admin, $"窗口唤醒通道不可用 {ex.GetType().Name}: {ex.Message}");
            return;
        }

        _activateThread = new Thread(() =>
        {
            while (true)
            {
                try
                {
                    if (!_activateEvent.WaitOne()) return;
                }
                catch (ObjectDisposedException)
                {
                    return;
                }

                Dispatcher.UIThread.Post(() =>
                {
                    if (Tray is { } tray) tray.ShowWindow();
                    else window.Show();
                });
            }
        })
        {
            IsBackground = true,
            Name = "qbank-admin-activate",
        };
        _activateThread.Start();
    }

    /// <summary>挂托盘图标；挂不上（某些 Linux 桌面没有托盘区）就返回 null，界面照常显示。</summary>
    private TrayService? AttachTray(MainWindow window, MainWindowViewModel shell, SettingsViewModel settings)
    {
        try
        {
            var tray = new TrayService(window, shell, settings, Host);
            tray.ExitRequested += () =>
            {
                Exiting = true;
                (ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.Shutdown();
            };
            Log.Info(LogSources.Admin, "托盘图标已就位：关闭窗口后管理端与服务端继续在后台运行");
            return tray;
        }
        catch (Exception ex)
        {
            Log.Warn(LogSources.Admin, $"托盘图标没挂上 {ex.GetType().Name}: {ex.Message}；关闭窗口将直接退出");
            return null;
        }
    }

    /// <summary>关闭按钮 = 缩到托盘（设置里可改成真退出）。退出流程中不拦。</summary>
    private void OnWindowClosing(object? sender, WindowClosingEventArgs e)
    {
        if (Exiting) return;

        // 关掉了「缩到托盘」或托盘没挂上：照旧关窗即退出，但要显式走关停（ShutdownMode 是 OnExplicitShutdown）
        if (!Settings.CloseToTray || Tray?.IsAttached != true)
        {
            e.Cancel = true;
            Exiting = true;
            (ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.Shutdown();
            return;
        }

        e.Cancel = true;
        Tray.HideWindow();
        Log.Info(LogSources.Admin, "主界面已缩到托盘（服务端继续在后台跑；从托盘菜单「退出」才会停服务）");
    }

    private static void BuildServices()
    {
        Settings = AdminSettings.Load();
        Log = new LogBus();
        Notifications = new NotificationCenter();
        Host = new ServerHost(Settings, Log);
        Api = new QBankApiClient();

        Log.Info(LogSources.Admin, $"题库管理端启动，连接方式 {(Settings.IsLocal ? "本地托管" : "远程连接")}，目标 {Settings.BaseUrl}");
    }

    private async void OnShutdownRequested(object? sender, ShutdownRequestedEventArgs e)
    {
        if (_shutdownCleanupDone) return;
        _shutdownCleanupDone = true;
        Exiting = true;
        e.Cancel = true;

        try
        {
            // 等子进程真的退出，避免留下占端口的孤儿
            await Host.ShutdownAsync();
            Host.Dispose();
            Api.Dispose();
            Tray?.Dispose();
            Tray = null;
            _activateEvent?.Dispose();
            _activateEvent = null;
        }
        catch (Exception ex)
        {
            Log.Warn(LogSources.Admin, $"退出清理失败 {ex.GetType().Name}: {ex.Message}");
        }

        (ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.Shutdown();
    }
}
