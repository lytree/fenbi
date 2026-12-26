using System.Drawing;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Independent WebView2 host for the same actual LearningReport QA fixture. Requires the isolated Vite server.
internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if(args is not [var page]||!Uri.TryCreate(page,UriKind.Absolute,out var uri)||uri.Scheme!="http"||
           uri.Host!="127.0.0.1"||uri.AbsolutePath!="/web/visual-g1-qa.html")return 2;
        var evidence=Path.Combine(Path.GetTempPath(),"FenbiVisualG1Desktop-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(evidence);
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var form=new Form{ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,Location=new Point(-20000,-20000),Size=new Size(1280,900)};
        using var web=new WebView2{Dock=DockStyle.Fill};form.Controls.Add(web);
        Exception? failure=null;
        form.Shown+=async(_,_)=>{try{await Verify(web,uri,evidence);}catch(Exception e){failure=e;}finally{form.Close();}};
        Application.Run(form);
        if(failure is not null){Console.Error.WriteLine(failure);return 1;}
        return 0;
    }
    private static async Task Verify(WebView2 web,Uri uri,string evidence)
    {
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(evidence,"profile"));
        await web.EnsureCoreWebView2Async(env);
        var view=web.CoreWebView2;
        view.Settings.AreHostObjectsAllowed=false;view.Settings.IsWebMessageEnabled=false;view.Settings.AreDefaultScriptDialogsEnabled=false;
        view.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
        var blocked=new List<string>();var writes=new List<string>();
        view.WebResourceRequested+=(_,e)=>{
            if(Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out var u)&&u.Scheme is "http" or "https"){
                if(u.GetLeftPart(UriPartial.Authority)!=uri.GetLeftPart(UriPartial.Authority)||e.Request.Method is not ("GET" or "HEAD")){
                    if(e.Request.Method is not ("GET" or "HEAD"))writes.Add(e.Request.Method+" "+e.Request.Uri);
                    else blocked.Add(e.Request.Uri);
                    e.Response=env.CreateWebResourceResponse(null,403,"Forbidden","Content-Type: text/plain");
                }
            }
        };
        view.NavigationStarting+=(_,e)=>{if(e.Uri!="about:blank"&&e.Uri!=uri.AbsoluteUri)e.Cancel=true;};
        view.NewWindowRequested+=(_,e)=>e.Handled=true;
        int failures=0;view.ProcessFailed+=(_,_)=>failures++;
        const string D="document.querySelector('.visual-review-dialog')";
        async Task<string> Eval(string js)=>await view.ExecuteScriptAsync(js);
        async Task Wait(string js){for(int i=0;i<150;i++){if(await Eval(js)=="true")return;await Task.Delay(100);}throw new TimeoutException(js+" body "+await Eval("document.body?.innerText"));}
        async Task Click(string label,string scope="document"){await Eval("Array.from("+scope+".querySelectorAll('button')).find(b=>b.textContent.trim()==="+JsonSerializer.Serialize(label)+").click()");await Task.Delay(100);}
        async Task<string> Data()=>await Eval(D+".querySelector('canvas').toDataURL()");
        void Check(bool ok,string label){if(!ok)throw new InvalidOperationException(label);Console.WriteLine("PASS "+label);}
        async Task Shot(string name){await using var f=File.Create(Path.Combine(evidence,name+".png"));await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,f);}
        view.Navigate(uri.AbsoluteUri);
        await Wait("document.querySelectorAll('.lr-question').length===2");
        Check(await Eval("Array.from(document.querySelectorAll('.lr-question button')).some(b=>b.textContent.includes('未验证历史快照')&&b.disabled)")=="true","missing snapshot is blocked");
        await Click("原图复盘");await Wait(D+"?.querySelector('canvas')?.hidden===false");
        var original=await Data();await Shot("original");
        await Click("旋转 90°",D);Check(await Data()!=original,"rotation renders changed bitmap");
        await Click("左右翻转",D);
        await Click("框选裁剪",D);
        using var rect=JsonDocument.Parse(await Eval("(()=>{let r="+D+".querySelector('canvas').getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()"));
        var r=rect.RootElement;double x=r[0].GetDouble(),y=r[1].GetDouble(),w=r[2].GetDouble(),h=r[3].GetDouble();
        async Task Pointer(string type,double px,double py,int buttons)=>await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type,x=px,y=py,button="left",buttons,clickCount=1}));
        await Pointer("mousePressed",x+w*.2,y+h*.2,1);
        await Pointer("mouseMoved",x+w*.8,y+h*.8,1);
        await Pointer("mouseReleased",x+w*.8,y+h*.8,0);
        Check(int.Parse(await Eval(D+".querySelector('canvas').width"))<180,"real WebView2 pointer crop");
        await Shot("cropped");var cropped=await Data();
        await Click("撤销",D);Check(await Data()!=cropped,"undo");
        await Click("重做",D);Check(await Data()==cropped,"redo");
        await Click("复位",D);Check(await Data()==original,"reset original");
        await Click("关闭",D);await Wait(D+"===null");
        Check(await Eval("window.g1Fixture.before===window.g1Fixture.current()")=="true","record snapshot and score unchanged");
        Check(writes.Count==0&&blocked.Count==0&&failures==0,"zero outbound/write or process failure");
        Console.WriteLine(JsonSerializer.Serialize(new{webview=env.BrowserVersionString,blocked,writes,failures,evidence}));
    }
}
