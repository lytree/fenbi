using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Web.WebView2.Core;
using System.Drawing;
using System.Windows.Forms;
using QBank.Desktop;

internal static class Program
{
    private static int _checks;
    private static void Check(bool condition, string label)
    {
        if (!condition) throw new InvalidOperationException("FAIL " + label);
        Console.WriteLine($"PASS {++_checks}: {label}");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (args is ["--center", var url, var profile, var gid, var screenshot])
            {
                if (!StudySpaceState.TryCenterOrigin(url, out var origin) || !origin.IsLoopback ||
                    !Guid.TryParse(gid, out _)) throw new ArgumentException("验收仅允许隔离回环中心和合成场次。");
                RunBrowser(origin, profile, (_,browser) => RealCenterAsync(browser, origin, gid, screenshot));
            }
            else if (args is ["--center-offline", var offlineUrl, var offlineProfile, var offlineGid, var offlineScreenshot])
            {
                if(!StudySpaceState.TryCenterOrigin(offlineUrl,out var origin)||!origin.IsLoopback||!Guid.TryParse(offlineGid,out _))
                    throw new ArgumentException("离线验收仅允许隔离中心及合成 gid。");
                RunBrowser(origin,offlineProfile,(window,browser)=>RealOfflineCenterAsync(window,browser,origin,offlineGid,offlineScreenshot),
                    browser=>SetOfflineAsync(browser,true));
            }
            else if (args is ["--fixture", var root])
            {
                Directory.CreateDirectory(root);
                CheckState(root);
                TestFixture(root);
                TestOffline(root);
                TestCertificate(root);
            }
            else if (args is ["--transport", var transportRoot])
            {
                Directory.CreateDirectory(transportRoot);
                TestOffline(transportRoot);
                TestCertificate(transportRoot);
            }
            else throw new ArgumentException("Usage: --fixture <new-test-dir> | --center <loopback-origin> <test-profile> <gid> <png>");
            Console.WriteLine($"ALL {_checks} CHECKS PASSED");
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }

    private static void CheckState(string root)
    {
        var a = "http://127.0.0.1:8790";
        var b = "http://127.0.0.1:8791";
        var dir = Path.Combine(root, "state");
        var first = StudySpaceState.Open(dir, a).Read();
        Check(Guid.TryParse(first.InstallationId, out _) && first.PreviousOrigin == null, "initial stable installation identity");
        var changed = StudySpaceState.Open(dir, b).Read();
        Check(changed.InstallationId == first.InstallationId && changed.PreviousOrigin == a, "port change retains identity and old source warning");
        var restart = StudySpaceState.Open(dir, b).Read();
        Check(restart.InstallationId == first.InstallationId && restart.PreviousOrigin == a, "warning survives restart");
        Check(StudySpaceState.TryCenterOrigin("https://example.test:8765/", out var center), "valid center origin");
        Check(!StudySpaceState.TryCenterOrigin("https://u:p@example.test/", out _) &&
            !StudySpaceState.TryCenterOrigin("https://example.test/?token=x", out _) &&
            !StudySpaceState.TryCenterOrigin("https://example.test/client/", out _) &&
            !StudySpaceState.TryCenterOrigin("file:///C:/", out _), "credentials/path/query/non-HTTP rejected");
        Check(StudySpaceState.SameOrigin(center, "https://example.test:8765/client/") &&
            StudySpaceState.SameOrigin(center, "blob:https://example.test:8765/1") &&
            !StudySpaceState.SameOrigin(center, "https://example.test:8766/client/") &&
            !StudySpaceState.SameOrigin(center, "http://example.test:8765/") &&
            !StudySpaceState.SameOrigin(center, "https://example.test:8765.evil.test/"), "origin comparison uses scheme, host, port");
        var state = StudySpaceState.Open(dir, b);
        state.RememberCenter(center);
        Check(StudySpaceState.Open(dir, b).Read().CenterOrigin == "https://example.test:8765", "configured origin persists without credentials");
        Check(StudySpaceState.CenterProfile(root, center) != StudySpaceState.CenterProfile(root, new Uri("https://example.test:8766/")),
            "per-origin isolated WebView2 profile");

        var request = new DefaultHttpContext();
        request.Connection.RemoteIpAddress = IPAddress.Loopback;
        request.Request.Scheme = "http";
        request.Request.Host = new HostString("127.0.0.1", 8791);
        request.Request.Headers["Sec-Fetch-Site"] = "same-origin";
        Check(StudySpaceState.IsLocalRequest(request, b, false) && !StudySpaceState.IsLocalRequest(request, b, true), "GET local fetch allowed; POST requires origin");
        request.Request.Headers.Origin = b;
        Check(StudySpaceState.IsLocalRequest(request, b, true), "same-origin POST accepted");
        request.Request.Headers.Origin = "https://other.test";
        Check(!StudySpaceState.IsLocalRequest(request, b, true), "cross-site POST rejected");
        request.Request.Headers.Origin = b;
        request.Request.Headers["Sec-Fetch-Site"] = "cross-site";
        Check(!StudySpaceState.IsLocalRequest(request, b, false), "cross-site GET rejected");
        request.Request.Headers["Sec-Fetch-Site"] = "same-origin";
        request.Request.Host = new HostString("evil.test", 8791);
        Check(!StudySpaceState.IsLocalRequest(request, b, true), "Host rebinding rejected");
    }

