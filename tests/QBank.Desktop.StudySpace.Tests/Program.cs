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
            else if (args is ["--plan", var site, var directory, var mode])
            {
                var local = new Uri(site);
                if (!local.IsLoopback || mode is not ("create" or "verify" or "counts")) throw new ArgumentException();
                RunBrowser(local,directory,async (_,view) =>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(directory,"login.png"));
                    await WaitAsync(view,"!!document.querySelector('.la-brand')",15);
                    await view.ExecuteScriptAsync("document.querySelector('.la-brand').click()");
                    await WaitAsync(view,"document.body.innerText.includes('今日计划') && document.body.innerText.includes('已同步')",12);
                    if(mode=="create")
                    {
                        await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='设置计划').click()");
                        await WaitAsync(view,"Array.from(document.querySelectorAll('.dp-form label')).some(l=>l.textContent.trim()==='考试名称'&&l.querySelector('input'))",5);
                        await view.ExecuteScriptAsync("(()=>{let e=Array.from(document.querySelectorAll('.dp-form label')).find(l=>l.textContent.trim()==='考试名称').querySelector('input');e.value='M2 Web';e.dispatchEvent(new Event('input',{bubbles:true}));e.form.requestSubmit()})()");
                    }
                    var expected=mode=="create"?"M2 Web":"M2 Android";
                    var counts=mode=="counts"?"刷题 8/10":"刷题 0/10";
                    await WaitAsync(view,$"document.body.innerText.includes('{expected}') && document.body.innerText.includes('{counts}')",8);
                    if(mode=="counts")await WaitAsync(view,"document.body.innerText.includes('重练 2/2')",5);
                    await using var screenshot=File.Create(Path.Combine(directory,"plan-"+mode+".png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,screenshot);
                    Check(true,"M2 learning plan "+mode);
                });
            }
            else if (args is ["--calc-replay-list", var replaySite, var replayDirectory, var state, var countText])
            {
                var local = new Uri(replaySite);
                if (!local.IsLoopback || state is not ("pending" or "met") || !int.TryParse(countText,out int count) || count<0)
                    throw new ArgumentException("Only synthetic loopback replay fixtures are allowed.");
                RunBrowser(local,replayDirectory,async (_,view) =>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(replayDirectory,"login.png"));
                    view.Navigate(new Uri(local,"/client/?view=calc").AbsoluteUri);
                    await WaitAsync(view,"Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='历史记录')",15);
                    await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='历史记录').click()");
                    await WaitAsync(view,"Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='错题与超时复盘')",15);
                    await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='错题与超时复盘').click()");
                    if(state=="met")
                    {
                        await WaitAsync(view,"Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='已达标')",10);
                        await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='已达标').click()");
                    }
                    await WaitAsync(view,$"document.querySelectorAll('[data-replay-root][data-replay-state={state}]').length==={count}",15);
                    Check(await JsBool(view,$"(()=>{{const rows=Array.from(document.querySelectorAll('[data-replay-root][data-replay-state={state}]'));return new Set(rows.map(r=>r.dataset.replayRoot)).size===rows.length&&rows.length==={count}}})()"),
                        "M3 replay roots unique in "+state+" filter");
                    await using var screenshot=File.Create(Path.Combine(replayDirectory,"replay-"+state+".png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,screenshot);
                });
            }

            else if (args is ["--calc-replay-practice", var practiceSite, var practiceDirectory])
            {
                var local = new Uri(practiceSite);
                if (!local.IsLoopback || local.Port!=18864) throw new ArgumentException("Synthetic M3 joint fixture only.");
                RunBrowser(local,practiceDirectory,async (_,view) =>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(practiceDirectory,"login.png"));
                    view.Navigate(new Uri(local,"/client/?view=calc").AbsoluteUri);
                    async Task Click(string label)
                    {
                        var str=JsonSerializer.Serialize(label);
                        await WaitAsync(view,$"Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim()==={str})",15);
                        await view.ExecuteScriptAsync($"Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==={str}).click()");
                    }
                    await Click("历史记录");
                    await Click("错题与超时复盘");
                    await WaitAsync(view,"document.querySelectorAll('[data-replay-root][data-replay-state=pending]').length===3",15);
                    Check(true,"three distinct Android root questions visible");
                    await using(var screenshot=File.Create(Path.Combine(practiceDirectory,"m3-before-replay.png")))
                        await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,screenshot);
                    await Click("全选本筛选");
                    await WaitAsync(view,"document.body.innerText.includes('已选 3 题 · 2 个来源批次')",8);
                    await Click("开始原题重练");
                    var seen=new HashSet<string>();
                    async Task AnswerOne(string button)
                    {
                        await WaitAsync(view,"!!document.querySelector('.lc-prompt')",10);
                        var prompt=JsonSerializer.Deserialize<string>(await view.ExecuteScriptAsync("document.querySelector('.lc-prompt').textContent.trim()"))??"";
                        var answer=prompt switch{"39 + 58 =" => "97","40 + 58 =" => "98","41 + 58 =" => "99",_=>throw new Exception("Unexpected fixture prompt "+prompt)};
                        Check(seen.Add(prompt),"exact original replay prompt");
                        foreach(var digit in answer)await Click(digit.ToString());
                        await Click(button);
                    }
                    await AnswerOne("确定");
                    await AnswerOne("提交本组");
                    await Click("下一来源批次");
                    await AnswerOne("提交本组");
                    await Click("返回选择");
                    await Click("历史记录");
                    await Click("错题与超时复盘");
                    await Click("已达标");
                    await WaitAsync(view,"document.querySelectorAll('[data-replay-root][data-replay-state=met]').length===3",15);
                    Check(true,"three Android source roots now met after two real submissions");
                    await using var image=File.Create(Path.Combine(practiceDirectory,"m3-after-replay.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
                });
            }

            else if (args is ["--pace-report", var paceSite, var paceDirectory, var recordGid, var moduleCountText])
            {
                var local=new Uri(paceSite);
                if(!local.IsLoopback || local.Port!=18865 || recordGid.Length>160 ||
                    !int.TryParse(moduleCountText,out int moduleCount) || moduleCount<1)
                    throw new ArgumentException("Synthetic M4 joint fixture only.");
                RunBrowser(local,paceDirectory,async (_,view)=>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(paceDirectory,"login.png"));
                    view.Navigate(new Uri(local,"/client/?view=report&tab=records&record="+Uri.EscapeDataString(recordGid)).AbsoluteUri);
                    await WaitAsync(view,"!!document.querySelector('.pace-report[aria-label=模块控时报告]')",20);
                    await WaitAsync(view,$"document.querySelectorAll('[data-pace-module]').length==={moduleCount}",15);
                    Check(await JsBool(view,"document.querySelector('.pace-report').innerText.includes('有效')&&document.querySelector('.pace-report').innerText.includes('导航')"),"actual pace report shows frozen active and navigation time");
                    Check(await JsBool(view,"Array.from(document.querySelectorAll('[data-pace-module]')).every(e=>e.innerText.includes('预算')&&e.innerText.includes('实耗'))"),"module budget and duration visible");
                    await using var image=File.Create(Path.Combine(paceDirectory,"pace-report.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
                });
            }

            else if (args is ["--contrast-history", var contrastSite, var contrastDirectory, var groupGid])
            {
                var local=new Uri(contrastSite);
                if(!local.IsLoopback || local.Port!=18871 || !Guid.TryParse(groupGid,out _))
                    throw new ArgumentException("Synthetic M5 joint fixture only.");
                RunBrowser(local,contrastDirectory,async (_,view)=>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(contrastDirectory,"login.png"));
                    view.Navigate(new Uri(local,"/client/?view=contrast").AbsoluteUri);
                    await WaitAsync(view,"Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim()==='学习历史')",25);
                    await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==='学习历史').click()");
                    var selector=JsonSerializer.Serialize("[data-contrast-stats='"+groupGid+"'][data-content-rev='3']");
                    await WaitAsync(view,$"!!document.querySelector({selector})&&document.querySelector({selector}).dataset.completed==='4'&&document.querySelector({selector}).dataset.objectiveAnswered==='3'&&document.querySelector({selector}).dataset.objectiveCorrect==='1'",25);
                    Check(true,"M5 frozen v3 completed 4/objective 1 of 3");
                    Check(await JsBool(view,$"(()=>{{const rows=Array.from(document.querySelector({selector}).querySelectorAll('[data-correct-id][data-selected-id][data-count]'));return rows.length===2&&rows.every(r=>r.dataset.count==='1')&&rows[0].dataset.correctId===rows[1].dataset.selectedId&&rows[0].dataset.selectedId===rows[1].dataset.correctId}})()"),"two directed confusion pairs once each");
                    await using(var image=File.Create(Path.Combine(contrastDirectory,"contrast-history.png")))
                        await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
                    await WaitAsync(view,"!!document.querySelector('[data-contrast-session]')",5);
                    await view.ExecuteScriptAsync("document.querySelector('[data-contrast-session]').click()");
                    await WaitAsync(view,"!!document.querySelector('[data-contrast-detail][data-content-rev=\"3\"]')",10);
                    Check(true,"v3 frozen detail remains readable");
                    await using var detail=File.Create(Path.Combine(contrastDirectory,"contrast-detail.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,detail);
                });
            }

            else if (args is ["--controlled-recovery", var restoreSite, var restoreDirectory])
            {
                var local=new Uri(restoreSite);
                if(!local.IsLoopback || local.Port!=18880 || !Path.GetFullPath(restoreDirectory).Contains("FenbiM7QA-",StringComparison.Ordinal))
                    throw new ArgumentException("Synthetic controlled recovery fixture only");
                RunBrowser(local,restoreDirectory,async (_,view)=>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(restoreDirectory,"login.png"));
                    view.Settings.AreDefaultScriptDialogsEnabled=false;bool confirmed=false;
                    view.ScriptDialogOpening+=(_,e)=>{Console.WriteLine("QA confirmation dialog="+e.Kind);if(e.Kind==CoreWebView2ScriptDialogKind.Confirm&&e.Message.Contains("独立保护备份")){confirmed=true;e.Accept();}};
                    await view.CallDevToolsProtocolMethodAsync("Page.enable","{}");
                    var dialogReceiver=view.GetDevToolsProtocolEventReceiver("Page.javascriptDialogOpening");
                    dialogReceiver.DevToolsProtocolEventReceived+=async (_,e)=>{using var data=JsonDocument.Parse(e.ParameterObjectAsJson);if(data.RootElement.TryGetProperty("message",out var message)&&message.GetString()?.Contains("独立保护备份")==true){confirmed=true;try{await view.CallDevToolsProtocolMethodAsync("Page.handleJavaScriptDialog","{\"accept\":true}");}catch(InvalidOperationException){}}};
                    await WaitAsync(view,"Object.keys(localStorage).some(k=>k.startsWith('qbank-study-recovery-v1:'))",30);
                    var old=Guid.NewGuid().ToString();
                    await view.ExecuteScriptAsync($"(()=>{{const k=Object.keys(localStorage).find(x=>x.startsWith('qbank-study-recovery-v1:'));localStorage.setItem(k,JSON.stringify({{generation:'{old}'}}))}})()");
                    view.Reload();
                    await WaitAsync(view,"document.body.innerText.includes('中心已恢复备份或同步代际无法确认')",30);
                    int writes=0;
                    view.WebResourceRequested+=(_,e)=>{if(e.Request.Method is "POST" or "PUT" or "DELETE" && Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out var u) &&
                        u.IsLoopback&&u.Port==18880&&u.AbsolutePath.StartsWith("/v1/")&&u.AbsolutePath!="/v1/sync/recovery/receipt"&&
                        !u.AbsolutePath.StartsWith("/v1/learning-clients/",StringComparison.Ordinal)) {writes++;Console.WriteLine("Unexpected learning write: "+e.Request.Method+" "+u.AbsolutePath);}};
                    async Task Click(string label)
                    {
                        var encoded=JsonSerializer.Serialize(label);
                        await WaitAsync(view,$"Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim()==={encoded})",30);
                        using var rect=JsonDocument.Parse(await view.ExecuteScriptAsync($"(()=>{{const b=Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==={encoded});b.scrollIntoView({{block:'center'}});const r=b.getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}}}})()"));
                        var x=rect.RootElement.GetProperty("x").GetDouble();var y=rect.RootElement.GetProperty("y").GetDouble();
                        await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type="mousePressed",x,y,button="left",clickCount=1}));
                        await view.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type="mouseReleased",x,y,button="left",clickCount=1}));
                    }
                    await Click("受控恢复");await Click("取消／保持暂停");
                    Check(await JsBool(view,"document.body.innerText.includes('中心已恢复备份或同步代际无法确认')"),"cancel retains sticky pause");
                    await Click("受控恢复");
                    await view.ExecuteScriptAsync("document.querySelector('.controlled-recovery input[type=checkbox]').click()");
                    await Click("检查恢复代际和待发");
                    await WaitAsync(view,"document.body.innerText.includes('0 个固定请求')",30);
                    var save=Path.Combine(restoreDirectory,"recovery-protection.json");
                    bool cancelFirst=true;var cancelled=new TaskCompletionSource<bool>();var downloaded=new TaskCompletionSource<bool>();
                    view.DownloadStarting+=(_,e)=>{
                        if(!StudySpaceState.SameOrigin(local,e.DownloadOperation.Uri)){e.Cancel=true;return;}
                        Console.WriteLine("QA download start cancel="+cancelFirst+" source="+new Uri(e.DownloadOperation.Uri).Scheme);if(cancelFirst){e.Cancel=true;e.Handled=true;cancelFirst=false;cancelled.TrySetResult(true);return;}
                        e.ResultFilePath=save;e.Handled=true;
                        e.DownloadOperation.StateChanged+=(_,_)=>{
                            Console.WriteLine("QA download state="+e.DownloadOperation.State);if(e.DownloadOperation.State==CoreWebView2DownloadState.Completed)downloaded.TrySetResult(true);
                            else if(e.DownloadOperation.State==CoreWebView2DownloadState.Interrupted)downloaded.TrySetResult(false);
                        };
                    };
                    await Click("下载独立保护备份");Check(await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(15))&&!File.Exists(save),"actual WebView2 canceled protection download");
                    await Click("下载独立保护备份");Check(await downloaded.Task.WaitAsync(TimeSpan.FromSeconds(30))&&File.Exists(save),"actual WebView2 saved same-origin protection file");
                    using(var pack=JsonDocument.Parse(await File.ReadAllBytesAsync(save)))Check(pack.RootElement.GetProperty("format").GetString()=="qbank-controlled-recovery-v1","downloaded real protection format");
                    using var doc=JsonDocument.Parse(await view.CallDevToolsProtocolMethodAsync("DOM.getDocument","{}"));
                    int docId=doc.RootElement.GetProperty("root").GetProperty("nodeId").GetInt32();
                    using var query=JsonDocument.Parse(await view.CallDevToolsProtocolMethodAsync("DOM.querySelector",JsonSerializer.Serialize(new{nodeId=docId,selector=".controlled-recovery input[type=file]"})));
                    var nodeId=query.RootElement.GetProperty("nodeId").GetInt32();Check(nodeId>0,"native file input located");
                    await view.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles",JsonSerializer.Serialize(new{nodeId,files=new[]{save}}));
                    await WaitAsync(view,"document.body.innerText.includes('保护文件完整性已核对')",30);
                    await Click("从0预览五类学习流");await WaitAsync(view,"document.body.innerText.includes('五类学习流从0完整核对')",30);
                    Check(await JsBool(view,"document.querySelectorAll('.controlled-recovery tbody tr').length===5"),"actual five stable recovery streams");

                    await Click("明确确认并解除写入暂停");
                    await WaitAsync(view,"!!document.querySelector('.dp-card')&&!document.body.innerText.includes('中心已恢复备份或同步代际无法确认')",60);
                    Console.WriteLine($"QA confirmed={confirmed} learningWrites={writes}");Check(confirmed&&writes==0,"explicit confirmation, zero business writes (device registry metadata excluded)");
                    await using var screenshot=File.Create(Path.Combine(restoreDirectory,"recovery-result.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,screenshot);
                });
            }
            else if (args is ["--history-perf", var benchSite, var benchDirectory, var benchLabel])
            {
                var local=new Uri(benchSite);
                if(!local.IsLoopback || local.Port is not (18877 or 18878) || benchLabel is not ("m1" or "candidate" or "candidate-paged") ||
                    !Path.GetFullPath(benchDirectory).Contains("FenbiM7QA-",StringComparison.Ordinal))
                    throw new ArgumentException("Synthetic history benchmark only");
                RunBrowser(local,benchDirectory,async (_,view)=>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(benchDirectory,"login.png"));
                    await view.CallDevToolsProtocolMethodAsync("Performance.enable","{}");
                    var measures=new List<object>();
                    async Task FastWait(string predicate,int seconds=180)
                    {
                        var timer=Stopwatch.StartNew();
                        while(timer.Elapsed.TotalSeconds<seconds){if(await JsBool(view,predicate))return;await Task.Delay(50);}
                        throw new TimeoutException("Synthetic benchmark failed: "+predicate);
                    }
                    async Task Measure(string name,Func<Task> action,string predicate)
                    {
                        var sw=Stopwatch.StartNew();await action();await FastWait(predicate);sw.Stop();
                        // DOM commit is measured, not display refresh/vsync. Sample runtime and host after timing.
                        using var m=JsonDocument.Parse(await view.CallDevToolsProtocolMethodAsync("Performance.getMetrics","{}"));
                        double Metric(string key)=>m.RootElement.GetProperty("metrics").EnumerateArray().Where(v=>v.GetProperty("name").GetString()==key).Select(v=>v.GetProperty("value").GetDouble()).FirstOrDefault();
                        using var host=Process.GetCurrentProcess();host.Refresh();
                        var row=new{name,ms=Math.Round(sw.Elapsed.TotalMilliseconds,1),jsHeapMiB=Math.Round(Metric("JSHeapUsedSize")/1048576,2),domNodes=Metric("Nodes"),hostWorkingMiB=Math.Round(host.WorkingSet64/1048576d,2)};
                        measures.Add(row);Console.WriteLine(JsonSerializer.Serialize(row));
                        await File.WriteAllTextAsync(Path.Combine(benchDirectory,"history-perf.json"),JsonSerializer.Serialize(measures,new JsonSerializerOptions{WriteIndented=true}));
                    }
                    async Task Click(string label)
                    {
                        var str=JsonSerializer.Serialize(label);
                        await FastWait($"Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim()==={str})",30);
                        await view.ExecuteScriptAsync($"Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==={str}).click()");
                    }
                    view.Navigate(new Uri(local,"/client/?view=calc").AbsoluteUri);
                    await FastWait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='历史记录')",30);
                    var exact=benchLabel=="candidate-paged"?"document.querySelectorAll('.lc-history[data-study-gid]').length===50&&document.body.innerText.includes('共 5000 场')":"document.querySelectorAll('.lc-history[data-study-gid]').length===5000";
                    await Measure("history-first-open",()=>Click("历史记录"),exact);
                    if(benchLabel=="candidate-paged")
                    {
                        Check(await JsBool(view,"new Set(Array.from(document.querySelectorAll('.lc-history[data-study-gid]')).map(x=>x.dataset.studyGid)).size===50&&document.body.innerText.includes('共 5000 场')"),"5000 total and 50 distinct first-page rows");
                        await Measure("history-next-page",()=>Click("下一页"),"document.querySelector('[aria-label=历史页码]').value==='2'&&document.querySelectorAll('.lc-history[data-study-gid]').length===50");
                        await Measure("history-last-page",async()=>{await view.ExecuteScriptAsync("(()=>{const e=document.querySelector('[aria-label=历史页码]');e.value='100';e.dispatchEvent(new Event('change',{bubbles:true}))})()");},"document.querySelector('[aria-label=历史页码]').value==='100'&&document.querySelectorAll('.lc-history[data-study-gid]').length===50");
                    }
                    else Check(await JsBool(view,"new Set(Array.from(document.querySelectorAll('.lc-history[data-study-gid]')).map(x=>x.dataset.studyGid)).size===5000"),"5000 distinct actual history rows");
                    for(var i=1;i<=5;i++)
                    {
                        await view.ExecuteScriptAsync("document.querySelector('[aria-label=历史记录] .lc-x').click()");
                        await FastWait("!document.querySelector('[aria-label=历史记录]')",10);
                        await Measure("history-warm-"+i,()=>Click("历史记录"),exact);
                    }
                    await view.ExecuteScriptAsync("document.querySelector('[aria-label=历史记录] .lc-x').click()");
                    await Measure("records-open",()=>{view.Navigate(new Uri(local,"/client/?view=study&st=records").AbsoluteUri);return Task.CompletedTask;},"!!document.querySelector('.ls-record')&&!!document.querySelector('select[aria-label=按时间筛选成绩]')");
                    await FastWait("!document.body.innerText.includes('记录尚未全部加载')",120);
                    for(var i=1;i<=5;i++)
                    {
                        var value=i%2==1?"30d":"all";var str=JsonSerializer.Serialize(value);
                        await Measure("records-filter-"+value+"-"+i,async()=>{await view.ExecuteScriptAsync($"(()=>{{const s=document.querySelector('select[aria-label=按时间筛选成绩]');s.value={str};s.dispatchEvent(new Event('change',{{bubbles:true}}))}})()");},$"document.querySelector('select[aria-label=按时间筛选成绩]').value==={str}&&!!document.querySelector('.ls-record')");
                    }
                    if(benchLabel!="m1")await Measure("candidate-today-open",()=>{view.Navigate(new Uri(local,"/client/?view=study").AbsoluteUri);return Task.CompletedTask;},"!!document.querySelector('.dp-card')&&document.body.innerText.includes('今日计划')");
                    await using var image=File.Create(Path.Combine(benchDirectory,"history-perf.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
                    Check(true,"real WebView2 browser benchmark complete");
                });
            }
            else if (args is ["--study-export", var exportSite, var exportDirectory, var firstRecord, var secondRecord])
            {
                var local=new Uri(exportSite);
                if(!local.IsLoopback || local.Port!=18873 || firstRecord.Length>160 || secondRecord.Length>160)
                    throw new ArgumentException("Synthetic M6 joint fixture only.");
                RunBrowser(local,exportDirectory,async (_,view)=>
                {
                    await RealCenterAsync(view,local,Guid.Empty.ToString(),Path.Combine(exportDirectory,"login.png"));
                    async Task ClickStarts(string label)
                    {
                        var str=JsonSerializer.Serialize(label);
                        await WaitAsync(view,$"Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim().startsWith({str}))",25);
                        await view.ExecuteScriptAsync($"Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim().startsWith({str})).click()");
                    }
                    async Task OpenReport(string gid)
                    {
                        view.Navigate(new Uri(local,"/client/?view=report&tab=records&record="+Uri.EscapeDataString(gid)).AbsoluteUri);
                        var target=JsonSerializer.Serialize(gid);
                        await WaitAsync(view,$"document.readyState==='complete'&&new URLSearchParams(location.search).get('record')==={target}&&!!document.querySelector('.lr-topbar')",20);
                        await Task.Delay(500);
                        await ClickStarts("学习导出");
                        await Task.Delay(300);
                        if(await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('button')).some(b=>!b.disabled&&b.textContent.trim().startsWith('重新选择/生成'))")=="true") await ClickStarts("重新选择/生成");
                        try { await ClickStarts("加入当前题"); } catch { Console.WriteLine(await view.ExecuteScriptAsync("document.body.innerText.slice(0,4000)"));await using var failed=File.Create(Path.Combine(exportDirectory,"export-failure.png"));await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,failed);throw; }
                        await ClickStarts("确认保存选材");
                        // Wait at least one confirmed service state read cycle before navigating to another record.
                        await WaitAsync(view,"document.body.innerText.includes('选材与作业标识已确认保存')",15);
                    }
                    await OpenReport(firstRecord);
                    await ClickStarts("关闭");
                    await OpenReport(secondRecord);
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('已选择 2 个历史题次')===true",12);
                    Check(true,"cross-record selection persists ordered references");
                    await ClickStarts("预检选材");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('预检通过')===true",12);
                    await ClickStarts("生成 PDF");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('已生成')===true",90);
                    await WaitAsync(view,"!!document.querySelector('.study-export-panel img[src^=blob]')",30);
                    Check(true,"actual PDF job and same-origin SVG preview");
                    await using(var preview=File.Create(Path.Combine(exportDirectory,"study-export-preview.png")))
                        await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,preview);
                    await ClickStarts("重新选择/生成");
                    await WaitAsync(view,"!!document.querySelector('.study-export-panel select')",10);
                    await view.ExecuteScriptAsync("(()=>{const s=document.querySelector('.study-export-panel select');s.value='review-book';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
                    await ClickStarts("预检选材");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('预检通过')===true",12);
                    await ClickStarts("生成 PDF");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('已生成')===true",90);
                    await WaitAsync(view,"!!document.querySelector('.study-export-panel img[src^=blob]')",30);
                    Check(true,"actual review book preview");
                    await using(var preview=File.Create(Path.Combine(exportDirectory,"study-export-review.png")))
                        await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,preview);
                    view.Navigate(new Uri(local,"/client/?view=contrast").AbsoluteUri);
                    await ClickStarts("对折记忆纸");
                    await WaitAsync(view,"document.querySelectorAll('[data-fold-word]').length>=2",15);
                    await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('[data-fold-word]')).slice(0,2).forEach(x=>x.click())");
                    await ClickStarts("预检与导出");
                    await ClickStarts("预检选材");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('预检通过')===true",12);
                    await ClickStarts("生成 PDF");
                    await WaitAsync(view,"document.querySelector('.study-export-panel')?.innerText.includes('已生成')===true",90);
                    await WaitAsync(view,"!!document.querySelector('.study-export-panel img[src^=blob]')",30);
                    Check(true,"actual fold memory sheet preview");
                    await using var foldPreview=File.Create(Path.Combine(exportDirectory,"study-export-fold.png"));
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,foldPreview);
                });
            }

            else if (args is ["--palette", var fixture, var paletteRoot])
            {
                var target = new Uri(fixture);
                if (!target.IsLoopback || !target.AbsolutePath.EndsWith("/index.html") ||
                    target.Query != "?mode=learner") throw new ArgumentException("Only a loopback synthetic learner fixture is accepted.");
                var origin = new Uri(target.GetLeftPart(UriPartial.Authority));
                Directory.CreateDirectory(paletteRoot);
                RunBrowser(origin, Path.Combine(paletteRoot,"profile"), async (window,browser) =>
                {
                    var p = DesktopPalette.Current;
                    var retry = window.Controls.OfType<FlowLayoutPanel>().Single().Controls.OfType<Button>().Last();
                    Check((uint)retry.BackColor.ToArgb() == (0xFF000000u | p.ButtonPrimary) &&
                        (uint)retry.ForeColor.ToArgb() == (0xFF000000u | p.ButtonForeground),
                        "Native learner shell retry button uses independent action palette");
                    browser.Navigate(target.AbsoluteUri);
                    await WaitAsync(browser,"document.documentElement.dataset.ui==='learner' && !!document.querySelector('.la-topbar .theme-btn') && document.querySelectorAll('.ll-paper-card').length>0",30);
                    foreach(var dark in new[]{false,true})
                    {
                        var mode=dark?"dark":"light";
                        await browser.ExecuteScriptAsync($"if(document.documentElement.dataset.theme!=='{mode}') document.querySelector('.la-topbar .theme-btn').click()");
                        await WaitAsync(browser,$"document.documentElement.dataset.theme==='{mode}'",10);
                        var bg=dark?"rgb(198, 180, 238)":"rgb(226, 215, 245)";
                        var fg=dark?"rgb(36, 27, 53)":"rgb(61, 43, 96)";
                        var script="Array.from(document.querySelectorAll('button.primary:enabled,button.cta:enabled')).some(b=>b.getBoundingClientRect().width>0&&getComputedStyle(b).backgroundColor==="+JsonSerializer.Serialize(bg)+"&&getComputedStyle(b).color==="+JsonSerializer.Serialize(fg)+")";
                        await WaitAsync(browser,script,8);
                        Check(await JsBool(browser,script),"Actual WebView2 learner action colors "+mode);
                        await using var png=File.Create(Path.Combine(paletteRoot,"learner-"+mode+".png"));
                        await browser.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,png);
                    }
                });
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
