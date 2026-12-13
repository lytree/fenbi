using AwAUI.Controls;
using AwAUI.Platform;
using AwAUI.UI;
using AwAUI.WebView;
using Button = AwAUI.Controls.Button;
using WebViewControl = AwAUI.WebView.WebView;

namespace QBank.Desktop.AwAui;

/// <summary>
/// 最小混合外壳：顶部原生工具条 + 填满窗口的现有 Vue 学习端 + 底部状态条。
/// 这里刻意不实现业务 UI，只验证 WebView、生命周期与本地服务协作。
/// </summary>
public sealed class ShellView : Component
{
    private readonly WebViewController _controller;
    private readonly State<string> _status = new("正在加载本地学习端…");

    public ShellView()
    {
        var options = new WebViewCreationOptions
        {
            // 允许 WebView2 DevTools。网页获得焦点时 F12 由 WebView2 直接处理；
            // 原生工具条获得焦点时，由下面的 PreviewKeyDown 转发打开。
            EnableDevTools = true,
        };
        options.AllowedMessageOrigins.Add(ShellEnvironment.BaseUrl);

        _controller = new WebViewController(options);
        _controller.StateChanged += e =>
            Console.WriteLine($"[poc] WebView 状态：{e.PreviousState} -> {e.CurrentState}");
        _controller.InitializationFailed += e =>
            Console.WriteLine($"[poc] WebView 初始化失败：reason={e.Reason} / {e.Exception}");
        _controller.NavigationCompleted += e =>
        {
            Console.WriteLine(e.IsSuccess
                ? $"[poc] 页面加载成功：{e.Uri}"
                : $"[poc] 页面加载失败：{e.Uri} / {e.ErrorMessage}");
            _status.Value = e.IsSuccess
                ? $"已加载：{e.Uri}"
                : $"加载失败：{e.ErrorMessage}";
        };
    }

    protected override void OnMount()
    {
        if (Root is not null)
            Root.Input.PreviewKeyDown += OnPreviewKeyDown;
    }

    protected override void OnUnmount()
    {
        if (Root is not null)
            Root.Input.PreviewKeyDown -= OnPreviewKeyDown;
        _controller.Dispose();
    }

    private void OnPreviewKeyDown(KeyEvent e)
    {
        if (e.PhysicalKey != PhysicalKey.F12 || e.Type != "keydown" || e.IsRepeat)
            return;

        e.PreventDefault();
        _controller.OpenDevTools();
    }

    protected override Node Build()
    {
        var toolbar = new Div
        {
            Style = "display: flex; flex-direction: row; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--aw-border); background-color: var(--aw-surface);",
            Children =
            [
                new Button { OnClick = _ => _controller.GoBack(), Children = [new Text("后退")] },
                new Button { OnClick = _ => _controller.GoForward(), Children = [new Text("前进")] },
                new Button { OnClick = _ => _controller.Reload(), Children = [new Text("刷新")] },
                new Button
                {
                    OnClick = _ => _controller.OpenDevTools(),
                    Children = [new Text("网页 DevTools")],
                },
                new Text("AwAUI WebView PoC · 前端与本地接口保持不变")
                {
                    Style = "margin-left: 8px; font-size: 12px; color: var(--aw-text-muted);",
                },
            ],
        };

        var webView = new WebViewControl
        {
            Controller = _controller,
            Source = new Uri(ShellEnvironment.BaseUrl + "/client/"),
            // 原生 Portal 菜单/弹窗覆盖 WebView 时自动冻结快照，规避 airspace 问题。
            AutoFreezeOnOverlay = true,
            Style = "flex: 1; width: 100%; min-height: 0;",
        };

        var statusBar = new Div
        {
            Style = "display: flex; flex-direction: row; align-items: center; padding: 5px 12px; border-top: 1px solid var(--aw-border); background-color: var(--aw-surface); font-size: 12px; color: var(--aw-text-muted);",
            Children = [new Text(_status.Value)],
        };

        return new Div
        {
            Style = "width: 100%; height: 100%; display: flex; flex-direction: column; background-color: var(--aw-bg); color: var(--aw-text);",
            Children =
            [
                toolbar,
                webView,
                statusBar,
            ],
        };
    }
}
