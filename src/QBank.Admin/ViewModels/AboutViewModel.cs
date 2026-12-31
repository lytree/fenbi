using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>
/// 关于页：版本、运行环境、各路径、快捷入口。
/// 「复制诊断信息」是给排障用的：用户把这一段贴出来，就能判断是没找到服务端、
/// 端口不对还是渲染资产缺失，不用来回问。
/// </summary>
public sealed partial class AboutViewModel : ObservableObject
{
    private readonly AdminSettings _settings;
    private readonly ServerHost _host;
    private readonly NotificationCenter _toast;

    public AboutViewModel(AdminSettings settings, ServerHost host, NotificationCenter toast)
    {
        _settings = settings;
        _host = host;
        _toast = toast;

        var version = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.0.0";
        VersionText = "v" + version;
        RuntimeText = $".NET {Environment.Version} · {RuntimeInformation.OSDescription} · {RuntimeInformation.ProcessArchitecture}";
        SettingsPath = AdminSettings.FilePath;
        DataDir = host.ResolveDataDir();
        ServerPath = host.ResolveServerPath() ?? "未找到 QBank.Server";
    }

    public string VersionText { get; }

    public string RuntimeText { get; }

    public string SettingsPath { get; }

    public string DataDir { get; }

    public string ServerPath { get; }

    public string Endpoint => _settings.BaseUrl;

    [RelayCommand]
    private void OpenRepo() => Ui.OpenUrl("https://github.com/lytree/fenbi");

    [RelayCommand]
    private void OpenReleases() => Ui.OpenUrl("https://github.com/lytree/fenbi/releases");

    [RelayCommand]
    private void OpenLicense() => Ui.OpenUrl("https://github.com/lytree/fenbi/blob/HEAD/LICENSE");

    [RelayCommand]
    private void OpenDocs() => Ui.OpenUrl("https://github.com/lytree/fenbi/tree/main/docs");

    [RelayCommand]
    private void OpenSettingsFolder()
    {
        var dir = Path.GetDirectoryName(AdminSettings.FilePath) ?? "";
        if (!Ui.OpenFolder(dir)) _toast.Warn("打不开设置目录", dir);
    }

    [RelayCommand]
    private async Task CopyDiagnosticsAsync()
    {
        var sb = new StringBuilder();
        sb.AppendLine("QBank 管理端诊断信息");
        sb.AppendLine($"版本：{VersionText}");
        sb.AppendLine($"运行时：{RuntimeText}");
        sb.AppendLine($"连接方式：{(_settings.IsLocal ? "本地托管" : "远程连接")}");
        sb.AppendLine($"服务地址：{_settings.BaseUrl}");
        sb.AppendLine($"服务端进程：{ServerPath}");
        sb.AppendLine($"数据目录：{DataDir}");
        sb.AppendLine($"设置文件：{SettingsPath}");
        sb.AppendLine($"服务端状态：{_host.Status}");

        if (await Ui.CopyAsync(sb.ToString()))
            _toast.Success("诊断信息已复制", "可以直接贴到 issue 里。");
        else
            _toast.Warn("复制失败", "剪贴板不可用。");
    }
}
