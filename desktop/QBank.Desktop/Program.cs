using System.Net;
using System.Net.Sockets;
using QBank.Web;
using Wails.Net.Application.Hosting;
using Wails.Net.Application.Options;

// 桌面端 = Wails.Net 套壳 + 内嵌 QBank.Web 本地服务：
// Web 前端直接加载到 WebView，接口与数据都在本机（SQLite），无需额外启动服务端。
var dataDir = Path.Combine(
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QBank");
Directory.CreateDirectory(dataDir);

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

var builder = DesktopApplicationBuilder.CreateBuilder(args);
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
app.Options.OnAfterStart = () =>
{
    app.CreateWebviewWindow(new WebviewWindowOptions
    {
        Name = "main",
        Title = "题库学习端",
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
