using Avalonia;
using Avalonia.Controls;
using Avalonia.Platform;
using Avalonia.Threading;
using QBank.Admin.ViewModels;

namespace QBank.Admin.Services;

/// <summary>
/// 托盘图标 + 原生右键菜单。
///
/// <para>
/// 关掉主窗口不等于退出：管理端缩到托盘继续跑，QBank.Server 子进程也照旧在后台服务。
/// 真正退出只有两条路 —— 托盘菜单「退出」或系统关机，两者都会走
/// <see cref="App"/> 的退出清理（先停子进程再退）。
/// </para>
/// </summary>
public sealed class TrayService : IDisposable
{
    private const string IconUri = "avares://QBank.Admin/Assets/app.ico";

    private readonly Window _window;
    private readonly MainWindowViewModel _shell;
    private readonly SettingsViewModel _settingsVm;
    private readonly ServerHost _host;
    private readonly TrayIcon _icon;
    private readonly TrayIcons _icons;
    private readonly NativeMenuItem _toggleServer;
    private readonly NativeMenuItem _openEditor;
    private bool _disposed;

    public TrayService(Window window, MainWindowViewModel shell, SettingsViewModel settingsVm, ServerHost host)
    {
        _window = window;
        _shell = shell;
        _settingsVm = settingsVm;
        _host = host;

        _toggleServer = new NativeMenuItem("启动服务");
        _toggleServer.Click += (_, _) => Dispatcher.UIThread.Post(ToggleServer);

        _openEditor = new NativeMenuItem("打开管理台");
        _openEditor.Click += (_, _) => _shell.Dashboard.OpenEditorCommand.Execute(null);

        var show = new NativeMenuItem("显示主界面");
        show.Click += (_, _) => Dispatcher.UIThread.Post(ShowWindow);

        var settings = new NativeMenuItem("设置…");
        settings.Click += (_, _) => Dispatcher.UIThread.Post(ShowSettings);

        var exit = new NativeMenuItem("退出");
        exit.Click += (_, _) => Dispatcher.UIThread.Post(() => ExitRequested?.Invoke());

        var menu = new NativeMenu
        {
            Items =
            {
                show,
                _openEditor,
                new NativeMenuItemSeparator(),
                _toggleServer,
                new NativeMenuItemSeparator(),
                settings,
                exit,
            },
        };

        _icon = new TrayIcon
        {
            Icon = LoadIcon(),
            ToolTipText = "题库管理端",
            Menu = menu,
            IsVisible = true,
        };

        // 左键单击（Windows 与部分 Linux 桌面支持）＝ 把窗口叫回来。
        // 平台回调不一定在 UI 线程上，统一 Post 一次再动窗口。
        _icon.Clicked += (_, _) => Dispatcher.UIThread.Post(ShowWindow);

        _icons = new TrayIcons { _icon };
        TrayIcon.SetIcons(Application.Current!, _icons);

        _host.StatusChanged += OnStatusChanged;
        SyncMenu();
    }

    /// <summary>用户在托盘里点了「退出」：由宿主决定怎么退（要带走子进程）。</summary>
    public event Action? ExitRequested;

    /// <summary>托盘图标是否真的挂上了（挂不上就别把窗口藏起来）。</summary>
    public bool IsAttached => _icon.IsVisible;

    public void ShowWindow()
    {
        if (!_window.IsVisible) _window.Show();
        if (_window.WindowState == WindowState.Minimized) _window.WindowState = WindowState.Normal;
        _window.Activate();
    }

    /// <summary>
    /// 把窗口藏起来并回收工作集。托盘常驻时窗口是不可见的，物理页继续占着没有意义；
    /// 显示回来会按需缺页，用户感知不到差别（见 <see cref="MemoryTrim"/>）。
    /// </summary>
    public void HideWindow()
    {
        _window.Hide();
        MemoryTrim.TrimWorkingSet();
    }

    private static WindowIcon LoadIcon()
    {
        try
        {
            using var stream = AssetLoader.Open(new Uri(IconUri));
            return new WindowIcon(stream);
        }
        catch
        {
            // 资源没打进包时也要能起界面，托盘退化成无图标
            return new WindowIcon(AssetLoader.Open(new Uri("avares://QBank.Admin/Assets/app.png")));
        }
    }

    private void ShowSettings()
    {
        ShowWindow();
        _shell.Select(_settingsVm);
    }

    private async void ToggleServer()
    {
        try
        {
            if (_host.Status == ServerStatus.Running) await _host.StopAsync();
            else await _host.StartAsync();
        }
        catch (Exception ex)
        {
            App.Log.Warn(LogSources.Admin, $"托盘启停失败 {ex.GetType().Name}: {ex.Message}");
        }

        SyncMenu();
    }

    private void OnStatusChanged(ServerStatus status) =>
        Dispatcher.UIThread.Post(SyncMenu);

    /// <summary>菜单文字与可用性跟着服务状态走，托盘里看到的永远是当前实况。</summary>
    private void SyncMenu()
    {
        if (_disposed) return;

        var running = _host.Status == ServerStatus.Running;
        var local = App.Settings.IsLocal;

        _toggleServer.Header = running ? "停止服务" : "启动服务";
        _toggleServer.IsEnabled = local && (running || _host.Status != ServerStatus.Starting);
        _toggleServer.IsVisible = local;
        _openEditor.IsEnabled = true;
        _icon.ToolTipText = $"题库管理端 · {(running ? "服务运行中" : "服务已停止")} · {App.Settings.BaseUrl}";
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _host.StatusChanged -= OnStatusChanged;
        _icon.IsVisible = false;
        _icon.Dispose();
        _icons.Remove(_icon);
    }
}
