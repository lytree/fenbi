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
            try{await Run(args);Console.WriteLine($"PASS {assertions} independent native lecture assertions");app.Shutdown(0);}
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
        var drafts=new DraftStore(root,origin,"test-account");var other=new DraftStore(root,origin,"other-account");
        var scope=Scope.Board("p1",1);
        var doc=AnnotationDoc.Empty(Contract.BoardHeight,true);
        doc.TextNotes.Add(new(){Text="仅用于测试的秘密草稿",X=.3,Y=.4});
        drafts.Save(scope,0,doc);
        Assert(drafts.Load(scope)?.Payload.TextNotes[0].Text==doc.TextNotes[0].Text,"DPAPI 草稿重启读回");
        Assert(!Encoding.UTF8.GetString(File.ReadAllBytes(drafts.FileFor(scope))).Contains(doc.TextNotes[0].Text),"草稿文件不含明文笔迹文字");
        Assert(other.Load(scope)==null&&drafts.Load(Scope.Board("p2",1))==null,"账号与试卷独立草稿");
        Assert(Enumerable.Range(1,12).Select(p=>Scope.Board("p1",p).PageKey).Distinct().Count()==12&&Scope.Board("p1",2).PageKey=="paper-whiteboard:v1:2","现有 Web 12 页白板键契约");
        var repository=new AnnotationRepository(client,drafts);
        var board=await repository.Open(scope,480,true);
        Assert(board.Dirty&&board.Doc.TextNotes.Count==1,"恢复待同步的本卷白板");
        await repository.Flush();
        Assert(!board.Dirty&&board.Rev==1&&drafts.Load(scope)==null,"正常 rev 保存、清理已同步本机稿");
        board.BeforeEdit();board.Doc.Strokes.Add(new(){Points=[[.2,.3],[.4,.5]]});board.Change();
        Assert(board.Undo()&&board.Doc.Strokes.Count==0&&board.Redo()&&board.Doc.Strokes.Count==1,"笔迹独立撤销与重做");
        repository.Persist(board);
        fake.ForceConflict=true;await repository.Flush();fake.ForceConflict=false;
        Assert(board.Conflict&&board.Dirty&&drafts.Load(scope)!=null,"409 保留本地冲突稿，不强制覆盖");
        var adopted=await repository.UseServer(scope);
        Assert(!adopted.Conflict&&adopted.Doc.Strokes.Count==0,"明确选择服务器后恢复其版本");
        var native=Scope.Native("p1","q1","question","fp","geometry");
        Assert(native.PageKey=="native:question:layout-v1"&&native!=scope,"原生题面 layout-v1 与共享白板分离");
        var window=new LectureWindow();window.ShowActivated=false;window.ShowInTaskbar=false;
        var uiClient=new CenterClient(origin,fake);await uiClient.LoginAsync("test-user","synthetic-password");
        window.AttachAuthenticatedSession(uiClient,new DraftStore(root,origin,"window-account"));
        window.Width=1440;window.Height=900;
        if(args.Contains("--show")){window.WindowState=WindowState.Normal;window.Show();}
        await window.OpenPaper("p1","q2");
        Assert(window.WindowStyle==WindowStyle.None&&window.CurrentQuestionGid=="q2","真实 WPF 独立无边框窗口按目标题打开");
        Assert(window.ActiveScope!.QuestionGid=="q2"&&window.ActiveScope.PageKey.EndsWith("layout-v1"),"原生题面批注 scope");
        var catalog=Enumerable.Range(1,65).Select(n=>LectureCatalog.Summary($"题干 {n}")).ToArray();
        Assert(LectureCatalog.PageSize==30&&LectureCatalog.Filter(catalog,"").Length==65,"题页总览每组30题");
        Assert(LectureCatalog.Filter(catalog,"#65").SequenceEqual(new[]{64})&&LectureCatalog.Filter(catalog,"5").SequenceEqual(new[]{4}),"题号精确搜索不误匹配 15/50");
        Assert(LectureCatalog.Filter(catalog,"题干 6").SequenceEqual(new[]{5,59,60,61,62,63,64}),"题干关键词检索");
        Assert(LectureCatalog.Filter(catalog,"999999999999").Length==0&&LectureCatalog.Summary("  ")=="题干为空","空题干及无匹配结果");
        var formatted=LectureCatalog.Summary("**题干** $x+1$ ![图](/v1/files/img-test)");
        Assert(formatted.Contains("题干")&&formatted.Contains("x+1")&&formatted.Contains("［图片］")&&!formatted.Contains("/v1/files")&&!formatted.Contains("**"),"qtext 摘要不显示原始媒体路径及格式标记");
        var overview=window.CreateOverviewDialog(_=>throw new InvalidOperationException("unexpected navigation"));
        var overviewPanel=(DockPanel)overview.Content;
        var queryBox=overviewPanel.Children.OfType<TextBox>().Single();
        var overviewScroll=overviewPanel.Children.OfType<ScrollViewer>().Single();
        var overviewCards=(System.Windows.Controls.Primitives.UniformGrid)overviewScroll.Content;
        Assert(overviewCards.Children.Count==2&&overviewCards.Children.OfType<Button>().Last().Background is SolidColorBrush selectedCard&&selectedCard.Color==Color.FromRgb(118,100,160),"原生题页总览显示当前题号高亮");
        queryBox.Text="#1";Assert(overviewCards.Children.Count==1,"实际 WPF 搜索控件精确缩小范围");
        queryBox.Text="不存在的题目";Assert(overviewCards.Children.Count==0,"实际 WPF 空结果");
        queryBox.Text="";Assert(overviewCards.Children.Count==2,"实际 WPF 清空搜索恢复目录");
        overviewPanel.Measure(new Size(640,480));overviewPanel.Arrange(new Rect(0,0,640,480));overviewPanel.UpdateLayout();
        var overviewBitmap=new RenderTargetBitmap(640,480,96,96,PixelFormats.Pbgra32);overviewBitmap.Render(overviewPanel);
        NativePngExport.SaveBitmap(overviewBitmap,Path.Combine(root,"native-round9-overview.png"));
        overview.Close();
        var toolbar=((Grid)window.Content).Children.OfType<LectureStageDock>().Single();var buttons=toolbar.Buttons.ToArray();
        Assert(buttons.Any(b=>Equals(b.Content,"2/2"))&&buttons.Where(b=>!Equals(b.Content,"2/2")).All(b=>b.Content is StackPanel c&&c.Children.Count==2&&System.Windows.Automation.AutomationProperties.GetName(b).Length>0),"Toolbar captions a11y with persistent page count");
        Assert(toolbar.Children.Count==3 && toolbar.Children.OfType<Border>().All(b=>b.Background is SolidColorBrush c&&c.Color==Colors.White&&b.CornerRadius.TopLeft==10),"Three neutral rounded stage cards");
        Assert(buttons.All(b=>b.MinWidth>=44&&b.MinHeight>=44),"44 DIP native touch targets");
        var dockVisual=(FrameworkElement)window.Content;
        foreach(var (w,h) in new[]{(1440,900),(960,600),(640,480)})
        {
            dockVisual.Measure(new Size(w,h));dockVisual.Arrange(new Rect(0,0,w,h));dockVisual.UpdateLayout();
            var cards=toolbar.Children.OfType<Border>().Select(b=>new Rect(b.TransformToAncestor(toolbar).Transform(new Point(0,0)),b.RenderSize)).ToArray();
            Assert(cards.All(c=>c.Left>=-.5&&c.Right<=toolbar.ActualWidth+.5&&c.Bottom<=toolbar.ActualHeight+.5),"Dock remains in bounds at "+w);
            Assert(!cards[0].IntersectsWith(cards[1])&&!cards[0].IntersectsWith(cards[2])&&!cards[1].IntersectsWith(cards[2]),"Stage cards never overlap at "+w);
            if(w==1440)Assert(Math.Abs(cards[0].Top-cards[2].Top)<2,"Wide stage dock one row");
            if(w==640)Assert(toolbar.ActualHeight<h*.32&&Math.Abs(cards[0].Top-cards[2].Top)<2,"Narrow two-row dock leaves most of the stage");
            var shot=new RenderTargetBitmap(w,h,96,96,PixelFormats.Pbgra32);shot.Render(dockVisual);
            var path=Path.Combine(root,$"native-stage-{w}.png");NativePngExport.SaveBitmap(shot,path);Console.WriteLine("EVIDENCE "+path);
        }
        dockVisual.Measure(new Size(1440,900));dockVisual.Arrange(new Rect(0,0,1440,900));dockVisual.UpdateLayout();
        await window.ShowBoard(12);
        Assert(buttons.Any(b=>b.Background is SolidColorBrush brush&&brush.Color==Color.FromRgb(118,100,160)&&System.Windows.Automation.AutomationProperties.GetName(b)=="\u753b\u7b14"),"Pen selected state stays distinct");
        Assert(window.CurrentBoardPage==12&&window.ActiveScope==Scope.Board("p1",12),"真实视图打开第12张共享白板");
        await window.ShowQuestion(0,"question");Assert(window.CurrentQuestionGid=="q1"&&window.CurrentBoardPage==12,"跨题切换保留本卷打开的白板");
        Assert(window.ActiveSurface is InkSurface,"真实原生墨迹控件");
        var visual=(FrameworkElement)window.Content;visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
        var bmp=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);bmp.Render(visual);
        var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));var result=Path.Combine(root,"native-window.png");using(var fs=File.Create(result))png.Save(fs);
        Assert(new FileInfo(result).Length>1000,"原生窗口渲染成像（仅合成测试题）");
        Console.WriteLine("EVIDENCE "+result);
        await TestProjection(window,root,visual);
        await TestTeachingAids(window,root,visual);
        window.Close();
        await RealCenter(root,args);
        Console.WriteLine("测试草稿及截图目录："+root);
    }


    private static async Task TestProjection(LectureWindow window,string root,FrameworkElement visual)
    {
        var fit=LectureProjectionSurface.Fit(new Size(300,200),new Size(100,100));
        Assert(fit==new Rect(50,0,200,200),"audience projection letterboxes without distorting content");
        var displays=LectureDisplays.List();
        Assert(displays.Length>0&&displays.All(x=>x.Bounds.Width>0&&x.Bounds.Height>0),"Windows active monitor enumeration");
        Console.WriteLine("ACTIVE MONITORS "+displays.Length);
        var testDisplays=new[]{new LectureDisplay("primary",new Rect(0,0,1920,1080),true),new LectureDisplay("left",new Rect(-1280,0,1280,1024),false)};
        Assert(LectureDisplays.Others(testDisplays,"PRIMARY").Single().Device=="left","exclude teacher display including negative coordinates");
        Assert(LectureDisplays.Others(testDisplays,null).Length==0,"unknown teacher display fails closed");
        var available=LectureDisplays.Other(window);
        if(available.Length>0)
        {
            var target=available[0];
            var hidden=new LectureProjectionWindow(target);
            _=new System.Windows.Interop.WindowInteropHelper(hidden).EnsureHandle();
            try{Assert(LectureDisplays.Place(hidden,target)&&LectureDisplays.Current(hidden)==target.Device&&LectureDisplays.Matches(hidden,target)&&!hidden.IsVisible,"actual secondary Windows HWND placement, not shown");Assert(!LectureDisplays.Matches(hidden,target with {Bounds=new Rect(target.Bounds.Left,target.Bounds.Top,target.Bounds.Width-1,target.Bounds.Height)}),"wrong-size native window fails closed");}
            finally{hidden.InvalidateDisplay();Assert(hidden.DisplayClosing&&hidden.Surface.Frame is null,"display change invalidates projection before closing");hidden.Close();}
        }
        else Console.WriteLine("SKIP physical second display placement (single active monitor)");
        var canvas=new Canvas{Width=200,Height=100,Background=Brushes.Red};
        var blue=new Border{Width=100,Height=100,Background=Brushes.Blue};Canvas.SetLeft(blue,100);canvas.Children.Add(blue);
        canvas.Measure(new Size(200,100));canvas.Arrange(new Rect(0,0,200,100));canvas.UpdateLayout();
        var surface=new LectureProjectionSurface();
        surface.Measure(new Size(300,200));surface.Arrange(new Rect(0,0,300,200));surface.UpdateLayout();
        surface.Present(new ProjectionFrame(canvas,new Rect(100,0,100,100)));
        byte[] Sample(FrameworkElement element,int x,int y,int w=300,int h=200)
        {
            element.UpdateLayout();var bitmap=new RenderTargetBitmap(w,h,96,96,PixelFormats.Pbgra32);bitmap.Render(element);var bytes=new byte[4];bitmap.CopyPixels(new Int32Rect(x,y,1,1),bytes,4,0);return bytes;
        }
        byte[] pixel=Sample(surface,150,100);Console.WriteLine("Projection sample BGRA "+string.Join(",",pixel));
        Assert(pixel[0]>240&&pixel[2]<30&&!surface.IsHitTestVisible,"audience shows only selected visual crop; read-only");
        var black=Sample(surface,10,100);
        Assert(black[0]<5&&black[1]<5&&black[2]<5,"unused aspect-ratio margins black");
        blue.Background=Brushes.Green;canvas.UpdateLayout();
        pixel=Sample(surface,150,100);Assert(pixel[1]>100&&pixel[0]<30&&pixel[2]<30,"live visual updates reach audience without a new frame or screenshot");
        surface.Present(null);pixel=Sample(surface,150,100);Assert(surface.Frame is null&&pixel[0]<5&&pixel[1]<5&&pixel[2]<5,"blackout removes source and renders pure black");
        visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
        var beforePause=window.ActiveScope;
        var beforePauseDoc=JsonSerializer.Serialize(window.ActiveSurface!.State.Doc,Contract.Json);
        window.ToggleClassroomBlank();visual.UpdateLayout();
        Assert(window.ClassroomBlank&&window.BuildProjectionFrame() is null,"single-screen blackout blocks projection too");
        var paused=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);paused.Render(visual);
        var centerPixel=new byte[4];paused.CopyPixels(new Int32Rect(720,450,1,1),centerPixel,4,0);
        Assert(centerPixel[0]<5&&centerPixel[1]<5&&centerPixel[2]<5,"local classroom blackout covers the question and ink");
        window.ToggleClassroomBlank();
        Assert(!window.ClassroomBlank&&window.ActiveScope==beforePause&&JsonSerializer.Serialize(window.ActiveSurface!.State.Doc,Contract.Json)==beforePauseDoc,"restoring preserves whiteboard and annotation document");
        var frame=window.BuildProjectionFrame();
        Assert(frame is not null&&frame.Source is InkSurface,"current shared whiteboard is audience source");
        var state=window.ActiveSurface!.State;state.BeforeEdit();state.Doc.Strokes.Add(new InkStroke{Id="projection-proof",Color="#DC2626",Width=18,Points=[[.2,.3],[.7,.6]]});state.Change();window.ActiveSurface.InvalidateVisual();visual.UpdateLayout();var generation=state.Generation;var before=JsonSerializer.Serialize(state.Doc,Contract.Json);
        surface.Present(frame);surface.UpdateLayout();
        var proof=new RenderTargetBitmap(300,200,96,96,PixelFormats.Pbgra32);proof.Render(surface);
        NativePngExport.SaveBitmap(proof,Path.Combine(root,"projection-board.png"));
        var boardPixels=new byte[300*200*4];proof.CopyPixels(boardPixels,300*4,0);Assert(Enumerable.Range(0,300*200).Count(i=>boardPixels[i*4+2]>160&&boardPixels[i*4+1]<100&&boardPixels[i*4]<100)>10,"audience actual whiteboard includes saved red ink");
        Assert(generation==state.Generation&&before==JsonSerializer.Serialize(state.Doc,Contract.Json),"projection is read-only and preserves stored ink");
        await window.ToggleBoard();visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
        var question=window.BuildProjectionFrame();
        Assert(question is not null&&question.Source is Grid&&!ReferenceEquals(question.Source,frame!.Source),"closing board switches audience to current question");
        window.SwitchAid(TeachingAidMode.Spotlight);
        var spotlight=window.BuildProjectionFrame();Assert(spotlight?.Overlay is TeachingAidLayer,"safe spotlight mirrors on audience surface");
        window.SwitchAid(TeachingAidMode.Magnifier);Assert(window.BuildProjectionFrame()?.Overlay is null,"magnifier not mirrored because it samples teacher canvas");
        window.SwitchAid(TeachingAidMode.RegionCapture);Assert(window.BuildProjectionFrame()?.Overlay is null,"region crop control never mirrors");
        window.SwitchAid(TeachingAidMode.None);window.SetTimerVisible(true);window.Countdown.Reset(180);
        Assert(window.BuildProjectionFrame()?.TimerCaption=="03:00","audience receives countdown value, not teacher timer controls");
        window.SetTimerVisible(false);Assert(window.BuildProjectionFrame()?.TimerCaption is null,"hidden timer omitted from audience");
        surface.Present(window.BuildProjectionFrame());surface.UpdateLayout();
        var qProof=new RenderTargetBitmap(300,200,96,96,PixelFormats.Pbgra32);qProof.Render(surface);NativePngExport.SaveBitmap(qProof,Path.Combine(root,"projection-question.png"));
        var qPixels=new byte[300*200*4];qProof.CopyPixels(qPixels,300*4,0);Assert(Enumerable.Range(0,300*200).Count(i=>i/300>40&&i/300<150&&qPixels[i*4]<100&&qPixels[i*4+1]<100&&qPixels[i*4+2]<100)>30,"audience actual question contains rendered text, not a stale blank frame");
        await window.ShowBoard(12);visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
        Assert(window.BuildProjectionFrame()?.Source is InkSurface,"reopening board returns audience to board");
    }

    private static async Task TestTeachingAids(LectureWindow window,string root,FrameworkElement visual)
    {
        var tick=TimeSpan.Zero;var countdown=new TeachingCountdown(()=>tick);
        countdown.Reset(120);countdown.Toggle();tick+=TimeSpan.FromSeconds(1.7);
        Assert(countdown.Display=="01:59","countdown derives remaining time from monotonic clock");
        countdown.Toggle();tick+=TimeSpan.FromSeconds(20);
        Assert(countdown.Display=="01:59"&&!countdown.Running,"countdown pauses without losing elapsed time");
        countdown.Toggle();tick+=TimeSpan.FromSeconds(120);
        Assert(countdown.Display=="00:00"&&!countdown.Running,"countdown completes without negative time");
        countdown.Reset(99999);Assert(countdown.Duration==TimeSpan.FromHours(2),"countdown caps duration");

        var region=TeachingAidLayer.RegionGeometry(new Rect(10,20,200,100),new Point(300,100),new Point(-10,10));
        Assert(region==new Rect(10,20,200,80),"region clamps reverse drag to content bounds");
        var captureCanvas=new Canvas{Width=200,Height=100,Background=Brushes.Red};
        var blue=new Border{Width=100,Height=100,Background=Brushes.Blue};Canvas.SetLeft(blue,100);captureCanvas.Children.Add(blue);
        captureCanvas.Measure(new Size(200,100));captureCanvas.Arrange(new Rect(0,0,200,100));captureCanvas.UpdateLayout();
        var crop=NativePngExport.RenderRegion(captureCanvas,new Rect(110,10,50,40));var pixel=new byte[4];crop.CopyPixels(new Int32Rect(25,20,1,1),pixel,4,0);
        Assert(crop.PixelWidth==50&&crop.PixelHeight==40&&pixel[0]>240&&pixel[2]<20,"native region samples selected blue content, not whole visual");
        var leftCrop=NativePngExport.RenderRegion(captureCanvas,new Rect(-20,10,40,40));leftCrop.CopyPixels(new Int32Rect(5,20,1,1),pixel,4,0);
        Assert(leftCrop.PixelWidth==20&&pixel[2]>240&&pixel[0]<20,"native crop clips out-of-bounds and preserves red content");
        var lens=TeachingAidLayer.LensGeometry(new Size(400,300),new Point(5,295),140,3);
        Assert(lens.Lens.Left>=0&&lens.Lens.Bottom<=300&&lens.Sample.Left>=0&&lens.Sample.Bottom<=300&&Math.Abs(lens.Sample.Width*3-lens.Lens.Width)<.001,"magnifier sample and lens both stay in bounds");
        await window.ToggleBoard();
        var ink=window.ActiveSurface!;
        var generation=ink.State.Generation;var before=JsonSerializer.Serialize(ink.State.Doc,Contract.Json);
        var original=window.CurrentQuestionGid;
        window.SwitchAid(TeachingAidMode.RegionCapture);
        Assert(window.ActiveAid==TeachingAidMode.RegionCapture&&!window.ActiveSurface!.IsHitTestVisible,"region mode disables ink input");
        var bounds=window.CaptureBounds();
        Assert(!bounds.IsEmpty&&bounds.Width>100&&bounds.Height>40,"question capture bounds are visible content");
        window.AidLayer.BeginRegion(new Point(bounds.Left+5,bounds.Top+5));
        window.AidLayer.MovePointer(new Point(bounds.Left+80,bounds.Top+35),true);
        Assert(window.AidLayer.SelectedRegion.Width>50,"native drag selects rectangle");
        SaveVisual("region-selection");
        var stageCrop=new Rect(bounds.Left+10,bounds.Top+10,bounds.Width/2,bounds.Height/2);
        var expected=window.ActiveExportContent!.TransformToVisual(window.AidLayer).Inverse!.TransformBounds(stageCrop);
        expected.Intersect(new Rect(0,0,window.ActiveExportContent.ActualWidth,window.ActiveExportContent.ActualHeight));
        var clipped=window.CaptureRegion(stageCrop);
        Assert(Math.Abs(clipped.PixelWidth-expected.Width)<=1&&Math.Abs(clipped.PixelHeight-expected.Height)<=1&&clipped.PixelWidth>30&&clipped.PixelHeight>20,"stage crop maps zoomed viewport to logical content");
        window.SwitchAid(TeachingAidMode.None);
        Assert(generation==ink.State.Generation&&before==JsonSerializer.Serialize(ink.State.Doc,Contract.Json),"region mode exports without annotation changes");

        window.SwitchAid(TeachingAidMode.Spotlight);
        visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
        window.AidLayer.MovePointer(new Point(210,265),false);
        Assert(window.ActiveAid==TeachingAidMode.Spotlight&&!window.ActiveSurface!.IsHitTestVisible,"spotlight disables ink without changing selection");
        SaveVisual("spotlight");
        window.SwitchAid(TeachingAidMode.Magnifier);
        window.AidLayer.MovePointer(new Point(210,265),false);SaveVisual("magnifier");
        Assert(window.ActiveAid==TeachingAidMode.Magnifier,"native visual-brush magnifier");
        window.SwitchAid(TeachingAidMode.Curtain);window.AidLayer.MovePointer(new Point(400,window.AidLayer.ActualHeight*.7),true);
        Assert(Math.Abs(window.AidLayer.Reveal-.7)<.001,"curtain drag changes reveal");
        SaveVisual("curtain");
        window.SwitchAid(TeachingAidMode.Laser);
        window.AidLayer.MovePointer(new Point(300,150),true);window.AidLayer.MovePointer(new Point(400,190),true);
        Assert(window.AidLayer.TrailCount==2,"native laser trail tracks two points");
        SaveVisual("laser");
        await Task.Delay(1000);
        Assert(window.AidLayer.TrailCount==0,"laser fades automatically");
        Assert(generation==ink.State.Generation&&before==JsonSerializer.Serialize(ink.State.Doc,Contract.Json),"classroom aid modes never change annotation doc");
        window.SwitchAid(TeachingAidMode.None);
        window.SwitchAid(TeachingAidMode.RegionCapture);
        var questionBounds=window.CaptureBounds();
        Assert(window.ActiveAid==TeachingAidMode.RegionCapture&&!questionBounds.IsEmpty,"question region is constrained to viewport");
        var questionCrop=window.CaptureRegion(new Rect(questionBounds.Left+4,questionBounds.Top+4,questionBounds.Width/2,Math.Min(80,questionBounds.Height/2)));
        Assert(questionCrop.PixelWidth>30&&questionCrop.PixelHeight>10,"native question region produces actual rendered PNG bitmap");
        NativePngExport.SaveBitmap(questionCrop,Path.Combine(root,"question-region.png"));
        window.SwitchAid(TeachingAidMode.None);
        var qFile=Path.Combine(root,"question-export.png");
        NativePngExport.Save(window.ActiveExportContent!,Contract.Width,window.ActiveSurface!.State.Height,qFile);
        Assert(new FileInfo(qFile).Length>3000,"question PNG contains full native question and media content");
        Console.WriteLine("EVIDENCE "+qFile);
        await window.ShowBoard(12);
        window.SwitchAid(TeachingAidMode.Spotlight);
        window.Countdown.Reset(180);window.SetTimerVisible(true);window.ToggleCountdown();
        await window.ShowQuestion(original=="q1"?1:0,"question");
        Assert(window.ActiveAid==TeachingAidMode.None&&window.TimerVisible&&window.Countdown.Running&&window.CurrentBoardPage==12,"page change closes aid, preserves timer and board page");
        SaveVisual("countdown");
        window.SetTimerVisible(false);
        Assert(!window.Countdown.Running&&!window.TimerVisible,"closing timer stops ticking");
        Assert(window.ActiveExportContent is InkSurface,"whiteboard is the active capture visual");
        window.SwitchAid(TeachingAidMode.RegionCapture);
        var boardBounds=window.CaptureBounds();
        Assert(!boardBounds.IsEmpty&&window.ActiveAid==TeachingAidMode.RegionCapture,"actual whiteboard crop is available");
        var boardRect=new Rect(boardBounds.Left+boardBounds.Width*.2,boardBounds.Top+boardBounds.Height*.2,boardBounds.Width*.4,boardBounds.Height*.4);
        window.AidLayer.BeginRegion(boardRect.TopLeft);window.AidLayer.MovePointer(boardRect.BottomRight,true);SaveVisual("board-region-selection");
        var actualBoardCrop=window.CaptureRegion(boardRect);
        var boardExpected=window.ActiveExportContent!.TransformToVisual(window.AidLayer).Inverse!.TransformBounds(boardRect);
        Assert(Math.Abs(actualBoardCrop.PixelWidth-boardExpected.Width)<=1&&Math.Abs(actualBoardCrop.PixelHeight-boardExpected.Height)<=1,"actual whiteboard crop uses scaled board coordinates");
        NativePngExport.SaveBitmap(actualBoardCrop,Path.Combine(root,"board-region.png"));
        window.SwitchAid(TeachingAidMode.None);
        var boardPng=NativePngExport.Render(window.ActiveExportContent!,Contract.Width,Contract.BoardHeight);
        Assert(boardPng.PixelWidth==1000&&boardPng.PixelHeight==480,"whiteboard PNG has normalized canvas dimensions");
        var boardFile=Path.Combine(root,"board-export.png");NativePngExport.Save(window.ActiveExportContent!,Contract.Width,Contract.BoardHeight,boardFile);
        Assert(new FileInfo(boardFile).Length>1000,"whiteboard PNG encoder produces actual file");

        var doc=AnnotationDoc.Empty(480,true);doc.Strokes.Add(new InkStroke{Id="stroke-1",Points=[[.2,.2],[.3,.3]]});
        var pageState=new PageState(Scope.Board("select-test",1),480,doc,0);
        var surface=new InkSurface(pageState,true);surface.Measure(new Size(1000,480));surface.Arrange(new Rect(0,0,1000,480));surface.SetTool(InkTool.Select);
        Assert(surface.Begin("test",new Point(200,96))&&surface.SelectedStrokeId=="stroke-1","selection hit test finds a normalized stroke");
        surface.Move(new Point(400,144));surface.Finish();
        Assert(Math.Abs(pageState.Doc.Strokes[0].Points[0][0]-.4)<.0001&&Math.Abs(pageState.Doc.Strokes[0].Points[0][1]-.3)<.0001,"selection drag translates normalized points");
        Assert(surface.CopySelection()&&pageState.Doc.Strokes.Count==2&&pageState.Doc.Strokes[0].Id!=pageState.Doc.Strokes[1].Id,"copy selection assigns distinct stroke id");
        Assert(surface.DeleteSelection()&&pageState.Doc.Strokes.Count==1&&pageState.Undo()&&pageState.Doc.Strokes.Count==2,"selection delete is undoable");
        var clamped=InkSurface.Translate([[.8,.5],[.9,.6]],.9,.8);
        Assert(Math.Abs(clamped[1][0]-1)<.00001&&Math.Abs(clamped[1][1]-1)<.00001&&Math.Abs(clamped[1][0]-clamped[0][0]-.1)<.00001,"selection clamps whole stroke without distorting shape");
        foreach(var shape in new[]{InkTool.Triangle,InkTool.Diamond})
        {
            surface.SetTool(shape);surface.Begin("test",new Point(100,100));surface.Move(new Point(300,300));surface.Finish();
            var points=pageState.Doc.Strokes[^1].Points;
            Assert(points[0].SequenceEqual(points[^1])&&points.Count==(shape==InkTool.Triangle?4:5),"closed shape "+shape);
        }
        pageState.Doc.Validate(480);
        Console.WriteLine("EVIDENCE "+boardFile);

        void SaveVisual(string name)
        {
            visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
            var bmp=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);bmp.Render(visual);
            var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));var path=Path.Combine(root,"native-"+name+".png");
            using var fs=File.Create(path);png.Save(fs);
            Console.WriteLine("EVIDENCE "+path);
        }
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
            var ui=new LectureWindow();ui.ShowActivated=false;ui.ShowInTaskbar=false;
            var uiClient=new CenterClient(origin);await uiClient.LoginAsync(admin,pwd);
            ui.AttachAuthenticatedSession(uiClient,new DraftStore(root,origin,uiClient.Session!.AccountId));
            await ui.OpenPaper(target.PaperGid,target.QuestionGid);
            Assert(ui.CurrentQuestionGid=="real-q1"&&ui.ActiveScope!.QuestionGid=="real-q1","真实 Server 数据驱动原生窗口成功打开已发布问题");
            var visual=(FrameworkElement)ui.Content;visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
            var bmp=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);bmp.Render(visual);var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));
            var shot=Path.Combine(root,"real-server-native-question.png");using(var file=File.Create(shot))png.Save(file);
            await ui.ShowBoard(12);
            Assert(ui.ActiveSurface!.State.Doc.Strokes.Count==1,"真实中心已保存板书由原生视图读回");
            visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
            bmp=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);bmp.Render(visual);png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));var boardShot=Path.Combine(root,"real-server-native-board.png");using(var file=File.Create(boardShot))png.Save(file);
            Console.WriteLine("EVIDENCE "+shot);Console.WriteLine("EVIDENCE "+boardShot);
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
            await ui.OpenPaper(stepTarget.PaperGid,stepTarget.QuestionGid,stepTarget.LessonStep);
            Assert(ui.CurrentStepIndex==1&&ui.CurrentStepCount==3&&ui.CurrentLessonStep!.StepId=="option_a","actual server ticket enters requested visible authored step; hidden excluded");
            await ui.ToggleBoard();
            var optionScope=ui.ActiveScope!;
            Assert(optionScope.PageKey.EndsWith(":option_a")&&optionScope.RecordGid==""&&optionScope.LessonStep==-1,"native step annotation identity stable by step id");
            await ui.Navigate(1);
            Assert(ui.CurrentLessonStep!.StepId=="answer"&&ui.ActiveScope!=optionScope,"lesson advance changes isolated annotation page");
            SaveLectureShot("native-authored-lesson.png");
            await ui.Navigate(-1);
            Assert(ui.CurrentLessonStep!.StepId=="option_a"&&ui.ActiveScope==optionScope,"previous step restores same scope");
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
            await ui.OpenRecord("real-record","real-q1");
            Assert(ui.CurrentRecordGid=="real-record"&&ui.ActiveScope!.RecordGid=="real-record"&&ui.CurrentBoardPage is null,"opening history never retains paper-owned whiteboard");
            SaveLectureShot("native-history-question.png");
            await ui.ShowQuestion(0,"answer");
            SaveLectureShot("native-history-answer.png");

            Assert(VisualText(ui.ActiveExportContent!).Contains("历史作答")&&VisualText(ui.ActiveExportContent!).Contains("1 / 1"),"historical review renders original response and score");

            await ui.ShowLesson(0,0);
            Assert(ui.LessonNotice.Contains("历史快照默认")&&ui.CurrentLessonStep!.StepId=="stem"&&ui.ActiveScope!.RecordGid=="real-record","historical lesson derives steps from verified snapshot, not revised saved script");
            await ui.ShowBoard(12);
            var historyScope=Scope.HistoryBoard("real-p1","real-record",12);
            Assert(ui.ActiveScope==historyScope&&ui.ActiveSurface!.State.Doc.Strokes.Count==0,"historical board excludes stored current-paper ink");
            var historyDoc=AnnotationDoc.Empty(480,true);historyDoc.Strokes.Add(new(){Points=[[.2,.3],[.4,.5]]});
            await client.Write(historyScope,0,historyDoc);
            Assert((await client.Read(historyScope)).Annotation!.Payload.Strokes.Count==1&&(await client.Read(board)).Annotation!.Payload.Strokes.Count==1,"actual history and paper board rows independent");
            await RejectAsync(()=>other.Read(historyScope),"foreign account cannot read historical board");
            await ui.ToggleBoard();
            await ui.ShowQuestion(1,"question");
            SaveLectureShot("native-history-unverified.png");
            Assert(ui.CurrentQuestionGid=="real-q2"&&ui.ActiveSurface is null&&!VisualText(ui.ActiveExportContent!).Contains("LIVE-DO-NOT-SHOW")&&VisualText(ui.ActiveExportContent!).Contains("RECORDED-RESPONSE"),"unverifiable record shows actual response only, cannot annotate live fallback");

            await ui.OpenPaper("real-p1","real-q1");
            Assert(ui.CurrentRecordGid==""&&ui.ActiveScope!.RecordGid==""&&ui.CurrentBoardPage is null,"return to live paper restores live scope");
            ui.Close();
            void SaveLectureShot(string name)
            {
                visual.Measure(new Size(1440,900));visual.Arrange(new Rect(0,0,1440,900));visual.UpdateLayout();
                var p=new RenderTargetBitmap(1440,900,96,96,PixelFormats.Pbgra32);p.Render(visual);
                var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(p));
                var path=Path.Combine(root,name);using var file=File.Create(path);encoder.Save(file);Console.WriteLine("EVIDENCE "+path);
            }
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
        public bool Redeemed,ForceConflict;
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
                if(ForceConflict||rev!=(before?.Rev??0))return Json(new{error="conflict"},HttpStatusCode.Conflict);
                var doc=JsonSerializer.Deserialize<AnnotationDoc>(root.GetProperty("payload"),Contract.Json)!;
                var saved=new AnnotationRow("annotation",rev+1,doc);stored[s]=saved;return Json(new AnnotationWrite(true,saved,saved.Rev));
            }
            return Json(new{error="not found"},HttpStatusCode.NotFound);
        }
    }
}
