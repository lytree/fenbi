using System.Net;
using System.Net.Sockets;
using AwAUI;
using AwAUI.Desktop;
using AwAUI.Platform;
using AwAUI.Themes.Fluent;
using AwAUI.UI;
using AwAUI.WebView;
using AwAUI.WebView.Desktop;
using AwAUI.WebView.Win32;
using QBank.Web;

namespace QBank.Desktop.AwAui;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        // PoC 使用独立数据目录，避免与正在运行的旧壳同时写同一个 SQLite。
        var dataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "QBank", "awaui-poc");
        Directory.CreateDirectory(dataDir);

        var assetsDir = Path.Combine(AppContext.BaseDirectory, "web-dist");
        if (!File.Exists(Path.Combine(assetsDir, "client.html")))
        {
            throw new FileNotFoundException(
                "缺少前端产物 web-dist/client.html。请先构建 frontend，并把 WEB_OUT_DIR 指向 src/QBank.Desktop/web-dist。",
                Path.Combine(assetsDir, "client.html"));
        }

        // 与旧壳相同：固定优先端口，减少 origin 漂移导致的 localStorage 失效。
        var baseUrl = $"http://127.0.0.1:{PickPort()}";
        ShellEnvironment.BaseUrl = baseUrl;

        var webApp = WebClientApp.Build(Array.Empty<string>(), new Dictionary<string, string?>
        {
            ["Urls"] = baseUrl,
            ["Db:Path"] = Path.Combine(dataDir, "web-desktop.sqlite"),
            ["Files:Path"] = Path.Combine(dataDir, "media"),
            ["Web:Assets"] = assetsDir,
            ["QBANK_ADMIN_ID"] = "local",
            ["QBANK_ADMIN_PASSWORD"] = "local",
        });

        // 必须是同步启动：Main 带 STAThread，async Main 会让 WebView2 的 COM 环境变成 MTA
        // （CreateWebView2Environment 返回 0x80010106）。
        webApp.StartAsync().GetAwaiter().GetResult();
        try
        {
            return AwAppBuilder.Create()
                .UsePlatformDetect()
                // 0.2.9 的 AwAUI.WebView.Desktop NuGet 包内置的是 Linux 绑定，
                // Windows 必须显式指定 Win32 后端（或在 UseWebView 前 DesktopWebView.Register）。
                .UseWebView(options => options.CustomBackend = new Win32WebViewBackend())
                .UseGpuRenderer(preferGpu: !args.Contains("--software"))
                .UseDefaultTextEngine()
                .ConfigureHost(host => host.UseFluentTheme())
                .Run<ShellApplication>(args);
        }
        finally
        {
            webApp.StopAsync().GetAwaiter().GetResult();
            webApp.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
    }

    private static int PickPort()
    {
        for (var port = 8790; port < 8800; port++)
        {
            try
            {
                var listener = new TcpListener(IPAddress.Loopback, port);
                listener.Start();
                listener.Stop();
                return port;
            }
            catch (SocketException)
            {
                // 端口被占用，换下一个。
            }
        }

        throw new InvalidOperationException("8790-8799 端口都被占用，无法启动本地服务");
    }
}

internal static class ShellEnvironment
{
    public static string BaseUrl { get; set; } = "";
}

public sealed class ShellApplication : Application
{
    public override void OnFrameworkInitializationCompleted()
    {
        if (Lifetime is not DesktopApplicationLifetime desktop)
            return;

        desktop.MainWindow = new Window(new WindowOptions
        {
            Title = "题库学习端 · AwAUI WebView PoC",
            Size = new Size(1440, 900),
        })
        {
            Content = new ShellView(),
        };
    }
}
