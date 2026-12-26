using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Actual WebView2 feasibility harness. Does not launch the product service or read user data.
internal static class Program
{
    private const string Page = "https://visual-p0.invalid/index.html";
    private static readonly HashSet<string> Allowed = new(StringComparer.Ordinal) {
        Page, "https://visual-p0.invalid/scene.js", "https://visual-p0.invalid/fixture.js",
        "https://visual-p0.invalid/player.js", "https://visual-p0.invalid/player.css"
    };
    [STAThread]
    private static int Main(string[] args)
    {
        if (args is not [var assets] || Path.GetFileName(Path.GetFullPath(assets)) != "visual-review-p0" ||
            !File.Exists(Path.Combine(assets, "index.html"))) {
            Console.Error.WriteLine("Provide the repository's tools/experiments/visual-review-p0/assets/visual-review-p0 directory.");
            return 2;
        }
        var dir = Path.Combine(Path.GetTempPath(), "FenbiVisualP0Desktop-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var form = new Form { ShowInTaskbar = false, StartPosition = FormStartPosition.Manual,
            Location = new Point(-20000, -20000), Size = new Size(1280, 900) };
        using var web = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(web);
        Exception? failure = null;
        form.Shown += async (_, _) =>
        {
            try { await Verify(web, Path.GetFullPath(assets), dir); }
            catch (Exception e) { failure = e; }
            finally { form.Close(); }
        };
        Application.Run(form);
        if (failure != null) { Console.Error.WriteLine(failure); return 1; }
        return 0;
    }

    private static async Task Verify(WebView2 web, string assets, string evidence)
    {
        var environment = await CoreWebView2Environment.CreateAsync(null,Path.Combine(evidence,"profile"));
        await web.EnsureCoreWebView2Async(environment);
        var view = web.CoreWebView2;
        view.Settings.AreHostObjectsAllowed = false;
        view.Settings.IsWebMessageEnabled = false;
        view.Settings.AreDefaultScriptDialogsEnabled = false;
        view.Settings.AreDefaultContextMenusEnabled = false;
        view.SetVirtualHostNameToFolderMapping("visual-p0.invalid", assets,CoreWebView2HostResourceAccessKind.DenyCors);
        view.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        var blocked = new List<string>();
        view.WebResourceRequested += (_,e) => {
            if(!Allowed.Contains(e.Request.Uri)){
                blocked.Add(e.Request.Uri);
                e.Response=environment.CreateWebResourceResponse(null,403,"Forbidden","Content-Type: text/plain");
            }
        };
        view.NavigationStarting += (_,e)=>{if(e.Uri!="about:blank"&&e.Uri!=Page)e.Cancel=true;};
        view.NewWindowRequested += (_,e)=>e.Handled=true;
        var processFailures=0;
        view.ProcessFailed += (_,_)=>processFailures++;
        async Task<string> Eval(string js) => await view.ExecuteScriptAsync(js);
        async Task Wait(string js)
        {
            for(var i=0;i<150;i++){try{if(await Eval(js)=="true")return;}catch{}await Task.Delay(50);}
            throw new TimeoutException("Fixture predicate: "+js);
        }
        async Task Shot(string name)
        {
            await using var stream=File.Create(Path.Combine(evidence,name));
            await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        }
        void Check(bool ok,string label){if(!ok)throw new InvalidOperationException(label);Console.WriteLine("PASS "+label);}
        var sw=Stopwatch.StartNew();
        view.Navigate(Page);
        await Wait("document.querySelectorAll('#stage g[data-face]').length===6");
        var firstMs=sw.Elapsed.TotalMilliseconds;
        await Shot("unfolded.png");
        Check(await Eval("FenbiVisualScene.validateScene(FenbiCubeFixture).ok")=="true","valid six-face local scene");
        Check(await Eval("document.getElementById('close').click();document.getElementById('stage').dataset.progress")=="\"1\"","fold slider");
        Check(await Eval("document.querySelector('#faces [data-face=F3]').click();document.getElementById('stage').dataset.selected")=="\"F3\"","face highlight state");
        var yaw=await Eval("document.getElementById('stage').dataset.yaw");
        using var pointDoc=JsonDocument.Parse(await Eval("(()=>{const r=document.getElementById('stage').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()"));
        var x=pointDoc.RootElement[0].GetDouble();var y=pointDoc.RootElement[1].GetDouble();
        await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new { type="mousePressed",x,y,button="left",buttons=1,clickCount=1 }));
        await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new { type="mouseMoved",x=x+85,y=y+20,button="left",buttons=1 }));
        await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new { type="mouseReleased",x=x+85,y=y+20,button="left",buttons=0,clickCount=1 }));
        Check(await Eval("document.getElementById('stage').dataset.yaw")!=yaw,"real WebView2 pointer drag");
        await Shot("folded.png");
        Check(await Eval("document.getElementById('reset').click();document.getElementById('stage').dataset.progress")=="\"0\"","reset");
        await Eval("""
            window.__sampleDone=null;(()=>{let frames=0,count=0,sec=0,start=performance.now(),samples=[];const range=document.getElementById('fold');
            function frame(now){let elapsed=now-start,next=Math.floor(elapsed/1000);if(next>sec){samples.push(count/(next-sec));count=0;sec=next}
            range.value=String(frames%101);range.dispatchEvent(new Event('input'));frames++;count++;if(elapsed<30000){requestAnimationFrame(frame)}else{samples.sort((a,b)=>a-b);window.__sampleDone={frames,elapsed,mean:frames*1000/elapsed,median:samples[Math.floor(samples.length/2)]}}}requestAnimationFrame(frame)})()
            """);
        for(var i=0;i<80 && await Eval("window.__sampleDone!==null")!="true";i++)await Task.Delay(500);
        using var perf=JsonDocument.Parse(await Eval("window.__sampleDone"));
        Check(perf.RootElement.ValueKind==JsonValueKind.Object,"30-second renderer sample completed");
        var times=new List<double>();
        for(var i=0;i<20;i++){
            sw.Restart();view.Navigate("about:blank");await Wait("document.getElementById('stage')===null");
            view.Navigate(Page);await Wait("document.querySelectorAll('#stage g[data-face]').length===6");
            times.Add(sw.Elapsed.TotalMilliseconds);
        }
        Check(processFailures==0,"20 reopen cycles, no WebView2 process failure");
        Check(blocked.All(x=>!x.StartsWith("http",StringComparison.Ordinal)||x=="https://visual-p0.invalid/favicon.ico"),"no outbound resource requests");
        var result=new {firstMs,perf=perf.RootElement.Clone(),reopenMs=times,reopenP95Ms=times.Order().ElementAt(18),
            blockedLocalFavicon=blocked.Count,webview=environment.BrowserVersionString,processFailures,evidence};
        var metrics=JsonSerializer.Serialize(result,new JsonSerializerOptions {WriteIndented=true});
        File.WriteAllText(Path.Combine(evidence,"metrics.json"),metrics);
        Console.WriteLine(metrics);
    }
}
