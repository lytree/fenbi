#if WINDOWS
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Drawing;
using System.Windows.Forms;

namespace QBank.Desktop;

/// <summary>中心学习页使用独立的 WebView2 控件和 profile，不加载 Wails 或本机脚本桥。</summary>
internal sealed class CenterStudyWindow : Form
{
    private readonly Uri _origin;
    private readonly string _profile;
    private readonly Func<CoreWebView2, Task>? _beforeNavigation;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private readonly Label _status = new() { AutoSize = true, Padding = new Padding(8, 8, 8, 0) };
    private readonly Button _retry = new() { Text = "重连", AutoSize = true };
    private bool _ready;
    private bool _certificateRejected;

    internal CoreWebView2? Browser => _ready ? _web.CoreWebView2 : null;
    internal bool CertificateRejected => _certificateRejected;
    internal bool LastNavigationSucceeded { get; private set; }
    internal CoreWebView2WebErrorStatus? LastNavigationError { get; private set; }

    public CenterStudyWindow(Uri origin, string profile, Func<CoreWebView2, Task>? beforeNavigation = null)
    {
        _origin = origin;
        _profile = profile;
        _beforeNavigation = beforeNavigation;
        Text = $"中心学习空间 · {origin.Authority}";
        Width = 1440;
        Height = 900;
        MinimumSize = new Size(640, 420);
        StartPosition = FormStartPosition.CenterScreen;

        var palette = DesktopPalette.Current;
        BackColor = FromRgb(palette.Canvas);
        ForeColor = FromRgb(palette.Text);
        _web.DefaultBackgroundColor = FromRgb(palette.Surface);
        _status.ForeColor = FromRgb(palette.Muted);
        var bar = new FlowLayoutPanel
        {
            Dock = DockStyle.Top, Height = 46, WrapContents = false,
            FlowDirection = FlowDirection.LeftToRight,
            BackColor = FromRgb(palette.Canvas), Padding = new Padding(8, 4, 8, 4)
        };
        var back = new Button { Text = "返回本机", AutoSize = true };
        StyleButton(back, palette, false);
        StyleButton(_retry, palette, true);
        back.Click += (_, _) => Close();
        _retry.Click += async (_, _) =>
        {
            if (_ready) _web.CoreWebView2.Navigate(StudySpaceState.ClientUri(_origin).AbsoluteUri);
            else await InitializeAsync();
        };
        bar.Controls.Add(back);
        bar.Controls.Add(_retry);
        bar.Controls.Add(_status);
        Controls.Add(_web);
        Controls.Add(bar);
        _status.Text = "正在打开中心…";
        Shown += async (_, _) => await InitializeAsync();
    }

    private static Color FromRgb(uint rgb) => Color.FromArgb(unchecked((int)(0xFF000000u | rgb)));

    private static void StyleButton(Button button, DesktopPalette palette, bool primary)
    {
        button.FlatStyle = FlatStyle.Flat;
        button.UseVisualStyleBackColor = false;
        button.BackColor = FromRgb(primary ? palette.ButtonPrimary : palette.Surface);
        button.ForeColor = FromRgb(primary ? palette.ButtonForeground : palette.Text);
        button.FlatAppearance.BorderColor = FromRgb(primary ? palette.ButtonOutline : palette.Border);
        button.FlatAppearance.MouseOverBackColor = FromRgb(primary ? palette.ButtonHover : palette.Hover);
        button.FlatAppearance.MouseDownBackColor = FromRgb(primary ? palette.ButtonPressed : palette.Pressed);
        button.Padding = new Padding(6, 2, 6, 2);
    }

    private async Task InitializeAsync()
    {
        _retry.Enabled = false;
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: _profile);
            if (IsDisposed) return;
            await _web.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            var core = _web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = true;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;

            core.NavigationStarting += (_, e) =>
            {
                _certificateRejected = false;
                if (!StudySpaceState.SameOrigin(_origin, e.Uri))
                {
                    e.Cancel = true;
                    _status.Text = "已阻止其他来源的导航。";
                }
            };
            core.FrameNavigationStarting += (_, e) =>
            {
                if (!AllowedResource(e.Uri)) e.Cancel = true;
            };
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (StudySpaceState.SameOrigin(_origin, e.Uri)) core.Navigate(e.Uri);
                else _status.Text = "已阻止其他来源的弹窗。";
            };
            // 即使中心脚本主动 fetch localhost，也不得到达本机服务或其他源。
            // 使用 All 包括 ServiceWorker/SharedWorker 请求，而非只有当前文档。
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) =>
            {
                if (!AllowedResource(e.Request.Uri))
                    e.Response = environment.CreateWebResourceResponse(null, 403, "Forbidden", "Cache-Control: no-store");
            };
            core.PermissionRequested += (_, e) =>
            {
                e.State = CoreWebView2PermissionState.Deny;
                e.SavesInProfile = false;
            };
            core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
            core.ServerCertificateErrorDetected += (_, e) =>
            {
                // 不允许中心绕过系统证书校验。
                _certificateRejected = true;
                e.Action = CoreWebView2ServerCertificateErrorAction.Cancel;
                _status.Text = "中心证书无效，已阻止连接。";
            };
            core.DownloadStarting += (_, e) =>
            {
                if (!StudySpaceState.SameOrigin(_origin, e.DownloadOperation.Uri))
                {
                    e.Cancel = true;
                    _status.Text = "已阻止其他来源的下载。";
                }
                // 保留 WebView2 系统下载流程（用户指定保存位置/取消）；不开放原生文件桥。
            };
            core.NavigationCompleted += (_, e) =>
            {
                LastNavigationSucceeded = e.IsSuccess && e.HttpStatusCode < 400;
                LastNavigationError = e.WebErrorStatus;
                _status.Text = _certificateRejected ? "中心证书无效，已阻止连接。" :
                    e.IsSuccess && e.HttpStatusCode < 400
                    ? $"中心：{_origin.Authority}（独立会话{(_origin.Scheme == "http" ? "，HTTP 未加密" : "")}）"
                    : "中心暂不可访问，请重连或返回本机。已保留中心离线数据。";
            };
            if (_beforeNavigation is not null) await _beforeNavigation(core);
            if (IsDisposed) return;
            _ready = true;
            core.Navigate(StudySpaceState.ClientUri(_origin).AbsoluteUri);
        }
        catch (Exception)
        {
            if (!IsDisposed) _status.Text = "无法启动中心 WebView2，请安装/修复 WebView2 运行时后重连，或返回本机。";
        }
        finally { if (!IsDisposed) _retry.Enabled = true; }
    }

    private bool AllowedResource(string? value) =>
        StudySpaceState.SameOrigin(_origin, value) ||
        value == "about:blank" ||
        // 页面自身内联图片/字体，不打开本地文件或外部协议。
        (value?.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ?? false);

    public static void Run(Uri origin, string profile, bool qaHidden = false)
    {
        var thread = new Thread(() =>
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using var window = new CenterStudyWindow(origin, profile);
            if (qaHidden)
            {
                // 明确隔离的验收模式：不抢用户焦点；依然使用真实 WebView2 和页面。
                window.ShowInTaskbar = false;
                window.StartPosition = FormStartPosition.Manual;
                window.Location = new Point(-20000, -20000);
            }
            Application.Run(window);
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
    }
}
#endif