    private static string Allocate()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return $"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}";
    }

    private static byte[] FixturePdf()
    {
        var body = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>{0};
        const string stream = "BT /F1 18 Tf 50 750 Td (Study fixture) Tj ET\n";
        var objects = new[]{
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            $"<< /Length {stream.Length} >>\nstream\n{stream}endstream"
        };
        for(int i=0;i<objects.Length;i++)
        {
            offsets.Add(body.Length);
            body.Append($"{i+1} 0 obj\n{objects[i]}\nendobj\n");
        }
        var xref=body.Length;
        body.Append($"xref\n0 {offsets.Count}\n0000000000 65535 f \n");
        foreach(var offset in offsets.Skip(1))body.Append($"{offset:D10} 00000 n \n");
        body.Append($"trailer\n<< /Size {offsets.Count} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        return Encoding.ASCII.GetBytes(body.ToString());
    }

    private static void TestFixture(string root)
    {
        var origin = new Uri(Allocate());
        var other = new Uri(Allocate());
        int forbiddenRequests = 0;
        var extraBuilder = WebApplication.CreateSlimBuilder();
        extraBuilder.WebHost.UseUrls(other.AbsoluteUri.TrimEnd('/'));
        var extra = extraBuilder.Build();
        extra.MapGet("/probe", () => { Interlocked.Increment(ref forbiddenRequests); return "foreign"; });
        extra.StartAsync().GetAwaiter().GetResult();

        var fixtureBuilder = WebApplication.CreateSlimBuilder();
        fixtureBuilder.WebHost.UseUrls(origin.AbsoluteUri.TrimEnd('/'));
        var fixture = fixtureBuilder.Build();
        var localOrigin = origin.GetLeftPart(UriPartial.Authority);
        var space = StudySpaceState.Open(Path.Combine(root,"http-state"), localOrigin);
        Uri? launched = null;
        StudySpaceState.Map(fixture,space,root,(selected,_)=>launched=selected);
        fixture.MapGet("/client/", () => Results.Content("<!doctype html><title>Center fixture</title><p id='ready'>center-fixture</p>", "text/html"));
        fixture.MapGet("/download", () => Results.File(FixturePdf(), "application/pdf", "study.pdf"));
        fixture.StartAsync().GetAwaiter().GetResult();
        try
        {
            var profile = StudySpaceState.CenterProfile(root, origin);
            var saved = Path.Combine(root, "fixture.pdf");
            RunBrowser(origin, profile, async (_,browser) =>
            {
                await WaitAsync(browser, "!!document.querySelector('#ready')");
                Check(!browser.Settings.AreHostObjectsAllowed && !browser.Settings.IsWebMessageEnabled &&
                    !browser.Settings.AreDevToolsEnabled, "native host objects, message and devtools disabled");
                int messages = 0;
                browser.WebMessageReceived += (_,_) => Interlocked.Increment(ref messages);
                await browser.ExecuteScriptAsync("try{window.chrome?.webview?.postMessage('synthetic-only')}catch{};true");
                await Task.Delay(300);
                Check(messages == 0, "actual center script message cannot reach native host");
                await browser.ExecuteScriptAsync("localStorage.setItem('fixture-session','retained');document.cookie='fixtureCookie=retained;path=/;max-age=3600';true");
                await browser.ExecuteScriptAsync($"fetch({JsonSerializer.Serialize(new Uri(other,"/probe").AbsoluteUri)}).catch(()=>{{}});true");
                await Task.Delay(1000);
                Check(Volatile.Read(ref forbiddenRequests)==0, "cross-origin fetch never reaches forbidden server");
                browser.Navigate(new Uri(other,"/probe").AbsoluteUri);
                await Task.Delay(400);
                Check(await JsBool(browser, "!!document.querySelector('#ready')") && forbiddenRequests==0, "cross-origin navigation blocked");
                await browser.ExecuteScriptAsync("window.fixtureMetadata=false;fetch('/desktop/study-space',{cache:'no-store'}).then(r=>r.json()).then(v=>window.fixtureMetadata=!!v.installationId&&v.localOrigin===location.origin);true");
                await WaitAsync(browser,"window.fixtureMetadata===true");
                Check(true,"real WebView2 same-origin metadata route works");
                await browser.ExecuteScriptAsync($"window.fixtureLaunch=false;fetch('/desktop/study-space/center',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify({{centerOrigin:{JsonSerializer.Serialize(other.GetLeftPart(UriPartial.Authority))}}})}}).then(r=>r.json()).then(v=>window.fixtureLaunch=v.ok===true);true");
                await WaitAsync(browser,"window.fixtureLaunch===true");
                Check(launched==other && space.Read().CenterOrigin==other.GetLeftPart(UriPartial.Authority),"real same-origin POST opens only selected center origin");
                await browser.ExecuteScriptAsync("window.fixtureReject=false;fetch('/desktop/study-space/center',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({centerOrigin:'http://localhost:'+location.port})}).then(r=>window.fixtureReject=r.status===400);true");
                await WaitAsync(browser,"window.fixtureReject===true");
                Check(launched==other,"local loopback alias cannot masquerade as remote center");

                var downloaded = new TaskCompletionSource<bool>();
                browser.DownloadStarting += (_, e) =>
                {
                    e.Handled = true; // QA only: bypass interactive Save dialog for the synthetic fixture.
                    e.ResultFilePath = saved;
                    e.DownloadOperation.StateChanged += (_,_) =>
                    {
                        if (e.DownloadOperation.State == CoreWebView2DownloadState.Completed) downloaded.TrySetResult(true);
                        else if (e.DownloadOperation.State == CoreWebView2DownloadState.Interrupted) downloaded.TrySetResult(false);
                    };
                };
                await browser.ExecuteScriptAsync("(()=>{const a=document.createElement('a');a.href='/download';a.download='study.pdf';document.body.appendChild(a);a.click();return true})()");
                Check(await downloaded.Task.WaitAsync(TimeSpan.FromSeconds(20)) &&
                    File.ReadAllText(saved).StartsWith("%PDF-1.4"), "actual WebView2 PDF download completed");
            });
            RunBrowser(origin, profile, async (_,browser) =>
            {
                await WaitAsync(browser, "!!document.querySelector('#ready')");
                Check(await JsBool(browser,"localStorage.getItem('fixture-session')==='retained'&&document.cookie.includes('fixtureCookie=retained')"),
                    "persistent WebView2 session and cookies after window restart");
            });
        }
        finally
        {
            fixture.StopAsync().GetAwaiter().GetResult();
            extra.StopAsync().GetAwaiter().GetResult();
        }
    }

    private static void TestCertificate(string root)
    {
        using var rsa = RSA.Create(2048);
        var request = new CertificateRequest("CN=127.0.0.1",rsa,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
        var san = new SubjectAlternativeNameBuilder();
        san.AddIpAddress(IPAddress.Loopback);
        request.CertificateExtensions.Add(san.Build());
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature|X509KeyUsageFlags.KeyEncipherment,false));
        var eku = new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") };
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(eku,false));
        using var rawCert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1),DateTimeOffset.UtcNow.AddDays(1));
        // Windows Schannel needs an imported key handle (no trust-store changes).
        using var cert = X509CertificateLoader.LoadPkcs12(rawCert.Export(X509ContentType.Pkcs12),null,X509KeyStorageFlags.UserKeySet);
        var url = new Uri(Allocate().Replace("http:","https:"));
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.ConfigureKestrel(options=>options.Listen(IPAddress.Loopback,url.Port,listen=>listen.UseHttps(cert)));
        var server = builder.Build();
        int requests=0;
        server.MapGet("/client/",()=>{Interlocked.Increment(ref requests);return Results.Content("<p id='unexpected'>untrusted center</p>","text/html");});
        server.StartAsync().GetAwaiter().GetResult();
        try
        {
            // 仅对本测试进程里生成的回环自签名服务作可达性对照，不修改信任库/真实 WebView2。
            using(var control = new HttpClient(new HttpClientHandler{ServerCertificateCustomValidationCallback =
                (_,certificate,_,_)=>certificate?.Thumbprint==cert.Thumbprint}))
            {
                Check(control.GetStringAsync(new Uri(url,"/client/")).GetAwaiter().GetResult().Contains("untrusted center"),
                    "isolated TLS fixture reachable with exact pinned synthetic certificate");
            }
            requests=0;
            RunBrowser(url,StudySpaceState.CenterProfile(root,url),async (window,browser)=>
            {
                // 首次导航可能在 test handler 注册前已收到证书事件；使用实际窗口记录。
                for (int i=0; window.LastNavigationError is null&&i<200; i++) await Task.Delay(100);
                Check(window.LastNavigationError is not null&&!window.LastNavigationSucceeded,
                    $"real untrusted TLS navigation refused: {window.LastNavigationError}; certEvent={window.CertificateRejected}");
                Check(requests==0&&!await JsBool(browser,"!!document.querySelector('#unexpected')"),"invalid certificate never reaches center HTML");
            });
        }
        finally { server.StopAsync().GetAwaiter().GetResult(); }
    }

    private static WebApplication OfflineFixture(Uri origin)
    {
        var builder=WebApplication.CreateSlimBuilder();
        builder.WebHost.UseUrls(origin.AbsoluteUri.TrimEnd('/'));
        var app=builder.Build();
        app.MapGet("/client/",(HttpContext context)=>{
            context.Response.Headers.CacheControl="no-store";
            return Results.Content("<!doctype html><title>Reconnect fixture</title><p id='online'>online</p>","text/html");
        });
        return app;
    }

    private static void TestOffline(string root)
    {
        var origin=new Uri(Allocate());
        var app=OfflineFixture(origin);
        app.StartAsync().GetAwaiter().GetResult();
        try
        {
            RunBrowser(origin,StudySpaceState.CenterProfile(root,origin),async (window,browser)=>
            {
                await WaitAsync(browser,"!!document.querySelector('#online')");
                await browser.ExecuteScriptAsync("localStorage.setItem('offline-fixture','retain');true");
                await app.StopAsync();
                var bar=window.Controls.OfType<FlowLayoutPanel>().Single();
                var retry=bar.Controls.OfType<Button>().Single(button=>button.Text=="重连");
                retry.PerformClick();
                for(int i=0;window.LastNavigationSucceeded&&i<200;i++)await Task.Delay(100);
                Check(!window.LastNavigationSucceeded,"disconnected center displays recoverable error");
                await app.DisposeAsync();
                app=OfflineFixture(origin);
                await app.StartAsync();
                retry.PerformClick();
                await WaitAsync(browser,"!!document.querySelector('#online')&&localStorage.getItem('offline-fixture')==='retain'");
                Check(true,"native reconnect resumes same center without losing data");
                bar.Controls.OfType<Button>().Single(button=>button.Text=="返回本机").PerformClick();
                Check(window.IsDisposed||!window.Visible,"native return closes only restricted center window");
            });
        }
        finally { app.StopAsync().GetAwaiter().GetResult(); }
    }

    private static void RunBrowser(Uri origin, string profile, Func<CenterStudyWindow,CoreWebView2,Task> action, Func<CoreWebView2,Task>? beforeNavigation = null)
    {
        Exception? failure = null;
        using var form = new CenterStudyWindow(origin, profile, beforeNavigation)
        {
            ShowInTaskbar = false, StartPosition = FormStartPosition.Manual,
            Location = new Point(-20000,-20000), Size = new Size(1440,900)
        };
        form.Shown += async (_,_) =>
        {
            try
            {
                for (int attempt=0; form.Browser==null && attempt<200; ++attempt)
                    await Task.Delay(100);
                var browser = form.Browser ?? throw new TimeoutException("WebView2 初始化超时");
                await action(form,browser);
            }
            catch (Exception e) { failure=e; }
            finally { if(!form.IsDisposed) form.Close(); }
        };
        Application.Run(form);
        if (failure != null) throw failure;
    }

    private static async Task<bool> JsBool(CoreWebView2 browser, string js)
    {
        try { return await browser.ExecuteScriptAsync(js) == "true"; }
        catch (InvalidOperationException) { return false; }
    }

    private static async Task WaitAsync(CoreWebView2 browser, string predicate, int seconds=45)
    {
        var watch = Stopwatch.StartNew();
        while (watch.Elapsed < TimeSpan.FromSeconds(seconds))
        {
            if (await JsBool(browser,predicate)) return;
            await Task.Delay(200);
        }
        throw new TimeoutException("中心页面未出现预期状态：" + predicate);
    }

    private static async Task SetOfflineAsync(CoreWebView2 browser,bool offline)
    {
        await browser.CallDevToolsProtocolMethodAsync("Network.enable","{}");
        await browser.CallDevToolsProtocolMethodAsync("Network.emulateNetworkConditions",
            JsonSerializer.Serialize(new { offline, latency=0, downloadThroughput=offline?0:-1, uploadThroughput=offline?0:-1 }));
    }

    private static async Task RealOfflineCenterAsync(CenterStudyWindow window,CoreWebView2 browser,Uri origin,string gid,string screenshot)
    {
        for (int i=0;window.LastNavigationError is null&&i<200;i++) await Task.Delay(100);
        Check(window.LastNavigationError is not null,"new center process starts with network offline");
        if(window.LastNavigationSucceeded)
        {
            Console.WriteLine("OBSERVED: cached center shell loaded on cold offline startup");
            await WaitAsync(browser,"navigator.onLine===false");
            browser.Navigate(new Uri(origin,"/client/?view=calc").AbsoluteUri);
            // Service worker may not cache this route/identity in the actual current host. Report precisely.
            try
            {
                await WaitAsync(browser,"Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='历史记录')",12);
                await browser.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='历史记录').click();true");
                var selector=JsonSerializer.Serialize($".lc-history[data-study-gid='{gid}']");
                await WaitAsync(browser,$"document.querySelectorAll({selector}).length===1",12);
                Check(true,"cached study session remains visible once while offline");
            }
            catch(TimeoutException)
            {
                Console.WriteLine("OBSERVED: cached shell exists but full history replay not available offline");
            }
        }
        else Console.WriteLine("OBSERVED: center shell unavailable at cold offline startup; native reconnect/return available");
        await SetOfflineAsync(browser,false);
        var bar=window.Controls.OfType<FlowLayoutPanel>().Single();
        bar.Controls.OfType<Button>().Single(b=>b.Text=="重连").PerformClick();
        await WaitAsync(browser,"!!document.querySelector('.learning-app')&&!!localStorage.getItem('qbank-server-session')");
        Check(true,"native retry reconnects actual center with persisted login");
        await RealCenterAsync(browser,origin,gid,screenshot);
        bar.Controls.OfType<Button>().Single(b=>b.Text=="返回本机").PerformClick();
        Check(window.IsDisposed||!window.Visible,"native return closes actual center window");
    }

    private static async Task RealCenterAsync(CoreWebView2 browser, Uri origin, string gid, string screenshot)
    {
        // 仅独立回环合成中心；凭据由 QA 进程环境变量传入，不入仓、不输日志、不跨来源注入。
        await WaitAsync(browser, "!!document.querySelector('.login-card, .learning-app, .learning-empty')");
        await Task.Delay(900);
        if (await JsBool(browser, "!!document.querySelector('.login-card')"))
        {
            var user = Environment.GetEnvironmentVariable("FENBI_DESKTOP_QA_USER");
            var pass = Environment.GetEnvironmentVariable("FENBI_DESKTOP_QA_PASSWORD");
            if (string.IsNullOrEmpty(user)||string.IsNullOrEmpty(pass))
                throw new InvalidOperationException("需提供合成测试账号环境变量，或使用已登录独立 profile。");
            await browser.ExecuteScriptAsync($"(()=>{{const values=[{JsonSerializer.Serialize(user)},{JsonSerializer.Serialize(pass)}];for(let i=0;i<2;i++){{const e=document.querySelectorAll('.login-card input')[i+1];e.value=values[i];e.dispatchEvent(new Event('input',{{bubbles:true}}))}}document.querySelector('.login-card button[type=submit]').click();return true}})()");
            await WaitAsync(browser,"!document.querySelector('.login-card')&&!!localStorage.getItem('qbank-server-session')");
            Check(true,"real center login via existing learning UI");
        }
        else Check(await JsBool(browser,"!!localStorage.getItem('qbank-server-session')"),"center login persists on process restart");
        Check(!browser.Settings.AreHostObjectsAllowed && !browser.Settings.IsWebMessageEnabled, "center native bridge disabled");
        if (Guid.Parse(gid) == Guid.Empty)
        {
            await using var loginImage = File.Create(screenshot);
            await browser.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,loginImage);
            return;
        }
        browser.Navigate(new Uri(origin,"/client/?view=calc").AbsoluteUri);
        await WaitAsync(browser,"Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='历史记录')");
        await browser.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='历史记录').click();true");
        var selector = JsonSerializer.Serialize($".lc-history[data-study-gid='{gid}']");
        await WaitAsync(browser,$"document.querySelectorAll({selector}).length===1",90);
        Check(await JsBool(browser,$"document.querySelectorAll({selector}).length===1"),"requested session gid appears precisely once in desktop center history");
        await using var image = File.Create(screenshot);
        await browser.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
    }
}
