using System.Collections.ObjectModel;
using System.Text;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using QBank.Admin.Services;

namespace QBank.Admin.ViewModels;

/// <summary>
/// 日志页：服务端子进程的 stdout/stderr 与管理端自身事件都在这里。
/// 级别 / 关键字过滤只影响显示，缓冲区保留全量，切回「全部」不会丢历史。
///
/// <para>
/// 两条内存纪律：
/// <list type="number">
/// <item>缓冲容量与服务端日志总线同一量级（几百条，不是几千条）；</item>
/// <item>页面不可见时<b>不往 UI 线程抛任务</b>：服务端一行日志就是一次
///       <c>Dispatcher.Post</c>，后台常驻几小时纯属白烧 UI 线程调度，
///       所以不可见期间只落进带锁的待处理队列，切回来时一次性灌进列表。</item>
/// </list>
/// </para>
/// </summary>
public sealed partial class LogsViewModel : ObservableObject
{
    private const int BufferCapacity = 500;

    private readonly LogBus _log;
    private readonly NotificationCenter _toast;
    private readonly List<LogEvent> _all = [];

    /// <summary>页面不可见期间攒下的日志；后台线程写、UI 线程读，故加锁。</summary>
    private readonly List<LogEvent> _pending = [];
    private readonly Lock _pendingGate = new();

    /// <summary>日志页是否挂在可视树上（由视图的 Attached / Detached 维护）。</summary>
    private bool _active;

    public LogsViewModel(LogBus log, NotificationCenter toast)
    {
        _log = log;
        _toast = toast;

        foreach (var evt in log.Snapshot().TakeLast(BufferCapacity)) _all.Add(evt);
        Rebuild();

        _log.OnEvent += OnLogEvent;
    }

    public ObservableCollection<LogEvent> Rows { get; } = [];

    /// <summary>级别过滤项，第一项为「全部」。</summary>
    public string[] LevelOptions { get; } = ["全部", LogLevels.Trace, LogLevels.Debug, LogLevels.Info, LogLevels.Warn, LogLevels.Error, LogLevels.Critical];

    [ObservableProperty]
    private string _selectedLevel = "全部";

    [ObservableProperty]
    private string _keyword = "";

    /// <summary>跟着新日志滚到底部。</summary>
    [ObservableProperty]
    private bool _autoScroll = true;

    [ObservableProperty]
    private string _summary = "";

    /// <summary>有新行且开了自动滚动时触发，由视图滚到底（视图层才有 ScrollViewer）。</summary>
    public event Action? ScrollToEndRequested;

    partial void OnSelectedLevelChanged(string value) => Rebuild();

    partial void OnKeywordChanged(string value) => Rebuild();

    /// <summary>视图挂上 / 摘下时调用：挂上补历史，摘下改为攒队列。</summary>
    public void SetActive(bool active)
    {
        if (_active == active) return;
        _active = active;
        if (active) Dispatcher.UIThread.Post(DrainPending);
    }

    private void OnLogEvent(LogEvent evt)
    {
        if (!_active)
        {
            // 页面不可见：只入队，不碰 UI 线程
            lock (_pendingGate)
            {
                _pending.Add(evt);
                if (_pending.Count > BufferCapacity)
                    _pending.RemoveRange(0, _pending.Count - BufferCapacity);
            }
            return;
        }

        Dispatcher.UIThread.Post(() => Append(evt));
    }

    private void DrainPending()
    {
        if (!_active) return;

        LogEvent[] batch;
        lock (_pendingGate)
        {
            if (_pending.Count == 0) return;
            batch = [.. _pending];
            _pending.Clear();
        }
        foreach (var evt in batch) Append(evt);
    }

    private void Append(LogEvent evt)
    {
        _all.Add(evt);
        while (_all.Count > BufferCapacity)
        {
            var evicted = _all[0];
            _all.RemoveAt(0);
            Rows.Remove(evicted);
        }

        if (Matches(evt))
        {
            Rows.Add(evt);
            while (Rows.Count > BufferCapacity) Rows.RemoveAt(0);
            UpdateSummary();
            if (AutoScroll) ScrollToEndRequested?.Invoke();
        }
        else
        {
            UpdateSummary();
        }
    }

    private bool Matches(LogEvent evt)
    {
        if (SelectedLevel != "全部" && !string.Equals(evt.Level, SelectedLevel, StringComparison.OrdinalIgnoreCase))
            return false;
        if (string.IsNullOrWhiteSpace(Keyword)) return true;
        return evt.Message.Contains(Keyword, StringComparison.OrdinalIgnoreCase)
               || evt.Source.Contains(Keyword, StringComparison.OrdinalIgnoreCase)
               || evt.Metadata.Contains(Keyword, StringComparison.OrdinalIgnoreCase);
    }

    private void Rebuild()
    {
        Rows.Clear();
        foreach (var evt in _all.Where(Matches)) Rows.Add(evt);
        UpdateSummary();
        if (AutoScroll) ScrollToEndRequested?.Invoke();
    }

    private void UpdateSummary()
    {
        var shown = Rows.Count;
        var total = _all.Count;
        Summary = shown == total ? $"共 {total} 条" : $"显示 {shown} / 共 {total} 条";
    }

    [RelayCommand]
    private void Clear()
    {
        lock (_pendingGate) _pending.Clear();
        _all.Clear();
        Rows.Clear();
        UpdateSummary();
        _toast.Notify("日志已清空", "只清空了界面缓冲区，服务端自己的日志文件不受影响。");
    }

    [RelayCommand]
    private async Task CopyAllAsync()
    {
        var text = new StringBuilder();
        foreach (var evt in Rows) text.AppendLine(evt.ToString());
        var ok = await Ui.CopyAsync(text.ToString());
        if (ok) _toast.Success("已复制", $"{Rows.Count} 条日志已进剪贴板。");
        else _toast.Warn("复制失败", "剪贴板不可用。");
    }

    /// <summary>导出到临时目录并定位文件：管理端不引入保存对话框，路径直接告诉用户。</summary>
    [RelayCommand]
    private void Export()
    {
        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "qbank-admin");
            Directory.CreateDirectory(dir);
            var file = Path.Combine(dir, $"qbank-admin-log-{DateTime.Now:yyyyMMdd-HHmmss}.jsonl");
            var text = new StringBuilder();
            foreach (var evt in Rows) text.AppendLine(evt.ToJson());
            File.WriteAllText(file, text.ToString());
            Ui.RevealFile(file);
            _toast.Success("日志已导出", file);
        }
        catch (Exception ex)
        {
            _toast.Error("导出失败", ex.Message);
        }
    }
}
