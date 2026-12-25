using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using QBank.Lecture;
using QBank.Rendering;
using System.Net.Http.Json;
using System.Net.Http.Headers;
using System.Diagnostics;
using System.Net.Sockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using QBank.Server.Data;
using QBank.Server.Endpoints.Auth;
using QBank.Server.Endpoints.Content;
using QBank.Server.Storage;

internal static class Program
{
    private static int assertions;
    private static readonly string key=FormulaContract.Key("x+1",false);
    private const string Svg="<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 30 20' width='30' height='20'><g transform='translate(2 1)' fill='#111111'><path d='M 0 0 L 10 0 L 10 12 Z'/><rect x='12' y='6' width='8' height='2'/></g></svg>";
    [STAThread]
    private static int Main(string[] args)
    {
        var app=new Application{ShutdownMode=ShutdownMode.OnExplicitShutdown};
        app.Startup+=async(_,_)=>{
            try{await Run(args);Console.WriteLine($"PASS {assertions} Windows PPT assistant and shared contract assertions");app.Shutdown(0);}
            catch(Exception e){Console.Error.WriteLine(e);app.Shutdown(1);}
        };
        return app.Run();
    }
    private static void Assert(bool condition,string msg){if(!condition)throw new Exception("FAIL: "+msg);assertions++;Console.WriteLine("PASS "+msg);}
    private static void Reject(Action action,string name){try{action();}catch{Assert(true,name);return;}throw new Exception("FAIL: "+name);}
    private static async Task RejectAsync(Func<Task> action,string name){try{await action();}catch{Assert(true,name);return;}throw new Exception("FAIL: "+name);}
    private static Question Q(string gid,int pos)=>new(gid,"p1",pos,"single","**测试原生题干** $x+1$\n\n![测试图片](/v1/files/img-test)\n\n| 列A | 列B |\n| --- | --- |\n| 数据 | 2 |","材料表格与文字",JsonSerializer.SerializeToElement(new[]{new{key="A",text="选项A"},new{key="B",text="选项B"}}),"B","解析推导","",false);
    private static async Task Run(string[] args)
    {
        var origin=LaunchTicket.NormalizeOrigin("HTTP://127.0.0.1:8787/");
        var profile=LaunchTicket.ProfileFor(origin);
        var random=LaunchTicket.Base64Url(new byte[32]);
        var ticket=LaunchTicket.Parse($"qbank-lecture://launch?v=1&profile={profile}&ticket={random}");
        Assert(ticket.Profile==profile&&ticket.Ticket==random,"严格 URI 解码、profile SHA256");
        Reject(()=>LaunchTicket.NormalizeOrigin("http://evil.example"),"远端 HTTP 拒绝");
        Reject(()=>LaunchTicket.NormalizeOrigin("https://user:pass@example.org"),"origin 用户信息拒绝");
        Reject(()=>LaunchTicket.NormalizeOrigin("https://example.org/web/"),"origin 路径拒绝");
        Reject(()=>LaunchTicket.Parse($"qbank-lecture://launch?v=1&profile={profile}&ticket={random}&url=http://evil"),"额外启动参数拒绝");
        Reject(()=>LaunchTicket.Parse($"qbank-lecture://launch?v=1&profile={profile}&ticket={random[..42]}A#"),"无效启动 URI 拒绝");
        var fake=new FakeCenter();using var client=new CenterClient(origin,fake);
        await client.LoginAsync("test-user","synthetic-password");
        Assert(client.Session!.AccountId=="test-account","中心独立登录取得稳定账号");
        var target=await client.Redeem(ticket);
        Assert(target.PaperGid=="p1"&&target.QuestionGid=="q2"&&fake.Redeemed,"真实 HTTP 客户端协议路径/请求体正确");
        await RejectAsync(()=>client.Redeem(ticket with{Profile=LaunchTicket.ProfileFor(new Uri("https://other.example"))}),"不匹配 profile 不请求兑换");
        await RejectAsync(()=>client.Media("https://evil.example/v1/files/x"),"图片不能建立跨域请求");
        Assert(NativeSvg.Parse(Svg) is DrawingImage,"安全几何 SVG 由原生 WPF 绘制");
        Assert(NativeSvg.Parse("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>") is null,"SVG 脚本拒绝");
        var qr=new NativeQuestionRenderer(client);
        var page=await qr.Build(Q("q1",0),"question",1);
        var same=await qr.Build(Q("q1",0),"question",1);
        Assert(page.Height>=563&&page.Geometry==same.Geometry,"qtext-v1 固定逻辑布局重复稳定");
        var rows=((StackPanel)page.Content).Children.OfType<Grid>().Where(g=>g.ColumnDefinitions.Count==2&&g.Children.Count==2&&g.Children[0] is TextBlock t&&t.Text.EndsWith(".")).ToArray();
        Assert(rows.Length==2&&rows.All(g=>g.Children[0] is TextBlock&&g.Children[1] is StackPanel&&Grid.GetColumn(g.Children[1])==1),"Native choice labels and content share one row");
        var multi=Q("q1",0) with { Options=JsonSerializer.SerializeToElement(new[]{new{key="A",text="First paragraph\n\n| A | B |\n| --- | --- |\n| C | D |\n\n![img](/v1/files/img-test)"}}) };
        var multiPage=await qr.Build(multi,"question",1);
        var multiRow=((StackPanel)multiPage.Content).Children.OfType<Grid>().Last();
        Assert(multiRow.Children[1] is StackPanel body&&body.Children.Count>=3&&multiPage.Geometry!=page.Geometry,"Multiblock choices retain table/image and geometry revision");
        Assert(fake.FormulaRequests>0&&fake.MediaRequests>0,"公式及图像使用中心授权资源接口");
        var fp=new string('a',64);
        var authored=new {version=1,questionId="q1",contentVersion=fp,steps=new[]{new LessonStep("shown","STEM"),new LessonStep("hidden","FREE",Hidden:true),new LessonStep("reveal","ANSWER",ShowAnswer:true)}};
        var savedPlan=LessonPlayback.Resolve(Q("q1",0),fp,new(JsonSerializer.SerializeToElement(authored,Contract.Json),fp));
        Assert(savedPlan.Saved&&savedPlan.Steps.Select(x=>x.StepId).SequenceEqual(new[]{"shown","reveal"}),"saved plan excludes hidden steps");
        var stalePlan=LessonPlayback.Resolve(Q("q1",0),new string('b',64),new(JsonSerializer.SerializeToElement(authored,Contract.Json),fp));
        Assert(!stalePlan.Saved&&stalePlan.Steps.Any(x=>x.StepId=="stem"),"stale authored fingerprint falls back to default steps");
        var hiddenPlan=LessonPlayback.Resolve(Q("q1",0),fp,new(JsonSerializer.SerializeToElement(new{version=1,questionId="q1",contentVersion=fp,steps=new[]{new LessonStep("hidden","FREE",Hidden:true)}},Contract.Json),fp));
        Assert(hiddenPlan.Saved&&hiddenPlan.Steps.Length==0,"all-hidden authored plan does not reintroduce default hidden content");
        var secretQ=Q("q1",0) with {Answer="REFERENCE-ONLY"};
        var unrevealed=await qr.Build(secretQ,"question",1,step:new LessonStep("answer","ANSWER",ShowAnswer:false));
        var revealed=await qr.Build(secretQ,"question",1,step:new LessonStep("answer","ANSWER",ShowAnswer:true));
        Assert(!VisualText(unrevealed.Content).Contains("REFERENCE-ONLY")&&VisualText(revealed.Content).Contains("REFERENCE-ONLY"),"explicit answer reveal protects actual answer");
        var firstStep=Scope.NativeLesson("p1","","q1",new("step","FREE",Text:"first"),fp,"geometry");
        var changedStep=Scope.NativeLesson("p1","","q1",new("step","FREE",Text:"changed"),fp,"geometry");
        Assert(firstStep.PageKey==changedStep.PageKey&&firstStep.ContentFingerprint!=changedStep.ContentFingerprint,"changing lesson body creates a different ink fingerprint");
        var root=Path.Combine(Path.GetTempPath(),"qbank-lecture-test-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var pptRoot=Path.Combine(root,"ppt-test");Directory.CreateDirectory(pptRoot);
        using(var wire=new MemoryStream())
        {
            var request=new ExportRequest("http://127.0.0.1:8787","fake-account","test","fake-token",0,"p1","q1",false,true,"KWPP.Application","test.pptx",false);
            ExportWire.WriteRequest(wire,request);wire.Position=0;
            Assert(request==ExportWire.ReadRequest(wire),"bounded worker request round trip");
            Assert(ExportWire.ParseResult(ExportWire.Result(new(true,2,"ok"))).Pages==2,"structured worker result");
        }
                var pptContext=await client.Context("p1","q2");
        var pptPages=await PptDeckExport.Render(client,[Q("q1",0),Q("q2",1)],pptRoot,true,false,pptContext);
        Assert(pptPages.Count>=6&&pptPages.All(p=>new FileInfo(p.File).Length>100&&p.Width>0&&p.Height>0),"Native PPT deck pages include media and separate answer/analysis slides");
        var slices=PptDeckExport.Slices(page);
        Assert(slices[0].Top==0&&Math.Abs(slices.Sum(x=>x.Height)-page.Height)<.1&&slices.Zip(slices.Skip(1),(a,b)=>a.Bottom==b.Top).All(x=>x),"PPT pagination covers entire native question without gaps");
        if(args.Contains("--ppt-office-smoke"))
        {
            foreach(var host in OfficePptSession.Available())
            {
                var path=Path.Combine(pptRoot,host+".pptx");
                using(var office=new OfficePptSession(host))office.Export(pptPages,path);
                using(var zip=System.IO.Compression.ZipFile.OpenRead(path))
                {
                    Assert(zip.Entries.Count(e=>System.Text.RegularExpressions.Regex.IsMatch(e.FullName,@"^ppt/slides/slide\d+\.xml$"))==pptPages.Count,"actual "+host+" exported valid slide count");
                    Assert(zip.Entries.Any(e=>e.FullName.StartsWith("ppt/media/")),"actual "+host+" embedded rendered images");
                }
                using(var office=new OfficePptSession(host))
                {
                    office.OpenShow(path,true);
                    await Task.Delay(350);
                    Assert(office.Alive&&office.Count==pptPages.Count,"actual "+host+" started real windowed slide show");
                    office.Go(2);Assert(office.Current==2,"actual "+host+" page navigation");
                    using(var attached=new OfficePptSession(host))
                    {
                        Assert(attached.RunningShows().Contains(path,StringComparer.OrdinalIgnoreCase),"actual "+host+" enumerates running specified document");
                        attached.Attach(path);Assert(attached.Current==2&&attached.Alive,"attach to existing exact show without launching another copy");
                    }
                    try{var thumbnail=Path.Combine(pptRoot,host+".png");office.ExportSlide(2,thumbnail,320);Assert(new FileInfo(thumbnail).Length>0,"actual "+host+" slide thumbnail export");}
                    catch{Console.WriteLine("Host thumbnail export unavailable: "+host);}
                    office.Pointer(2);
                    Console.WriteLine("PPT native pointer color available: "+office.Color(118,100,160));
                    office.Pointer(1);office.Erase();
                    office.Blank();Assert(office.State==3,"actual "+host+" black screen");
                    Reject(()=>office.Go(1),"black screen blocks helper navigation");
                    office.Blank();Assert(office.State==1,"actual "+host+" restore");
                    office.End();
                }
                Console.WriteLine("PPT EVIDENCE "+path);
            }
        }
        // The old native player and its window-specific ink engine must not ship.
        var assembly=typeof(PptDeckExport).Assembly;
        foreach(var obsolete in new[]{"LectureWindow","LectureProjectionSurface","LectureProjectionWindow","LectureStageDock","LectureStageAppearance","LectureCatalog","InkSurface","AnnotationRepository","DraftStore","PptAssistantWindow","PptFloatingTools","PptInkOverlay","PptBoardWindow","TeachingAidLayer"})
            Assert(assembly.GetType("QBank.Lecture."+obsolete)==null,"old desktop player type removed: "+obsolete);
        var scope=Scope.Board("p1",12);
        var doc=AnnotationDoc.Empty(480,true);
        doc.Strokes.Add(new(){Points=[[.2,.3],[.4,.5]]});
        var saved=await client.Write(scope,0,doc);
        Assert(saved.Rev==1&&(await client.Read(scope)).Annotation!.Payload.Strokes.Count==1,"legacy server board contract remains readable and writable");
        await RejectAsync(()=>client.Write(scope,0,doc),"legacy server board stale revision rejected");
        Assert(Scope.Board("p1",1).PageKey=="paper-whiteboard:v1"&&Scope.Board("p1",12).PageKey=="paper-whiteboard:v1:12","shared Web board identifiers unchanged");
        var native=Scope.Native("p1","q1","question","fp","geometry");
        Assert(native.PageKey=="native:question:layout-v1"&&native!=scope,"historic native annotation key unchanged");
        await RealCenter(root,args);
        Console.WriteLine("测试草稿及截图目录："+root);
    }


    private static async Task RealCenter(string root,string[] args)
    {
        // Full compiled server, real loopback Kestrel. All data, accounts and media are created under the
        // temporary synthetic test root. No production credentials, addresses, or database configuration.
        int opt=Array.IndexOf(args,"--server-dll");
        if(opt<0||opt+1>=args.Length){Console.WriteLine("SKIP live server process (pass --server-dll PATH)");return;}
        var dll=Path.GetFullPath(args[opt+1]);if(Path.GetFileName(dll)!="QBank.Server.dll"||!File.Exists(dll))throw new InvalidDataException("Invalid test server assembly");
        var temp=Path.Combine(root,"isolated-server");Directory.CreateDirectory(temp);
        var dbFile=Path.GetFullPath(Path.Combine(temp,"test.sqlite"));var media=Path.Combine(temp,"media");
        var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();int port=((IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();
        if(port==8787)throw new InvalidOperationException("拒绝使用正式端口");
        var origin=new Uri($"http://127.0.0.1:{port}");
        string admin="lecture-test-"+Guid.NewGuid().ToString("N"),pwd=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
        var si=new ProcessStartInfo("dotnet"){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=temp,RedirectStandardOutput=true,RedirectStandardError=true};
        foreach(var k in si.Environment.Keys.Where(k=>k.StartsWith("Db__",StringComparison.OrdinalIgnoreCase)||k.StartsWith("Backup__",StringComparison.OrdinalIgnoreCase)||k.StartsWith("Files__",StringComparison.OrdinalIgnoreCase)||k.StartsWith("QBANK_",StringComparison.OrdinalIgnoreCase)).ToArray())si.Environment.Remove(k);
        si.Environment["QBANK_ADMIN_ID"]=admin;si.Environment["QBANK_ADMIN_PASSWORD"]=pwd;
        foreach(var a in new[]{dll,"--Db:Provider=sqlite","--Db:Path="+dbFile,"--Files:Path="+media,"--urls="+origin.GetLeftPart(UriPartial.Authority),"--Discovery:Enabled=false","--Discovery:MdnsEnabled=false"})si.ArgumentList.Add(a);
        using var process=Process.Start(si)??throw new InvalidOperationException("Unable to start test server");
        // Drain output without logging credentials.
        var output=process.StandardOutput.ReadToEndAsync();var errors=process.StandardError.ReadToEndAsync();
        try
        {
            using(var probe=new HttpClient{Timeout=TimeSpan.FromSeconds(1)})
            {
                bool ready=false;
                for(int n=0;n<60&&!process.HasExited;n++)
                {
                    try{using var r=await probe.GetAsync(new Uri(origin,"/healthz"));if(r.IsSuccessStatusCode&&File.Exists(dbFile)){ready=true;break;}}catch{}
                    await Task.Delay(200);
                }
                if(!ready)throw new InvalidOperationException("隔离服务启动未就绪；exit="+(process.HasExited?process.ExitCode:-1));
            }
            using var client=new CenterClient(origin);using var other=new CenterClient(origin);await client.LoginAsync(admin,pwd);
            // Seed exclusively into the newly created isolated SQLite file; never uses an inherited connection string.
            var options=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(new SqliteConnectionStringBuilder{DataSource=dbFile}.ToString()).Options;
            string otherId="other-"+Guid.NewGuid().ToString("N");
            using(var db=new QBankDbContext(options))
            {
                Assert(db.Database.IsSqlite()&&Path.GetFullPath(db.Database.GetDbConnection().DataSource)==dbFile,"独立 SQLite 路径核验");
                Assert(await db.Accounts.AnyAsync(a=>a.Id==client.Session!.AccountId&&a.Identifier==admin),"临时随机账号已由独立 Server 创建");
                db.Accounts.Add(new QBank.Server.Data.Entities.Account{Id=otherId,Identifier=otherId,PasswordHash=Accounts.HashPassword(pwd)});
                db.Libraries.Add(new QBank.Server.Data.Entities.Library{Gid="test-lib",AccountId=client.Session!.AccountId,Name="隔离题库"});
                db.PaperSets.Add(new QBank.Server.Data.Entities.PaperSet{Gid="test-set",LibraryGid="test-lib",Title="隔离套卷"});
                db.Papers.Add(new QBank.Server.Data.Entities.Paper{Gid="real-p1",SetGid="test-set",Name="隔离试卷（禁止学习端下载）",Published=true,AllowDownload=false});
                db.Questions.Add(new QBank.Server.Data.Entities.Question{Gid="real-q1",PaperGid="real-p1",Position=0,Stem="隔离试题：2+2=?",OptionsJson="""[{"key":"A","text":"4"},{"key":"B","text":"5"}]""",Answer="A",Analysis="2+2=4"});
                await db.SaveChangesAsync();
            }
            // Establish a frozen historical question, then change its live source.
            using(var db=new QBankDbContext(options))
            {
                var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                var q=await db.Questions.SingleAsync(q=>q.Gid=="real-q1");
                q.Type="single";q.Stem="FROZEN-ORIGINAL 2+2=?";q.Keywords="历史知识点";q.Answer="A";q.Analysis="FROZEN-ANALYSIS";
                db.Records.Add(new QBank.Server.Data.Entities.RecordRow{Gid="real-record",AccountId=client.Session!.AccountId,PaperGid="real-p1",PaperName="历史冻结原卷",Name="历史测验",Status="submitted",SubmittedAt=now,Score=1,FullScore=2});
                db.RecordAnswers.Add(new QBank.Server.Data.Entities.RecordAnswerRow{RecordGid="real-record",QuestionGid="real-q1",Position=0,UserAnswer="A",Earned=1,Full=1,Correct=1});
                await QBank.Server.Domain.RecordEvidence.FreezeQuestionAsync(db,"real-record",q,0,now);
                q.Stem="LIVE-REVISED 3+3=?";q.Answer="B";q.Analysis="LIVE-ANALYSIS";
                db.Questions.Add(new QBank.Server.Data.Entities.Question{Gid="real-q2",PaperGid="real-p1",Position=1,Type="single",Stem="LIVE-DO-NOT-SHOW",OptionsJson="[]",Answer="Z"});
                db.RecordAnswers.Add(new QBank.Server.Data.Entities.RecordAnswerRow{RecordGid="real-record",QuestionGid="real-q2",Position=1,UserAnswer="RECORDED-RESPONSE",Earned=0,Full=1});
                var legacy=new QBank.Server.Data.Entities.Question{Gid="real-q3",PaperGid="real-p1",Position=2,Type="single",Stem="LEGACY-FROZEN-QUESTION",OptionsJson="""[{"k":"A","t":"LEGACY-FROZEN-OPTION"},{"k":"B","t":"旧B"}]""",Answer="A"};
                db.Questions.Add(legacy);
                db.RecordAnswers.Add(new QBank.Server.Data.Entities.RecordAnswerRow{RecordGid="real-record",QuestionGid="real-q3",Position=2,UserAnswer="A",Earned=1,Full=1,Correct=1});
                await QBank.Server.Domain.RecordEvidence.FreezeQuestionAsync(db,"real-record",legacy,2,now);
                legacy.Stem="LIVE-LEGACY-NEVER";legacy.OptionsJson="""[{"key":"A","text":"LIVE-OPTION-NEVER"}]""";
                db.Questions.Add(new QBank.Server.Data.Entities.Question{Gid="real-q4",PaperGid="real-p1",Position=3,Type="single",Stem="LIVE-CORRUPT-NEVER"});
                db.RecordAnswers.Add(new QBank.Server.Data.Entities.RecordAnswerRow{RecordGid="real-record",QuestionGid="real-q4",Position=3,UserAnswer="B",Full=1});
                db.RecordQuestionSnapshots.Add(new QBank.Server.Data.Entities.RecordQuestionSnapshotRow{RecordGid="real-record",QuestionGid="real-q4",Position=3,SchemaVersion=1,ContentJson="not-json",ContentFingerprint=new string('b',64)});
                await db.SaveChangesAsync();
            }
            await other.LoginAsync(otherId,pwd);
            using var web=new HttpClient{BaseAddress=origin};
            web.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",client.Session!.AccessToken);
            using var issued=await web.PostAsJsonAsync("/v1/editor/lecture-launches",new{paperGid="real-p1",questionGid="real-q1",lessonStep=-1});
            issued.EnsureSuccessStatusCode();
            var json=await issued.Content.ReadFromJsonAsync<JsonElement>();
            var ticket=LaunchTicket.Parse("qbank-lecture://launch?v=1&profile="+LaunchTicket.ProfileFor(origin)+"&ticket="+json.GetProperty("ticket").GetString());
            Assert(!json.TryGetProperty("accessToken",out _),"真实 Server 票据不返回权限令牌");
            await RejectAsync(()=>other.Redeem(ticket),"真实 Server 跨账号 ticket 拒绝且未消费");
            var target=await client.Redeem(ticket);
            Assert(target.PaperGid=="real-p1"&&target.QuestionGid=="real-q1","真实 Server 创建 ticket→桌面认证兑换成功");
            await RejectAsync(()=>client.Redeem(ticket),"真实 Server 消费后重放拒绝");
            var ctx=await client.Context(target.PaperGid,target.QuestionGid);
            Assert(ctx.PaperGid==target.PaperGid&&ctx.Fingerprints.ContainsKey(target.QuestionGid),"真实中心试卷指纹与卷题定位响应");
            Assert((await client.Papers()).Papers.Any(x=>x.Gid=="real-p1"),"真实编辑端列表保留已发布但不准学习端下载的卷");
            var paper=await client.Paper(target.PaperGid);
            Assert(paper.Published&&paper.Questions[0].Gid=="real-q1","真实编辑端读取禁下载卷题");
            var doc=AnnotationDoc.Empty(480,true);doc.Strokes.Add(new(){Points=[[.1,.2],[.4,.6]],Width=3,Color="#7C3AED"});
            var board=Scope.Board(target.PaperGid,12);
            var save=await client.Write(board,0,doc);
            using var readback=new CenterClient(origin);await readback.LoginAsync(admin,pwd);
            var loaded=await readback.Read(board);
            Assert(save.Rev==1&&loaded.Annotation!.Payload.Strokes.Count==1,"真实批注 API 共享第12板笔迹写入读回");
            await RejectAsync(()=>other.Read(board),"真实 API 跨账号白板读取拒绝");
            var realDeck=Path.Combine(root,"real-ppt");Directory.CreateDirectory(realDeck);
            var renderPages=await PptDeckExport.Render(client,[paper.Questions[0]],realDeck,false,false,ctx);
            Assert(renderPages.Count>0&&renderPages.All(x=>File.Exists(x.File)&&x.Label.Contains("题面")),"real server published paper exports question-only PPT images");
                        // Saved lecture currently binds to the revised question, but never to the historical snapshot.
            var script=new{version=1,questionId="real-q1",contentVersion=ctx.Fingerprints["real-q1"],updatedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                steps=new[]{
                    new LessonStep("stem","STEM","题目",ShowMaterial:true),
                    new LessonStep("hidden","FREE","隐藏步骤","HIDDEN-SENTINEL",Hidden:true),
                    new LessonStep("option_a","OPTION","选项 A",OptionKey:"A"),
                    new LessonStep("answer","ANSWER","正确答案",ShowAnswer:true,Script:"讲稿测试")
                }};
            using(var saved=await web.PutAsJsonAsync("/v1/lessons/real-q1",new{script}))saved.EnsureSuccessStatusCode();
            using var lessonIssued=await web.PostAsJsonAsync("/v1/editor/lecture-launches",new{paperGid="real-p1",questionGid="real-q1",lessonStep=1});
            lessonIssued.EnsureSuccessStatusCode();
            var lessonJson=await lessonIssued.Content.ReadFromJsonAsync<JsonElement>();
            var stepTicket=LaunchTicket.Parse("qbank-lecture://launch?v=1&profile="+LaunchTicket.ProfileFor(origin)+"&ticket="+lessonJson.GetProperty("ticket").GetString());
            var stepTarget=await client.Redeem(stepTicket);
            Assert(stepTarget.LessonStep==1&&stepTarget.QuestionGid=="real-q1","real ticket retains requested lesson step");
            var liveQuestion=paper.Questions[0];
            var plan=LessonPlayback.Resolve(liveQuestion,ctx.Fingerprints["real-q1"],await client.Lesson("real-q1"));
            Assert(plan.Saved&&plan.Steps.Select(x=>x.StepId).SequenceEqual(new[]{"stem","option_a","answer"}),"real server authored plan excludes hidden step");
            var scriptFolder=Path.Combine(realDeck,"script");Directory.CreateDirectory(scriptFolder);
            var scriptPages=await PptDeckExport.Render(client,[liveQuestion],scriptFolder,false,true,ctx);
            Assert(scriptPages.Count>0&&scriptPages.All(x=>!x.Label.Contains("正确答案")&&!x.Label.Contains("隐藏步骤")),"question-only authored export excludes answer and hidden steps");
            int helper=Array.IndexOf(args,"--aot-assistant");
            if(helper>=0&&helper+1<args.Length)
            {
                var evidence=Path.Combine(root,"native-aot-worker");Directory.CreateDirectory(evidence);
                string targetPpt=Path.Combine(evidence,"real-worker.pptx");
                var session=client.Session!;
                var request=new ExportRequest(origin.GetLeftPart(UriPartial.Authority),session.AccountId,session.Identifier,session.AccessToken,session.ExpiresAt,"real-p1","real-q1",false,false,"KWPP.Application",targetPpt,false);
                var psi=new ProcessStartInfo(args[helper+1]){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};psi.ArgumentList.Add("--smoke-export");psi.ArgumentList.Add(evidence);
                using var child=Process.Start(psi)!;
                var outRead=child.StandardOutput.ReadToEndAsync();var errRead=child.StandardError.ReadToEndAsync();
                ExportWire.WriteRequest(child.StandardInput.BaseStream,request);
                using var timeout=new CancellationTokenSource(TimeSpan.FromMinutes(3));
                try{await child.WaitForExitAsync(timeout.Token);}catch{if(!child.HasExited)child.Kill();throw;}
                await outRead;await errRead;
                var result=File.ReadAllText(Path.Combine(evidence,"result.txt"));
                Assert(result.Contains("PASS actual AOT assistant")&&result.TrimEnd().EndsWith("PASS")&&File.Exists(targetPpt),"isolated real Server → NativeAOT → child worker → PPTX");
                using var zip=System.IO.Compression.ZipFile.OpenRead(targetPpt);
                Assert(zip.Entries.Any(e=>e.FullName.StartsWith("ppt/media/")),"isolated export embeds rendered question");
                string centerEvidence=Path.Combine(evidence,"center");Directory.CreateDirectory(centerEvidence);
                using var issue=await web.PostAsJsonAsync("/v1/editor/lecture-launches",new{paperGid="real-p1",questionGid="real-q1",lessonStep=-1});
                issue.EnsureSuccessStatusCode();var tokenJson=await issue.Content.ReadFromJsonAsync<JsonElement>();string token=tokenJson.GetProperty("ticket").GetString()!;
                var p2=new ProcessStartInfo(args[helper+1]){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};p2.ArgumentList.Add("--smoke-center");p2.ArgumentList.Add(centerEvidence);
                using(var child2=Process.Start(p2)!)
                {
                    var o2=child2.StandardOutput.ReadToEndAsync();var e2=child2.StandardError.ReadToEndAsync();
                    using(var w=new BinaryWriter(child2.StandardInput.BaseStream,Encoding.UTF8,true)){w.Write(origin.GetLeftPart(UriPartial.Authority));w.Write(admin);w.Write(pwd);w.Write("qbank-lecture://launch?v=1&profile="+LaunchTicket.ProfileFor(origin)+"&ticket="+token);w.Write("real-p1");w.Flush();}
                    using var ct2=new CancellationTokenSource(TimeSpan.FromSeconds(60));try{await child2.WaitForExitAsync(ct2.Token);}catch{if(!child2.HasExited)child2.Kill();throw;}await o2;await e2;
                    var centerResult=File.ReadAllText(Path.Combine(centerEvidence,"result.txt"));
                    Assert(centerResult.Contains("PASS NativeAOT web launch ticket redemption")&&centerResult.TrimEnd().EndsWith("PASS"),"real NativeAOT login, published paper list and web launch ticket");
                }
                                Console.WriteLine("AOT WORKER EVIDENCE "+evidence);
            }
                        var goodRecord=await client.Record("real-record");
            var historyContext=await client.HistoryContext("real-record");
            var frozenRows=HistoryPlayback.Questions(goodRecord,historyContext);
            Assert(frozenRows[0].History!.Verified&&frozenRows[0].Stem.Contains("FROZEN-ORIGINAL")&&frozenRows[0].Answer=="A","actual frozen question fingerprint verifies against server record detail");
            Assert(!frozenRows[1].History!.Verified&&!frozenRows[1].Stem.Contains("LIVE-DO-NOT-SHOW")&&frozenRows[1].History!.UserAnswer=="RECORDED-RESPONSE","missing snapshot never shows live fallback");
            Assert(goodRecord.Answers[1].Stem==""&&goodRecord.Answers[1].SnapshotAvailable==false,"strict endpoint eliminates live fallback at server boundary");
            Assert(frozenRows[2].History!.Verified&&frozenRows[2].History!.ServerFrozenLegacy&&frozenRows[2].Stem=="LEGACY-FROZEN-QUESTION"&&frozenRows[2].Choices().First().Text=="LEGACY-FROZEN-OPTION","strict endpoint recovers old k/t snapshot with genuine frozen options");
            Assert(frozenRows[2].History!.Fingerprint==goodRecord.Answers[2].SnapshotContentDigest&&frozenRows[2].History!.Fingerprint!=goodRecord.Answers[2].SnapshotFingerprint,"legacy annotation uses raw immutable snapshot digest");
            Assert(!frozenRows[3].History!.Verified&&goodRecord.Answers[3].Stem==""&&goodRecord.Answers[3].SnapshotAvailable==false,"malformed frozen data cannot fall back to live question");
            Assert((await client.Records()).Records.Any(x=>x.Gid=="real-record"&&x.Finalized),"actual record list discovers completed history");
            await RejectAsync(()=>other.Record("real-record"),"foreign account cannot read record");
            await RejectAsync(()=>other.HistoryContext("real-record"),"foreign account cannot read snapshot context");
            // Preserve the shared historical API and rendering contract without the old playback window.
            var historicalRenderer=new NativeQuestionRenderer(client);
            var historicAnswer=await historicalRenderer.Build(frozenRows[0],"answer",1);
            Assert(VisualText(historicAnswer.Content).Contains("历史作答")&&VisualText(historicAnswer.Content).Contains("1 / 1"),"historical rendering preserves original response and score");
            var historyScope=Scope.HistoryBoard("real-p1","real-record",12);
            Assert((await client.Read(historyScope)).Annotation is null,"historical board excludes current-paper ink");
            var historyDoc=AnnotationDoc.Empty(480,true);historyDoc.Strokes.Add(new(){Points=[[.2,.3],[.4,.5]]});
            await client.Write(historyScope,0,historyDoc);
            Assert((await client.Read(historyScope)).Annotation!.Payload.Strokes.Count==1&&(await client.Read(board)).Annotation!.Payload.Strokes.Count==1,"actual history and paper board rows independent");
            await RejectAsync(()=>other.Read(historyScope),"foreign account cannot read historical board");
            var unverified=await historicalRenderer.Build(frozenRows[1],"question",2);
            Assert(!VisualText(unverified.Content).Contains("LIVE-DO-NOT-SHOW")&&VisualText(unverified.Content).Contains("RECORDED-RESPONSE"),"unverified history cannot show current question content");
            Console.WriteLine("ISOLATED HTTP PORT "+port+" (discovery disabled; temporary SQLite)");
        }
        finally
        {
            if(!process.HasExited){process.Kill(entireProcessTree:true);await process.WaitForExitAsync();}
            await output;await errors;
        }
    }
    private static string VisualText(DependencyObject root)
    {
        var text=root is TextBlock b?new System.Windows.Documents.TextRange(b.ContentStart,b.ContentEnd).Text:"";
        for(int i=0;i<VisualTreeHelper.GetChildrenCount(root);i++)text+=" "+VisualText(VisualTreeHelper.GetChild(root,i));
        return text;
    }
    private sealed class FakeCenter:HttpMessageHandler
    {
        private readonly Dictionary<Scope,AnnotationRow> stored=new();
        public bool Redeemed;
        public int FormulaRequests,MediaRequests;
        private static HttpResponseMessage Json<T>(T data,HttpStatusCode code=HttpStatusCode.OK)=>new(code){Content=new StringContent(JsonSerializer.Serialize(data,Contract.Json),Encoding.UTF8,"application/json")};
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            var path=request.RequestUri!.AbsolutePath;
            if(path=="/v1/auth/login")return Json(new LoginResult("test-account","test-user","synthetic-token",0));
            if(request.Headers.Authorization?.Parameter!="synthetic-token")return Json(new{error="unauthorized"},HttpStatusCode.Unauthorized);
            if(path=="/v1/editor/lecture-launches/redeem")
            {
                var body=JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));Redeemed=body.RootElement.TryGetProperty("ticket",out var t)&&t.GetString()!.Length==43&&body.RootElement.EnumerateObject().Count()==1;
                return Json(new LaunchTarget("p1","q2",-1));
            }
            if(path=="/v1/editor/papers")return Json(new PaperList([new("p1","测试试卷",true,false)]));
            if(path=="/v1/editor/papers/p1")return Json(new Paper("p1","测试试卷",true,[Q("q1",0),Q("q2",1)]));
            if(path=="/v1/editor/annotation-context")return Json(new AnnotationContext("p1","q2","p1",new(){["q1"]="fp1",["q2"]="fp2"}));
            if(path=="/v1/rendering/formulas")
            {FormulaRequests++;return Json(new FormulaBatchResult([new(){Key=key,Tex="x+1",Status="ready"}]));}
            if(path=="/v1/rendering/formulas/"+key)return new HttpResponseMessage(HttpStatusCode.OK){Content=new StringContent(Svg,Encoding.UTF8,"image/svg+xml")};
            if(path=="/v1/files/img-test")
            {MediaRequests++;return new HttpResponseMessage(HttpStatusCode.OK){Content=new StringContent(Svg,Encoding.UTF8,"image/svg+xml")};}
            if(path=="/v1/editor/annotations")
            {
                if(request.Method==HttpMethod.Get)
                {
                    var d=request.RequestUri.Query.TrimStart('?').Split('&',StringSplitOptions.RemoveEmptyEntries).Select(x=>x.Split('=',2)).ToDictionary(a=>a[0],a=>Uri.UnescapeDataString(a[1]));
                    string P(string k)=>d.GetValueOrDefault(k,"");
                    var scope=new Scope(P("paperGid"),P("recordGid"),P("questionGid"),P("pageKey"),int.Parse(P("lessonStep")),P("contentFingerprint"));
                    stored.TryGetValue(scope,out var row); return Json(new AnnotationRead(row,row?.Rev??0));
                }
                var body=JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));var root=body.RootElement;
                var s=JsonSerializer.Deserialize<Scope>(root.GetProperty("scope"),Contract.Json)!;stored.TryGetValue(s,out var before);
                var rev=root.GetProperty("baseRev").GetInt32();
                if(rev!=(before?.Rev??0))return Json(new{error="conflict"},HttpStatusCode.Conflict);
                var doc=JsonSerializer.Deserialize<AnnotationDoc>(root.GetProperty("payload"),Contract.Json)!;
                var saved=new AnnotationRow("annotation",rev+1,doc);stored[s]=saved;return Json(new AnnotationWrite(true,saved,saved.Rev));
            }
            return Json(new{error="not found"},HttpStatusCode.NotFound);
        }
    }
}
