using System.Collections.ObjectModel;
using Avalonia;
using Avalonia.Media;
using Avalonia.Styling;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>侧栏导航项。图标取 App 资源里的几何图形，页面是各页 VM。</summary>
public sealed class NavItem
{
    public NavItem(string title, string iconKey, object page)
    {
        Title = title;
        Page = page;
        Icon = Application.Current?.Resources.TryGetResource(iconKey, null, out var resource) is true
               && resource is Geometry geometry
            ? geometry
            : Geometry.Parse("M0 0h1v1h-1z");
    }

    public string Title { get; }

    public Geometry Icon { get; }

    public object Page { get; }
}

/// <summary>主窗口：侧栏 + 内容区 + 通知浮层。</summary>
public sealed partial class MainWindowViewModel : ObservableObject
{
    private readonly AdminSettings _settings;

    public MainWindowViewModel(
        DashboardViewModel dashboard,
        ImportViewModel imports,
        LogsViewModel logs,
        SettingsViewModel settings,
        AboutViewModel about,
        NotificationCenter notifications,
        AdminSettings settingsStore)
    {
        Dashboard = dashboard;
        Notifications = notifications;
        _settings = settingsStore;

        Pages =
        [
            new NavItem("概览", "I.Dashboard", dashboard),
            new NavItem("导入", "I.Import", imports),
            new NavItem("日志", "I.Logs", logs),
            new NavItem("设置", "I.Settings", settings),
            new NavItem("关于", "I.Info", about),
        ];

        _selectedPage = Pages[0];
        _isDarkTheme = settingsStore.Theme == "dark";
    }

    public ObservableCollection<NavItem> Pages { get; }

    /// <summary>按页面 VM 切页（托盘菜单等外部入口用）。</summary>
    public void Select(object page)
    {
        var item = Pages.FirstOrDefault(p => ReferenceEquals(p.Page, page));
        if (item is not null) SelectedPage = item;
    }

    [ObservableProperty]
    private NavItem _selectedPage;

    public DashboardViewModel Dashboard { get; }

    public NotificationCenter Notifications { get; }

    [ObservableProperty]
    private bool _isDarkTheme;

    public string ThemeToggleText => IsDarkTheme ? "切换到浅色" : "切换到深色";

    partial void OnIsDarkThemeChanged(bool value)
    {
        var theme = value ? "dark" : "light";
        _settings.Theme = theme;
        _settings.Save();
        ApplyTheme(theme);
        OnPropertyChanged(nameof(ThemeToggleText));
    }

    /// <summary>应用主题（浅 / 深），窗口创建前也要能调。</summary>
    public static void ApplyTheme(string theme)
    {
        if (Application.Current is null) return;
        Application.Current.RequestedThemeVariant = theme == "dark" ? ThemeVariant.Dark : ThemeVariant.Light;
    }

    [RelayCommand]
    private void ToggleTheme() => IsDarkTheme = !IsDarkTheme;

    [RelayCommand]
    private void OpenRepo() => Ui.OpenUrl("https://github.com/lytree/fenbi");
}
