using System.Collections.ObjectModel;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

namespace QBank.Admin.Services;

/// <summary>一条窗口内浮层通知（右下角 toast）。</summary>
public sealed class Toast
{
    public Toast(string title, string body, string level)
    {
        Title = title;
        Body = body;
        Level = level;
        ExpiresAt = DateTimeOffset.Now.AddSeconds(level == "error" ? 9 : 6);
    }

    public string Title { get; }

    public string Body { get; }

    /// <summary>info / success / warning / error。</summary>
    public string Level { get; }

    public DateTimeOffset ExpiresAt { get; }

    public bool IsInfo => Level == "info";

    public bool IsSuccess => Level == "success";

    public bool IsWarning => Level == "warning";

    public bool IsError => Level == "error";
}

/// <summary>
/// 窗口内通知中心。托盘提示是原生对象、窗口隐藏时看不见，所以关键事件同时发一条
/// 浮层通知；过一会儿自动消失，也可以手动关掉。
/// </summary>
public sealed partial class NotificationCenter : ObservableObject
{
    private readonly DispatcherTimer _prune;

    public NotificationCenter()
    {
        _prune = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _prune.Tick += (_, _) => Prune();
        _prune.Start();
    }

    public ObservableCollection<Toast> Items { get; } = [];

    /// <summary>发一条通知；可在任意线程调用。</summary>
    public void Notify(string title, string body, string level = "info")
    {
        var toast = new Toast(title, body, level);
        if (Dispatcher.UIThread.CheckAccess()) Items.Add(toast);
        else Dispatcher.UIThread.Post(() => Items.Add(toast));
    }

    public void Success(string title, string body) => Notify(title, body, "success");

    public void Warn(string title, string body) => Notify(title, body, "warning");

    public void Error(string title, string body) => Notify(title, body, "error");

    [RelayCommand]
    private void Dismiss(Toast? toast)
    {
        if (toast is not null) Items.Remove(toast);
    }

    private void Prune()
    {
        var now = DateTimeOffset.Now;
        for (var i = Items.Count - 1; i >= 0; i--)
        {
            if (Items[i].ExpiresAt <= now) Items.RemoveAt(i);
        }
    }
}
