using System.Diagnostics;
using Avalonia.Controls;
using Avalonia.Input.Platform;
using Avalonia.Platform.Storage;

namespace QBank.Admin.Services;

/// <summary>界面与系统交互的小工具（剪贴板、浏览器、文件管理器、文件选择）。</summary>
public static class Ui
{
    /// <summary>主窗口（由 App 在创建后赋值），剪贴板等需要 TopLevel 的能力走它。</summary>
    public static Window? MainWindow { get; set; }

    /// <summary>打开系统文件选择器；取消或拿不到本地路径时返回空列表。</summary>
    public static async Task<IReadOnlyList<string>> PickFilesAsync(bool allowMultiple = true)
    {
        var window = MainWindow;
        if (window?.StorageProvider is null) return [];

        var filter = new FilePickerFileType("题库文件 / 试卷包 / 图片")
        {
            Patterns =
            [
                "*.xlsx", "*.docx", "*.csv", "*.tsv", "*.txt", "*.zip", "*.json",
                "*.png", "*.jpg", "*.jpeg", "*.gif", "*.webp", "*.bmp", "*.heic", "*.svg",
            ],
        };

        var files = await window.StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions
        {
            Title = "选择要导入的文件",
            AllowMultiple = allowMultiple,
            FileTypeFilter = [filter],
        });

        return files
            .Select(file => file.TryGetLocalPath())
            .Where(path => !string.IsNullOrWhiteSpace(path))
            .Cast<string>()
            .ToList();
    }

    /// <summary>复制文本到剪贴板；没有窗口或剪贴板不可用时返回 false。</summary>
    public static async Task<bool> CopyAsync(string text)
    {
        if (string.IsNullOrEmpty(text)) return false;
        var clipboard = MainWindow?.Clipboard;
        if (clipboard is null) return false;
        try
        {
            await clipboard.SetTextAsync(text);
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>用系统默认浏览器打开网址。</summary>
    public static bool OpenUrl(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>在文件管理器里打开目录（不存在时只提示，不创建）。</summary>
    public static bool OpenFolder(string path)
    {
        try
        {
            if (!Directory.Exists(path)) return false;
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>在文件管理器里定位到某个文件（Windows 用 explorer /select）。</summary>
    public static bool RevealFile(string path)
    {
        try
        {
            if (!File.Exists(path)) return false;
            if (OperatingSystem.IsWindows())
            {
                Process.Start(new ProcessStartInfo("explorer", $"/select,\"{path}\"") { UseShellExecute = true });
            }
            else
            {
                OpenFolder(Path.GetDirectoryName(path) ?? ".");
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>把窗口切到前台（单实例提示、托盘恢复时用）。</summary>
    public static void ActivateMainWindow()
    {
        var win = MainWindow;
        if (win is null) return;
        if (!win.IsVisible) win.Show();
        if (win.WindowState == WindowState.Minimized) win.WindowState = WindowState.Normal;
        win.Activate();
    }
}
