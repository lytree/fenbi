using System.Drawing;
using System.Net.Http.Json;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
internal static class Program
{
    const string Origin="http://127.0.0.1:38620";
    [STAThread] static int Main(){
        var dir=Path.Combine(Path.GetTempPath(),"FenbiHolisticDesktop-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(dir);
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        using var form=new Form{ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,Location=new Point(-20000,-20000),Size=new Size(1280,900)};
        using var web=new WebView2{Dock=DockStyle.Fill};form.Controls.Add(web);Exception? failure=null;
        form.Shown+=async(_,_)=>{try{await Verify(web,dir);}catch(Exception e){failure=e;}finally{form.Close();}};Application.Run(form);if(failure!=null){Console.Error.WriteLine(failure);return 1;}return 0;
    }
    static async Task Verify(WebView2 web,string dir){
        using var client=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false});var login=await client.PostAsJsonAsync(Origin+"/v1/auth/login",new{identifier="qa-holistic",password="qa-holistic-private-2026!"});login.EnsureSuccessStatusCode();using var doc=JsonDocument.Parse(await login.Content.ReadAsStringAsync());var data=doc.RootElement;
        var session=JsonSerializer.Serialize(new{baseUrl=Origin,identifier="qa-holistic",accountId=data.GetProperty("accountId").GetString(),token=data.GetProperty("accessToken").GetString(),expiresAt=data.GetProperty("expiresAt").GetInt64()});
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(dir,"profile"));await web.EnsureCoreWebView2Async(env);var view=web.CoreWebView2;view.Settings.AreHostObjectsAllowed=false;view.Settings.IsWebMessageEnabled=false;view.Settings.AreDefaultScriptDialogsEnabled=false;
        view.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);int external=0,failures=0;view.WebResourceRequested+=(_,e)=>{if(!e.Request.Uri.StartsWith(Origin+"/")&&!e.Request.Uri.StartsWith("blob:")&&!e.Request.Uri.StartsWith("data:")){external++;e.Response=env.CreateWebResourceResponse(null,403,"Blocked","Content-Type: text/plain");}};view.ProcessFailed+=(_,_)=>failures++;
        await view.AddScriptToExecuteOnDocumentCreatedAsync("if(location.origin==="+JsonSerializer.Serialize(Origin)+")localStorage.setItem('qbank-server-session',"+JsonSerializer.Serialize(session)+");");
        async Task<string> Eval(string js)=>await view.ExecuteScriptAsync(js);
        async Task Wait(string js){for(int i=0;i<200;i++){if(await Eval(js)=="true")return;await Task.Delay(100);}throw new TimeoutException(js+" / "+await Eval("document.body?.innerText"));}
        async Task Open(){view.Navigate("about:blank");await Wait("location.href==='about:blank'");view.Navigate(Origin+"/client/");await Wait("Array.from(document.querySelectorAll('button,a')).some(x=>x.textContent.trim()==='\u6210\u7ee9')");await Eval("Array.from(document.querySelectorAll('button,a')).find(x=>x.textContent.trim()==='\u6210\u7ee9').click()");await Wait("Array.from(document.querySelectorAll('button')).some(x=>x.textContent.includes('\u5408\u6210\u4e3b\u89c2\u9898')&&x.textContent.includes('\u7ec3\u4e60'))");await Eval("Array.from(document.querySelectorAll('button')).find(x=>x.textContent.includes('\u5408\u6210\u4e3b\u89c2\u9898')&&x.textContent.includes('\u7ec3\u4e60')).click()");await Wait("document.body.innerText.includes('18 / 20')&&document.body.innerText.includes('16 / 20')&&document.body.innerText.includes('\u539f\u7a3f\u7b2c 1 \u9875')");}
        await Open();Console.WriteLine("PASS same record 16 advisory / 18 confirmed + original page evidence");await using(var shot=File.Create(Path.Combine(dir,"report.png"))){await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,shot);}await Open();Console.WriteLine("PASS reopen same report");using var evidence=JsonDocument.Parse(await client.GetStringAsync(Origin+"/__qa/evidence"));if(evidence.RootElement.GetProperty("calls").GetInt32()!=1||evidence.RootElement.GetProperty("images").GetInt32()!=1||failures!=0||external!=0)throw new InvalidOperationException("Unexpected model/renderer/network activity");Console.WriteLine("PASS no repeat model requests, private image external activity 0, process errors 0");Console.WriteLine(dir);
    }
}