using System.Net;
using System.Net.Sockets;
using QBank.Web;
using QBank.Desktop;
using Wails.Net.Application.Hosting;
using Wails.Net.Application.Options;

if(args.Contains("--study-center")) throw new ArgumentException("桌面端只使用内嵌学习服务");

// 桌面端 = Wails.Net 套壳 + 内嵌 QBank.Web 本地服务：
// Web 前端直接加载到 WebView，接口与数据都在本机（SQLite），无需额外启动服务端。
var dataDir = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QBank");
var qaHidden = args is ["--desktop-data-dir", _, "--qa-hidden"];
var isolated = qaHidden || args is ["--desktop-data-dir", _];
if (isolated)
    dataDir = Path.GetFullPath(args[1]); // 显式隔离运行（例如旧库升级验收）。
Directory.CreateDirectory(dataDir);

// WebView2 chooses its profile during native host creation; Wails' post-Build
// options below alone are too late on some Windows runtimes. Explicit isolated
// runs must not reuse the default user's browser session, even on the same port.
if (isolated && OperatingSystem.IsWindows())
{
    var profile = Path.Combine(dataDir, "local-webview-profile");
    Directory.CreateDirectory(profile);
    Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", profile, EnvironmentVariableTarget.Process);
}

var assetsDir = Path.Combine(AppContext.BaseDirectory, "web-dist");
// 优先固定端口：浏览器 localStorage 按 origin 隔离，端口变化会导致每次都要重新登录。
var baseUrl = $"http://127.0.0.1:{PickPort()}";


var webApp = WebClientApp.Build(Array.Empty<string>(), new Dictionary<string, string?>
{
    ["Urls"] = baseUrl,
    ["Db:Path"] = Path.Combine(dataDir, "web-desktop.sqlite"),
    ["Files:Path"] = Path.Combine(dataDir, "media"),
    ["Web:Assets"] = assetsDir,
    ["QBANK_ADMIN_ID"] = "local",
    ["QBANK_ADMIN_PASSWORD"] = "local",
});

await webApp.StartAsync();

var builder = DesktopApplicationBuilder.CreateBuilder(isolated ? Array.Empty<string>() : args);
builder.Configure(options =>
{
    options.ApplicationName = "QBank Desktop";
    options.Assets.RootPath = assetsDir;
    options.Assets.DefaultDocument = "index.html";
    options.Assets.EnableSpaFallback = true;
});
builder.UseAutoPlatform();

var desktopApp = builder.Build();
var app = desktopApp.Application;
// 允许本机 runtime 的来源仅为此内嵌服务。与编辑服务之间通过文件转移学习数据。
app.Options.AllowedUrls = new Wails.Net.Application.Security.UrlWhitelist();
app.Options.AllowedUrls.Add(baseUrl);
app.Options.AllowedUrls.Add(baseUrl + "/*");
if (isolated && OperatingSystem.IsWindows())
{
    app.Options.Windows ??= new WindowsOptions();
    app.Options.Windows.WebviewUserDataPath = Path.Combine(dataDir, "local-webview-profile");
}
app.Options.OnAfterStart = () =>
{
    app.CreateWebviewWindow(new WebviewWindowOptions
    {
        Name = "main",
        Title = "题库学习端",
        Hidden = qaHidden,
        Width = 1440,
        Height = 900,
        MinWidth = 1024,
        MinHeight = 720,
        URL = baseUrl + "/client/",
    });
};
app.Options.PostShutdown = () => webApp.StopAsync().GetAwaiter().GetResult();

await desktopApp.RunAsync();

static int PickPort()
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
            // 端口被占用，换下一个
        }
    }
    throw new InvalidOperationException("8790-8799 端口都被占用，无法启动本地服务");
}
