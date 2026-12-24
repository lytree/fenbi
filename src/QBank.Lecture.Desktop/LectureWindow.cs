using System.ComponentModel;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace QBank.Lecture;

public sealed class LectureWindow:Window
{
    private static readonly SolidColorBrush Dark=new(Color.FromRgb(25,25,28)), Panel=new(Color.FromRgb(42,42,49)), Accent=new(Color.FromRgb(118,100,160));
    private static readonly SolidColorBrush StageCard=new(Color.FromRgb(255,255,255)), StageInk=new(Color.FromRgb(35,33,43)), StageMuted=new(Color.FromRgb(105,100,118)), StageLine=new(Color.FromRgb(222,219,232));
    private readonly Grid stage=new(){Background=Brushes.Black};
    private readonly Grid contentStage=new(){Background=Brushes.Black};
    private readonly TeachingAidLayer aidLayer;
    private LectureProjectionWindow? projection;
    private readonly DispatcherTimer projectionTick=new(){Interval=TimeSpan.FromMilliseconds(100)};
    private bool projectionBlank;
    private bool classroomBlank;
    private readonly Grid blackoutLayer=new(){Background=Brushes.Black,Visibility=Visibility.Collapsed};
    private readonly Button blackoutRestore,blackoutButton;
    private IInputElement? focusBeforeBlackout;
    private readonly TextBlock projectionStatus=new(){Foreground=new SolidColorBrush(Color.FromRgb(23,100,79)),VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(4),FontSize=11,Visibility=Visibility.Collapsed};
    private long lastDisplayCheck;
    private Rect? lastDisplayBounds;
    private readonly Border aidPanel=new(){Visibility=Visibility.Collapsed,HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Bottom,Margin=new Thickness(8,8,8,12),Background=Dark,CornerRadius=new CornerRadius(8),Padding=new Thickness(8)};
    private readonly Border countdownPanel=new(){Visibility=Visibility.Collapsed,HorizontalAlignment=HorizontalAlignment.Right,VerticalAlignment=VerticalAlignment.Top,Margin=new Thickness(12),Background=Dark,CornerRadius=new CornerRadius(8),Padding=new Thickness(12)};
    private readonly TeachingCountdown countdown=new();
    private readonly DispatcherTimer countdownTick=new(){Interval=TimeSpan.FromMilliseconds(100)};
    private readonly TextBlock countdownText=new(){Foreground=Brushes.White,FontSize=38,FontWeight=FontWeights.SemiBold,HorizontalAlignment=HorizontalAlignment.Center};
    private readonly TextBlock countdownNotice=new(){Foreground=Brushes.Gold,HorizontalAlignment=HorizontalAlignment.Center};
    private readonly Button countdownStart, aidMenuButton;
    private bool autoFit=true;
    private double lectureZoom=1;
    private Action<double>? revealHandler;
    private readonly LectureStageDock toolbar=new(){Margin=new Thickness(12,8,12,10)};
    private readonly TextBlock status=new(){Foreground=StageMuted,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(4),TextTrimming=TextTrimming.CharacterEllipsis,MaxWidth=96,FontSize=11};
    private readonly Button nextButton,prevButton,pageButton;
    private readonly ScrollViewer scroll=new(){VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalContentAlignment=HorizontalAlignment.Center,VerticalContentAlignment=VerticalAlignment.Top,Margin=new Thickness(16,8,16,8)};
    private readonly DispatcherTimer timer=new(){Interval=TimeSpan.FromMilliseconds(800)};
    private readonly string appFolder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"QBank.Lecture");
    private CenterClient? center;
    private NativeQuestionRenderer? renderer;
    private AnnotationRepository? repository;
    private Paper? paper;
    private AnnotationContext? context;
    private RecordDetail? historyRecord;
    private LessonPlan lecturePlan=new([], "", false);
    private int stepIndex=-1;
    private bool lessonActive=>stepIndex>=0&&stepIndex<lecturePlan.Steps.Length;
    private string SessionRecord=>historyRecord?.Gid??"";
    private Question[] questions=[];
    private int index,boardIndex=1;
    private string view="question";
    private Grid? questionGrid;
    private InkSurface? questionInk,boardInk;
    private Border? boardBorder;
    private Viewbox? boardViewbox;
    private InkTool tool=InkTool.Browse;
    private string color="#7C3AED";
    private double width=3;
    private LaunchTicket? pending;
    private bool busy,closing,allowClose,flushing,full=true;
    private bool localError;
    private TextBox? loginOrigin;
    private TextBlock? loginNotice;
    private Button? activeToolButton;
    private bool boardOpen=>boardBorder!=null;
    private InkSurface? Active=>boardInk??questionInk;

    public LectureWindow(LaunchTicket? ticket=null)
    {
        pending=ticket;
        Title="Fenbi 独立讲题";WindowStyle=WindowStyle.None;ResizeMode=ResizeMode.CanResize;
        WindowState=WindowState.Maximized;Background=Brushes.Black;MinWidth=640;MinHeight=480;
        Width=1280;Height=800;FontFamily=new FontFamily("Microsoft YaHei UI");
        var root=new Grid();root.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});root.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
        root.Children.Add(stage);Grid.SetRow(toolbar,1);root.Children.Add(toolbar);
        blackoutRestore=IconButton("恢复授课 · F8 / Esc","恢复授课",ToggleClassroomBlank);
        blackoutRestore.MinHeight=48;blackoutRestore.FontSize=14;blackoutRestore.HorizontalAlignment=HorizontalAlignment.Center;
        blackoutRestore.VerticalAlignment=VerticalAlignment.Bottom;blackoutRestore.Margin=new Thickness(24);
        blackoutLayer.Children.Add(blackoutRestore);Grid.SetRowSpan(blackoutLayer,2);root.Children.Add(blackoutLayer);Content=root;
        stage.Children.Add(contentStage);
        aidLayer=new TeachingAidLayer(contentStage);
        aidLayer.RegionReady+=SaveSelectedRegion;
        stage.Children.Add(aidLayer);stage.Children.Add(aidPanel);stage.Children.Add(countdownPanel);
        var countdownBody=new StackPanel{Width=218};
        var countdownHeader=new DockPanel();
        var timerClose=IconButton("×","关闭课堂计时器",()=>SetTimerVisible(false));timerClose.FontSize=13;DockPanel.SetDock(timerClose,Dock.Right);countdownHeader.Children.Add(timerClose);
        countdownHeader.Children.Add(Label("课堂倒计时"));
        countdownBody.Children.Add(countdownHeader);countdownBody.Children.Add(countdownText);countdownBody.Children.Add(countdownNotice);
        var presets=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        foreach(int seconds in new[]{60,180,300,600}) {var value=seconds;var b=IconButton((value/60)+"分","设定 "+value/60+" 分钟",()=>{countdown.Reset(value);UpdateCountdown();});b.FontSize=13;presets.Children.Add(b);}
        countdownBody.Children.Add(presets);
        var custom=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        var minutes=new TextBox{Width=58,Text="5",Padding=new Thickness(4),VerticalContentAlignment=VerticalAlignment.Center,Margin=new Thickness(2)};
        AutomationProperties.SetName(minutes,"自定义分钟");
        custom.Children.Add(minutes);
        var apply=IconButton("分钟","应用自定义分钟",()=>{if(int.TryParse(minutes.Text,out int m)&&m is >=1 and <=120){countdown.Reset(m*60);UpdateCountdown();}else countdownNotice.Text="请输入 1–120 分钟";});apply.FontSize=13;custom.Children.Add(apply);countdownBody.Children.Add(custom);
        var timerActions=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        countdownStart=IconButton("开始","开始或暂停倒计时",ToggleCountdown);countdownStart.FontSize=14;timerActions.Children.Add(countdownStart);
        var reset=IconButton("重置","重置倒计时",()=>{countdown.Reset();UpdateCountdown();});reset.FontSize=14;timerActions.Children.Add(reset);countdownBody.Children.Add(timerActions);
        countdownPanel.Child=countdownBody;
        countdownTick.Tick+=(_,_)=>UpdateCountdown();
        Closed+=(_,_)=>{CloseProjection();aidLayer.Close();countdownTick.Stop();countdown.Pause();};
        projectionTick.Tick+=(_,_)=>RefreshProjection();
        StateChanged+=(_,_)=>RefreshProjection();
        LocationChanged+=(_,_)=>{if(projection?.Target is not null){lastDisplayCheck=0;RefreshProjection();}};
        var left=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        var middle=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        var right=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center};
        toolbar.Children.Add(StageGroup(left,"左侧管理"));
        toolbar.Children.Add(StageGroup(middle,"中央授课工具"));
        toolbar.Children.Add(StageGroup(right,"右侧翻页"));
        left.Children.Add(MenuButton("☰","讲题菜单",()=>
        [
            ("选择试卷",()=>_ = Safe(PickPaper)),("历史作答快照",()=>_ = Safe(PickHistory)),("切换服务器/账号",()=>_ = Safe(SignOut)),
            ("副屏演示 / 选择显示器",ChooseProjection),("黑屏 / 恢复（F8）",ToggleClassroomBlank),("结束副屏演示",CloseProjection),("适应 / 窗口模式",ToggleFull),("最小化",()=>WindowState=WindowState.Minimized),("复制当前题文字",CopyQuestion),
            ("同步当前批注",()=>_ = Safe(Flush)),("导出当前批注 JSON",Export),("冲突：采用服务器",()=>_ = Safe(ResolveServer)),
            ("冲突：保留本机",()=>_ = Safe(ResolveLocal))
        ]));
        blackoutButton=IconButton("▣","黑屏",ToggleClassroomBlank);left.Children.Add(blackoutButton);left.Children.Add(IconButton("⇥","退出",Close));left.Children.Add(status);left.Children.Add(projectionStatus);
        var browse=IconButton("↖","浏览题面",()=>SetTool(InkTool.Browse));middle.Children.Add(browse);activeToolButton=browse;
        middle.Children.Add(IconButton("✎","画笔",()=>SetTool(InkTool.Pen)));
        middle.Children.Add(IconButton("▰","荧光笔",()=>SetTool(InkTool.Highlighter)));
        middle.Children.Add(IconButton("⌫","橡皮",()=>SetTool(InkTool.Eraser)));
        middle.Children.Add(MenuButton("●","颜色",()=>new[]{("#7C3AED","紫"),("#DB2777","粉"),("#DC2626","红"),("#2563EB","蓝"),("#059669","绿"),("#111827","黑")}.Select(c=>(c.Item2,(Action)(()=>{color=c.Item1;ApplyToolProperties();}))).ToArray()));
        middle.Children.Add(MenuButton("≋","粗细",()=>new[]{2d,3d,6d,10d,16d}.Select(n=>($"{n:g} px",(Action)(()=>{width=n;ApplyToolProperties();}))).ToArray()));
        middle.Children.Add(IconButton("↶","撤销",()=>EditState(p=>p.Undo())));
        middle.Children.Add(IconButton("▤","展开或收起试卷白板",()=>_ = Safe(ToggleBoard)));
        aidMenuButton=MenuButton("⋯","更多授课工具",()=>
        [
            ("重做",()=>EditState(p=>p.Redo())),
            ("聚光灯",()=>SwitchAid(TeachingAidMode.Spotlight)),("激光笔",()=>SwitchAid(TeachingAidMode.Laser)),
            ("放大镜",()=>SwitchAid(TeachingAidMode.Magnifier)),("遮幕",()=>SwitchAid(TeachingAidMode.Curtain)),("关闭课堂辅助",()=>SetTool(tool)),
            ("课堂计时",()=>SetTimerVisible(countdownPanel.Visibility!=Visibility.Visible)),
            ("放大题面",()=>ChangeZoom(.2)),("缩小题面",()=>ChangeZoom(-.2)),("适应屏幕",()=>{if(aidLayer.Mode==TeachingAidMode.RegionCapture)SetTool(tool);autoFit=true;Fit();}),
            ("区域截图 PNG（Ctrl+Shift+S）",()=>SwitchAid(TeachingAidMode.RegionCapture)),("导出当前题面/白板 PNG",ExportPng),
            ("选择笔迹 / 移动",()=>SetTool(InkTool.Select)),("复制选中笔迹",()=>Active?.CopySelection()),("删除选中笔迹",()=>Active?.DeleteSelection()),("文字",()=>SetTool(InkTool.Text)),("直线",()=>SetTool(InkTool.Line)),("箭头",()=>SetTool(InkTool.Arrow)),("矩形",()=>SetTool(InkTool.Rectangle)),("椭圆",()=>SetTool(InkTool.Ellipse)),("三角形",()=>SetTool(InkTool.Triangle)),("菱形",()=>SetTool(InkTool.Diamond)),("清空当前批注",ClearCurrent)
        ]);middle.Children.Add(aidMenuButton);
        prevButton=IconButton("‹","上一题",()=>_ = Safe(()=>Navigate(-1)));
        pageButton=IconButton("0/0","题页总览",()=>_ = Safe(Overview));
        nextButton=IconButton("›","下一题",()=>_ = Safe(()=>Navigate(1)));
        right.Children.Add(prevButton);right.Children.Add(pageButton);right.Children.Add(nextButton);
        middle.Children.Add(MenuButton("▣","材料、答案、解析",()=>
        [
            ("逐步讲稿",()=>_ = Safe(()=>ShowLesson(index,0))),("选择讲稿步骤",()=>_ = Safe(StepOverview)),("整题模式 / 题干与选项",()=>_ = Safe(()=>ShowQuestion(index,"question"))),
            ("材料",()=>_ = Safe(()=>ShowQuestion(index,"material"))),
            ("参考答案",()=>_ = Safe(()=>ShowQuestion(index,"answer"))),
            ("解析",()=>_ = Safe(()=>ShowQuestion(index,"analysis")))
        ]));
        right.Children.Add(IconButton("▦","题页总览",()=>_ = Safe(Overview)));
        foreach(var button in toolbar.Buttons){StyleStageButton(button);if(button!=pageButton) AddCaption(button);}
        PaintStageButton(browse,true);PaintStageButton(nextButton,true);
        stage.SizeChanged+=(_,_)=>{if(aidLayer.Mode==TeachingAidMode.RegionCapture)SetTool(tool);Fit();};
        scroll.ScrollChanged+=(_,e)=>{if(aidLayer.Mode==TeachingAidMode.RegionCapture&&(e.HorizontalChange!=0||e.VerticalChange!=0||e.ViewportHeightChange!=0||e.ViewportWidthChange!=0))SetTool(tool);};
        timer.Tick+=async(_,_)=>{timer.Stop();await Flush();};
        Closing+=OnClosing;PreviewKeyDown+=OnKeys;
        ShowLogin();UpdateStatus();
    }
    private static Button IconButton(string glyph,string label,Action action)
    {
        var b=new Button{Content=glyph,ToolTip=label,Foreground=Brushes.White,Background=Panel,
            BorderThickness=new Thickness(0),Padding=new Thickness(8,4,8,4),MinHeight=42,MinWidth=42,Margin=new Thickness(2),FontSize=18};
        AutomationProperties.SetName(b,label);b.Click+=(_,_)=>action();return b;
    }
    private static Border StageGroup(WrapPanel panel,string name)
    {
        var card=new Border{Background=StageCard,BorderBrush=StageLine,BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(10),Padding=new Thickness(5),Child=panel};
        AutomationProperties.SetName(card,name);return card;
    }
    private static void PaintStageButton(Button button,bool selected)
    {
        button.Background=selected?Accent:StageCard;button.Foreground=selected?Brushes.White:StageInk;
    }
    private static void StyleStageButton(Button button)
    {
        button.Padding=new Thickness(6,4,6,4);button.Margin=new Thickness(2);button.MinWidth=44;button.MinHeight=44;
        button.FontSize=12;button.BorderThickness=new Thickness(1);button.BorderBrush=StageLine;PaintStageButton(button,false);
        var border=new FrameworkElementFactory(typeof(Border));border.Name="Surface";
        border.SetValue(Border.CornerRadiusProperty,new CornerRadius(6));
        foreach(var pair in new[]{(Border.BackgroundProperty,Control.BackgroundProperty),(Border.BorderBrushProperty,Control.BorderBrushProperty),(Border.BorderThicknessProperty,Control.BorderThicknessProperty),(Border.PaddingProperty,Control.PaddingProperty)})
            border.SetValue(pair.Item1,new TemplateBindingExtension(pair.Item2));
        var content=new FrameworkElementFactory(typeof(ContentPresenter));content.SetValue(FrameworkElement.HorizontalAlignmentProperty,HorizontalAlignment.Center);content.SetValue(FrameworkElement.VerticalAlignmentProperty,VerticalAlignment.Center);border.AppendChild(content);
        var template=new ControlTemplate(typeof(Button)){VisualTree=border};
        foreach(var pair in new[]{(UIElement.IsMouseOverProperty,.86),(Button.IsPressedProperty,.72),(UIElement.IsEnabledProperty,.45)})
        {
            var trigger=new Trigger{Property=pair.Item1,Value=pair.Item1!=UIElement.IsEnabledProperty};
            trigger.Setters.Add(new Setter(UIElement.OpacityProperty,pair.Item2,"Surface"));template.Triggers.Add(trigger);
        }
        var focus=new Trigger{Property=UIElement.IsKeyboardFocusedProperty,Value=true};focus.Setters.Add(new Setter(Border.BorderBrushProperty,Accent,"Surface"));focus.Setters.Add(new Setter(Border.BorderThicknessProperty,new Thickness(2),"Surface"));template.Triggers.Add(focus);
        button.Template=template;
    }
    private static void AddCaption(Button button)
    {
        string name=AutomationProperties.GetName(button);
        string shortName=name switch
        {
            "\u5c55\u5f00\u6216\u6536\u8d77\u8bd5\u5377\u767d\u677f"=>"\u767d\u677f",
            "更多授课工具"=>"更多",
            "\u6750\u6599\u3001\u7b54\u6848\u3001\u89e3\u6790"=>"\u5185\u5bb9",
            "\u8bb2\u9898\u83dc\u5355"=>"\u83dc\u5355",
            "\u6d4f\u89c8\u9898\u9762"=>"\u6d4f\u89c8",
            "画笔"=>"画笔标记", "荧光笔"=>"荧光", "题页总览"=>"题页总览",
            _=>name.Length<=3?name:name[..2]
        };
        var content=new StackPanel{HorizontalAlignment=HorizontalAlignment.Center};
        content.Children.Add(new TextBlock{Text=button.Content?.ToString(),FontSize=16,HorizontalAlignment=HorizontalAlignment.Center});
        content.Children.Add(new TextBlock{Text=shortName,FontSize=10,HorizontalAlignment=HorizontalAlignment.Center});
        button.Content=content;
    }
    private static Button MenuButton(string glyph,string label,Func<(string,Action)[]> actions)
    {
        Button? b=null;b=IconButton(glyph,label,()=>{
            var menu=new ContextMenu();
            foreach(var (text,act) in actions()){var item=new MenuItem{Header=text};item.Click+=(_,_)=>act();menu.Items.Add(item);}
            b!.ContextMenu=menu;menu.PlacementTarget=b;menu.IsOpen=true;
        });return b;
    }
    private async Task Safe(Func<Task> task)
    {try{await task();}catch(Exception e){status.Text=e is ServerException se?$"中心请求失败（{se.Status}）；检查登录和网络":e is InvalidDataException?e.Message:"操作未完成："+e.GetType().Name;}}
    private void SetBusy(bool on)
    {busy=on;toolbar.IsEnabled=!on&&!classroomBlank;stage.IsEnabled=!on&&!classroomBlank;RefreshProjection();}
    private void UpdateStatus()
    {
        prevButton.IsEnabled=paper is not null&&(index>0||(lessonActive&&stepIndex>0));
        nextButton.IsEnabled=paper is not null&&(index+1<questions.Length||(lessonActive&&stepIndex+1<lecturePlan.Steps.Length));
        AutomationProperties.SetName(prevButton,lessonActive?"上一步":"上一题");prevButton.ToolTip=lessonActive?"上一步（到首步后切换上一题）":"上一题";
        AutomationProperties.SetName(nextButton,lessonActive?"下一步":"下一题");nextButton.ToolTip=lessonActive?"下一步（到末步后切换下一题）":"下一题";
        if(prevButton.Content is StackPanel previous&&previous.Children.Count>1&&previous.Children[1] is TextBlock pl)pl.Text=lessonActive?"上一步":"上一题";
        if(nextButton.Content is StackPanel following&&following.Children.Count>1&&following.Children[1] is TextBlock nl)nl.Text=lessonActive?"下一步":"下一题";
        pageButton.Content=paper is null?"0/0":lessonActive?$"题 {index+1}/{questions.Length} · 步 {stepIndex+1}/{lecturePlan.Steps.Length}":$"{index+1}/{questions.Length}";
        var state=localError?"本地保护失败，请勿关闭":Active?.State.Status??(center is null?"尚未登录":paper is null?"请选择发布试卷或历史记录":questions[index].History is {Verified:false}?"历史快照不可验证":"已读取");
        status.Text=paper is null?state:(historyRecord is null?"":"历史 · ")+(lessonActive?(lecturePlan.Saved?"讲稿 · ":"默认步骤 · "):lecturePlan.Notice.Length>0?"讲稿不可用 · ":"")+state;
        status.Foreground=localError?new SolidColorBrush(Color.FromRgb(161,47,72)):StageMuted;status.TextTrimming=localError?TextTrimming.None:TextTrimming.CharacterEllipsis;status.TextWrapping=localError?TextWrapping.Wrap:TextWrapping.NoWrap;
        status.ToolTip=paper is null?status.Text:paper.Name+" · "+status.Text+(lecturePlan.Notice.Length>0?" · "+lecturePlan.Notice:"");
        if(lessonActive)pageButton.ToolTip="试卷题号 · 讲稿步骤；"+lecturePlan.Notice;
        else pageButton.ToolTip="逐题总览"+(lecturePlan.Notice.Length>0?" · "+lecturePlan.Notice:"");
    }    private UIElementBox Overlay(string title)
    {
        CloseAid();SetTimerVisible(false);contentStage.Children.Clear();questionGrid=null;questionInk=null;CloseBoard();
        var card=new StackPanel{Width=420,Margin=new Thickness(30),HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center};
        var heading=new TextBlock{Text=title,FontSize=26,Foreground=Brushes.White,FontWeight=FontWeights.SemiBold,Margin=new Thickness(0,0,0,18)};
        card.Children.Add(heading);contentStage.Children.Add(card);return new UIElementBox(card);
    }
    private record UIElementBox(StackPanel Panel);
    private static TextBlock Label(string caption)=>new(){Text=caption,Foreground=Brushes.White,Margin=new Thickness(0,8,0,3),TextWrapping=TextWrapping.Wrap};
    private void ShowLogin()
    {
        CloseProjection();paper=null;historyRecord=null;questions=[];index=0;stepIndex=-1;lecturePlan=new([],"",false);var form=Overlay("Fenbi · 独立讲题").Panel;
        var defaultOrigin="http://127.0.0.1:8787";
        var saved=Path.Combine(appFolder,"trusted-origin.txt");
        try{if(File.Exists(saved))defaultOrigin=LaunchTicket.NormalizeOrigin(File.ReadAllText(saved)).GetLeftPart(UriPartial.Authority);}catch{/* user can enter origin */}
        form.Children.Add(Label("可信中心服务器（远程需 HTTPS）"));
        var origin=new TextBox{Text=defaultOrigin,FontSize=16,Padding=new Thickness(8)};loginOrigin=origin;form.Children.Add(origin);
        form.Children.Add(Label("中心管理账号"));
        var user=new TextBox{FontSize=16,Padding=new Thickness(8)};form.Children.Add(user);
        form.Children.Add(Label("密码（不记录、不保存在 URI）"));
        var pass=new PasswordBox{FontSize=16,Padding=new Thickness(8)};form.Children.Add(pass);
        var notice=Label(pending is null?"使用自己的中心账号登录后选择已发布试卷。":"收到网页讲题请求。请使用对应中心和账号登录；票据逾期后请从网页重新点击。");loginNotice=notice;form.Children.Add(notice);
        var login=IconButton("登录","登录中心服务器",()=>_ = Safe(async()=>{
            if(busy)return;
            CenterClient? candidate=null;
            try
            {
                var uri=LaunchTicket.NormalizeOrigin(origin.Text);
                if(pending is not null&&LaunchTicket.ProfileFor(uri)!=pending.Profile)
                {notice.Text="当前地址与启动票据的可信配置不匹配，请手动确认实际中心地址。";return;}
                SetBusy(true);candidate=new CenterClient(uri);await candidate.LoginAsync(user.Text,pass.Password);pass.Clear();
                var draftRoot=Path.Combine(appFolder,"drafts");
                AttachAuthenticatedSession(candidate,new DraftStore(draftRoot,candidate.Origin,candidate.Session!.AccountId));candidate=null;
                Directory.CreateDirectory(appFolder);File.WriteAllText(saved,center!.Origin.GetLeftPart(UriPartial.Authority));
                SetBusy(false);
                if(pending is not null){var t=pending;pending=null;try{await Redeem(t);return;}catch{await PickPaper();status.Text="票据已失效或账号不匹配；请选择试卷或网页重试。";return;}}
                await PickPaper();
            }
            catch(Exception ex){notice.Text=ex is ServerException se?$"登录失败（{se.Status}）":"登录失败，请检查服务器地址、证书与连接。";}
            finally{candidate?.Dispose();pass.Clear();SetBusy(false);UpdateStatus();}
        }));login.Margin=new Thickness(0,15,0,2);form.Children.Add(login);
        form.Children.Add(IconButton("取消定位","取消网页定位，手动登录",()=>{pending=null;notice.Text="网页定位已取消，请手动登录并选择试卷。";}));
        form.Children.Add(IconButton("关闭","退出讲题工具",Close));
    }
    internal void AttachAuthenticatedSession(CenterClient client,DraftStore drafts)
    {
        if(client.Session is null)throw new InvalidOperationException("中心账号尚未认证");
        center?.Dispose();center=client;renderer=new NativeQuestionRenderer(client);repository=new AnnotationRepository(client,drafts);
    }
    internal string? CurrentQuestionGid=>paper is null?null:questions[index].Gid;
    internal string CurrentRecordGid=>SessionRecord;
    internal int CurrentStepIndex=>stepIndex;
    internal int CurrentStepCount=>lecturePlan.Steps.Length;
    internal LessonStep? CurrentLessonStep=>lessonActive?lecturePlan.Steps[stepIndex]:null;
    internal string LessonNotice=>lecturePlan.Notice;
    internal int? CurrentBoardPage=>boardOpen?boardIndex:null;
    internal Scope? ActiveScope=>Active?.State.Scope;
    internal InkSurface? ActiveSurface=>Active;
    public async void ActivateFromProtocol(LaunchTicket? ticket)
    {
        if(WindowState==WindowState.Minimized)WindowState=WindowState.Maximized;Activate();
        if(ticket is null)return;
        pending=ticket;
        if(center is not null&&LaunchTicket.ProfileFor(center.Origin)==ticket.Profile&&!busy)
        {
            pending=null;await Safe(async()=>{try{await Redeem(ticket);}catch{status.Text="票据失效或当前账号不匹配；请在网页重试。";}});
        }
        else if(center is null){if(loginNotice is not null)loginNotice.Text="收到讲题请求。请确认可信中心地址与账号，登录后兑换短期票据。";}
        else status.Text="启动票据来自另一可信中心；请手动切换对应中心和账号。";
    }
    private async Task Redeem(LaunchTicket ticket)
    {
        if(center is null)throw new InvalidOperationException("未登录");
        if(ticket.Profile!=LaunchTicket.ProfileFor(center.Origin))throw new InvalidOperationException("来源不匹配");
        var target=await center.Redeem(ticket);
        await OpenPaper(target.PaperGid,target.QuestionGid??"",target.LessonStep);
    }
    private async Task PickPaper()
    {
        if(center is null){ShowLogin();return;}if(busy)return;
        ProtectActive();SetBusy(true);
        try
        {
            var data=await center.Papers();
            CloseProjection();paper=null;historyRecord=null;questions=[];index=0;stepIndex=-1;lecturePlan=new([],"",false);
            var form=Overlay("请选择试卷").Panel;form.Width=560;
            var search=new TextBox{FontSize=16,Padding=new Thickness(8),Margin=new Thickness(0,0,0,8)};
            var list=new ListBox{DisplayMemberPath="Name",Height=360,FontSize=17};var options=data.Papers.Where(p=>p.Published&&!p.Disabled).ToArray();
            list.ItemsSource=options;search.TextChanged+=(_,_)=>list.ItemsSource=options.Where(p=>p.Name.Contains(search.Text,StringComparison.OrdinalIgnoreCase)).ToArray();
            form.Children.Add(Label("以上均为中心账号可读取的已发布试卷"));form.Children.Add(search);form.Children.Add(list);
            Action open=()=>{if(list.SelectedItem is PaperSummary p)_=Safe(()=>OpenPaper(p.Gid));};
            list.MouseDoubleClick+=(_,_)=>open();form.Children.Add(IconButton("进入","打开选中的整卷",open));
            form.Children.Add(IconButton("历史作答","历史作答快照回看",()=>_ = Safe(PickHistory)));
            form.Children.Add(IconButton("切换账号","切换可信中心或账号",()=>_ = Safe(SignOut)));
        }
        finally{SetBusy(false);UpdateStatus();}
    }
    private async Task PickHistory()
    {
        if(center is null){ShowLogin();return;}if(busy)return;
        ProtectActive();SetBusy(true);RecordSummary? chosen=null;
        try
        {
            var dlg=new Window{Owner=this,Title="历史作答快照回看",Width=760,Height=520,WindowStartupLocation=WindowStartupLocation.CenterOwner,ShowInTaskbar=false};
            var panel=new DockPanel{Margin=new Thickness(16)};
            var hint=new TextBlock{Text="仅展示已提交的作答记录；不可验证的历史题面不会从当前题库补取。",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,8)};
            DockPanel.SetDock(hint,Dock.Top);panel.Children.Add(hint);
            var filter=new TextBox{FontSize=16,Padding=new Thickness(6),Margin=new Thickness(0,0,0,8)};
            AutomationProperties.SetName(filter,"搜索本页历史记录");DockPanel.SetDock(filter,Dock.Top);panel.Children.Add(filter);
            var controls=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Right};DockPanel.SetDock(controls,Dock.Bottom);panel.Children.Add(controls);
            var list=new ListBox{DisplayMemberPath="Label",FontSize=15};panel.Children.Add(list);
            var info=new TextBlock{Margin=new Thickness(8),VerticalAlignment=VerticalAlignment.Center};
            int offset=0,total=0;bool loading=false,closed=false;RecordSummary[] rows=[];
            var previous=new Button{Content="上一页",Padding=new Thickness(10),Margin=new Thickness(3)};
            var next=new Button{Content="下一页",Padding=new Thickness(10),Margin=new Thickness(3)};
            var open=new Button{Content="打开选中记录",Padding=new Thickness(10),Margin=new Thickness(3),IsDefault=true};
            controls.Children.Add(previous);controls.Children.Add(info);controls.Children.Add(next);controls.Children.Add(open);
            void Filter()=>list.ItemsSource=rows.Where(r=>r.Label.Contains(filter.Text,StringComparison.OrdinalIgnoreCase)).ToArray();
            async Task Load(int wanted)
            {
                if(loading||closed||center is null)return;loading=true;previous.IsEnabled=next.IsEnabled=open.IsEnabled=false;
                try
                {
                    var data=await center.Records(wanted);if(closed)return;
                    offset=wanted;total=data.Total;rows=(data.Records??[]).Where(r=>r.Finalized).ToArray();Filter();
                    info.Text=$"第 {offset/100+1} 页 · 本页已提交 {rows.Length} 条 · 共 {total} 条";
                }
                catch{if(!closed)info.Text="历史记录读取失败，请重试";}
                finally{loading=false;if(!closed){previous.IsEnabled=offset>0;next.IsEnabled=offset+100<total;open.IsEnabled=rows.Length>0;}}
            }
            void OpenSelected(){if(!loading&&list.SelectedItem is RecordSummary r){chosen=r;dlg.DialogResult=true;}}
            filter.TextChanged+=(_,_)=>Filter();
            previous.Click+=async(_,_)=>await Load(Math.Max(0,offset-100));
            next.Click+=async(_,_)=>await Load(offset+100);
            open.Click+=(_,_)=>OpenSelected();list.MouseDoubleClick+=(_,_)=>OpenSelected();
            dlg.Closed+=(_,_)=>closed=true;dlg.Content=panel;
            await Load(0);dlg.ShowDialog();
        }
        finally{SetBusy(false);UpdateStatus();}
        if(chosen is not null)await OpenRecord(chosen.Gid);
    }
    internal async Task OpenPaper(string gid,string question="",int lessonStep=-1)
    {
        if(center is null||busy)return;ProtectActive();SetBusy(true);
        var prior=paper;var priorContext=context;var priorQuestions=questions;var priorIndex=index;var priorView=view;
        var priorRecord=historyRecord;var priorPlan=lecturePlan;var priorStep=stepIndex;
        try
        {
            var ctx=await center.Context(gid,question);
            if(ctx.PaperGid!=gid||(!string.IsNullOrEmpty(question)&&ctx.QuestionPaperGid!=gid))throw new InvalidDataException("题卷定位与授权不一致");
            var loaded=await center.Paper(gid);
            if(loaded.Gid!=gid||!loaded.Published)throw new InvalidDataException("当前试卷未发布");
            var enabled=loaded.Questions.Where(q=>!q.Disabled&&q.PaperGid==gid).OrderBy(q=>q.Position).ToArray();
            if(enabled.Length==0)throw new InvalidDataException("试卷没有可讲题目");
            var pos=string.IsNullOrEmpty(question)?0:Array.FindIndex(enabled,q=>q.Gid==question);if(pos<0)throw new InvalidDataException("定位题已禁用或不存在");
            paper=loaded;context=ctx;questions=enabled;historyRecord=null;
            await PresentQuestion(pos,"question",lessonStep>=0?lessonStep:null);
        }
        catch{paper=prior;context=priorContext;questions=priorQuestions;index=priorIndex;view=priorView;historyRecord=priorRecord;lecturePlan=priorPlan;stepIndex=priorStep;throw;}
        finally{SetBusy(false);UpdateStatus();}
    }
    internal async Task OpenRecord(string gid,string question="")
    {
        if(center is null||busy)return;ProtectActive();SetBusy(true);
        var prior=paper;var priorContext=context;var priorQuestions=questions;var priorIndex=index;var priorView=view;
        var priorRecord=historyRecord;var priorPlan=lecturePlan;var priorStep=stepIndex;
        try
        {
            // Record-only context avoids dependence on the current question or whether its paper remains published.
            var ctx=await center.HistoryContext(gid);
            var record=await center.Record(gid);
            if(record.Gid!=gid||ctx.RecordGid!=gid)throw new InvalidDataException("历史记录定位与授权不一致");
            var rows=HistoryPlayback.Questions(record,ctx);
            int pos=string.IsNullOrEmpty(question)?0:Array.FindIndex(rows,q=>q.Gid==question);
            if(pos<0)throw new InvalidDataException("历史记录不包含目标题目");
            var name=string.IsNullOrWhiteSpace(record.PaperName)?record.Name:record.PaperName;
            paper=new(record.PaperGid??"",name,true,rows);
            historyRecord=record;context=ctx;questions=rows;
            await PresentQuestion(pos,"question");
        }
        catch{paper=prior;context=priorContext;questions=priorQuestions;index=priorIndex;view=priorView;historyRecord=priorRecord;lecturePlan=priorPlan;stepIndex=priorStep;throw;}
        finally{SetBusy(false);UpdateStatus();}
    }
    internal async Task ShowQuestion(int i,string mode)
    {
        if(busy||paper is null||i<0||i>=questions.Length)return;
        ProtectActive();SetBusy(true);
        try{await PresentQuestion(i,mode);}finally{SetBusy(false);UpdateStatus();}
    }
    internal async Task ShowLesson(int i,int step)
    {
        if(busy||paper is null||i<0||i>=questions.Length)return;
        ProtectActive();SetBusy(true);
        try{await PresentQuestion(i,"question",Math.Max(0,step));}finally{SetBusy(false);UpdateStatus();}
    }
    internal async Task Navigate(int direction)
    {
        if(busy||paper is null||direction is not (-1 or 1))return;
        if(!lessonActive){await ShowQuestion(index+direction,"question");return;}
        if(stepIndex+direction>=0&&stepIndex+direction<lecturePlan.Steps.Length){await ShowLesson(index,stepIndex+direction);return;}
        if(index+direction>=0&&index+direction<questions.Length)
            await ShowLesson(index+direction,direction<0?int.MaxValue:0);
    }
    private async Task StepOverview()
    {
        if(paper is null||busy)return;
        if(!lessonActive)await ShowLesson(index,0);
        if(!lessonActive)return;
        var dlg=new Window{Owner=this,Title="本题讲稿步骤",Width=540,Height=460,WindowStartupLocation=WindowStartupLocation.CenterOwner,ShowInTaskbar=false};
        var p=new DockPanel{Margin=new Thickness(12)};
        var hint=new TextBlock{Text=lecturePlan.Notice,Margin=new Thickness(0,0,0,8),TextWrapping=TextWrapping.Wrap};DockPanel.SetDock(hint,Dock.Top);p.Children.Add(hint);
        var items=lecturePlan.Steps.Select((s,i)=>new{Index=i,Label=$"{i+1:00}  {(s.IsKeyPoint?"★ ":"")}{(string.IsNullOrWhiteSpace(s.Title)?s.Type:s.Title)}"}).ToArray();
        var lb=new ListBox{ItemsSource=items,DisplayMemberPath="Label",SelectedIndex=stepIndex,FontSize=16};
        var open=new Button{Content="跳转步骤",IsDefault=true,Height=36,Margin=new Thickness(0,8,0,0)};DockPanel.SetDock(open,Dock.Bottom);p.Children.Add(open);p.Children.Add(lb);
        open.Click+=(_,_)=>{if(lb.SelectedIndex>=0)dlg.DialogResult=true;};lb.MouseDoubleClick+=(_,_)=>{if(lb.SelectedIndex>=0)dlg.DialogResult=true;};
        dlg.Content=p;if(dlg.ShowDialog()==true&&lb.SelectedIndex>=0)await ShowLesson(index,lb.SelectedIndex);
    }
    private async Task PresentQuestion(int i,string mode,int? requestedStep=null)
    {
        if(renderer is null||repository is null||paper is null||context is null||center is null)return;
        var q=questions[i];
        var fingerprint=q.History is {Verified:true} frozen?frozen.Fingerprint:
            context.Fingerprints.TryGetValue(q.Gid,out var f)&&LessonPlayback.ValidFingerprint(f)?f:
            Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(q,Contract.Json)));
        var plan=new LessonPlan([],"",false);
        int targetStep=-1;
        if(requestedStep is not null)
        {
            if(i==index&&lessonActive&&lecturePlan.Steps.Length>0&&
                questionInk?.State.Scope.RecordGid==SessionRecord&&questionInk?.State.Scope.QuestionGid==q.Gid&&
                questionInk?.State.Scope.ContentFingerprint.StartsWith(fingerprint+":",StringComparison.Ordinal)==true)
                plan=lecturePlan;
            else
            {
                LessonResponse? response=null;
                if(historyRecord is null){try{response=await center.Lesson(q.Gid);}catch(ServerException){}catch(System.Net.Http.HttpRequestException){}catch(TaskCanceledException){}catch(JsonException){}}
                plan=LessonPlayback.Resolve(q,fingerprint,response);
            }
            if(plan.Steps.Length>0)
            {
                targetStep=requestedStep.Value==int.MaxValue?plan.Steps.Length-1:requestedStep.Value;
                if(targetStep>=plan.Steps.Length||targetStep<0){targetStep=-1;plan=plan with {Notice=plan.Notice+" · 请求步骤不存在，已保留整题模式"};}
            }
        }
        var step=targetStep>=0?plan.Steps[targetStep]:null;
        var native=await renderer.Build(q,mode,i+1,step:step);
        PageState? state=null;
        if(q.History is not {Verified:false})
        {
            var scope=step is not null?Scope.NativeLesson(paper.Gid,SessionRecord,q.Gid,step,fingerprint,native.Geometry):
                historyRecord is not null?Scope.NativeHistory(paper.Gid,SessionRecord,q.Gid,mode,fingerprint,native.Geometry):
                Scope.Native(paper.Gid,q.Gid,mode,fingerprint,native.Geometry);
            state=await repository.Open(scope,native.Height);
        }
        bool retainBoard=boardInk?.State.Scope.PaperGid==paper.Gid&&boardInk?.State.Scope.RecordGid==SessionRecord&&boardBorder is not null;
        if(!retainBoard){CloseBoard();boardIndex=1;}
        var grid=new Grid{Width=Contract.Width,Height=native.Height,Background=Brushes.White,HorizontalAlignment=HorizontalAlignment.Center};
        grid.Children.Add(native.Content);
        questionGrid=grid;questionInk=state is null?null:Surface(state,false);if(questionInk is not null)grid.Children.Add(questionInk);
        scroll.Content=grid;contentStage.Children.Clear();contentStage.Children.Add(scroll);
        if(retainBoard)contentStage.Children.Add(boardBorder!);
        index=i;view=mode;lecturePlan=plan;stepIndex=targetStep;scroll.ScrollToTop();SetTool(tool);Fit();UpdateStatus();
    }
    private InkSurface Surface(PageState state,bool board)
    {
        var ink=new InkSurface(state,board);ink.Edited+=()=>Persist(state);
        ink.TextRequested=_=>InputText();ink.InkColor=color;ink.InkWidth=width;ink.SetTool(tool);return ink;
    }
    private string? InputText()
    {
        var w=new Window{Owner=this,Title="文字批注",Width=420,Height=200,WindowStartupLocation=WindowStartupLocation.CenterOwner,ShowInTaskbar=false};
        var p=new DockPanel{Margin=new Thickness(10)};var box=new TextBox{TextWrapping=TextWrapping.Wrap,AcceptsReturn=true,MaxLength=Contract.MaxNoteChars};
        var ok=new Button{Content="保存文字",Height=38,Margin=new Thickness(0,5,0,0),IsDefault=true};ok.Click+=(_,_)=>w.DialogResult=true;
        DockPanel.SetDock(ok,Dock.Bottom);p.Children.Add(ok);p.Children.Add(box);w.Content=p;box.Focus();return w.ShowDialog()==true?box.Text:null;
    }
    private async Task Overview()
    {
        if(paper is null||busy)return;
        int target=-1;
        var dlg=CreateOverviewDialog(i=>target=i);
        if(dlg.ShowDialog()==true&&target>=0){if(lessonActive)await ShowLesson(target,0);else await ShowQuestion(target,"question");}
    }
    internal Window CreateOverviewDialog(Action<int> select)
    {
        var dlg=new Window{Title="题页总览",Width=Math.Min(760,Math.Max(380,ActualWidth>0?ActualWidth:Width)),Height=Math.Min(530,Math.Max(340,ActualHeight>0?ActualHeight:Height)),MinWidth=360,MinHeight=300,WindowStartupLocation=WindowStartupLocation.CenterOwner,ShowInTaskbar=false,Background=StageCard};
        if(IsLoaded)dlg.Owner=this;
        var p=new DockPanel{Margin=new Thickness(16),Background=StageCard};
        var header=new DockPanel{Margin=new Thickness(0,0,0,10)};
        var cancel=new Button{Content="关闭",IsCancel=true,MinWidth=70,MinHeight=36};DockPanel.SetDock(cancel,Dock.Right);header.Children.Add(cancel);
        header.Children.Add(new TextBlock{Text=$"题页总览 · 第 {index+1} / {questions.Length} 题",FontSize=18,FontWeight=FontWeights.SemiBold,Foreground=StageInk,VerticalAlignment=VerticalAlignment.Center});
        DockPanel.SetDock(header,Dock.Top);p.Children.Add(header);
        var prompt=new TextBlock{Text="搜索题号或题干",Foreground=StageMuted,Margin=new Thickness(0,0,0,4)};DockPanel.SetDock(prompt,Dock.Top);p.Children.Add(prompt);
        var search=new TextBox{FontSize=16,Padding=new Thickness(6),Margin=new Thickness(0,0,0,10)};AutomationProperties.SetName(search,"搜索题号或题干");DockPanel.SetDock(search,Dock.Top);p.Children.Add(search);
        var footer=new DockPanel{Margin=new Thickness(0,9,0,0)};
        var controls=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
        var prev=new Button{Content="上一组",MinHeight=34,Padding=new Thickness(8,4,8,4)};
        var counter=new TextBlock{Margin=new Thickness(10,0,10,0),VerticalAlignment=VerticalAlignment.Center};
        var next=new Button{Content="下一组",MinHeight=34,Padding=new Thickness(8,4,8,4)};
        controls.Children.Add(prev);controls.Children.Add(counter);controls.Children.Add(next);
        DockPanel.SetDock(controls,Dock.Right);footer.Children.Add(controls);
        var count=new TextBlock{VerticalAlignment=VerticalAlignment.Center,Foreground=StageMuted};footer.Children.Add(count);
        DockPanel.SetDock(footer,Dock.Bottom);p.Children.Add(footer);
        var cards=new System.Windows.Controls.Primitives.UniformGrid{Columns=dlg.Width<570?1:2,VerticalAlignment=VerticalAlignment.Top};
        var scroller=new ScrollViewer{Content=cards,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled};p.Children.Add(scroller);
        var summaries=questions.Select(q=>LectureCatalog.Summary(q.Stem)).ToArray();
        int page=index/LectureCatalog.PageSize;
        int[] filtered=[];
        void Choose(int i){select(i);dlg.DialogResult=true;}
        void Refresh(bool filter)
        {
            if(filter){filtered=LectureCatalog.Filter(summaries,search.Text);page=0;}
            int pages=Math.Max(1,(filtered.Length+LectureCatalog.PageSize-1)/LectureCatalog.PageSize);
            page=Math.Clamp(page,0,pages-1);cards.Children.Clear();
            foreach(var i in filtered.Skip(page*LectureCatalog.PageSize).Take(LectureCatalog.PageSize))
            {
                int captured=i;
                var row=new StackPanel{Orientation=Orientation.Horizontal};
                row.Children.Add(new TextBlock{Text=(i+1).ToString(),FontWeight=FontWeights.SemiBold,MinWidth=34,VerticalAlignment=VerticalAlignment.Center});
                row.Children.Add(new TextBlock{Text=summaries[i],TextTrimming=TextTrimming.CharacterEllipsis,TextWrapping=TextWrapping.Wrap,MaxHeight=39,Width=190,VerticalAlignment=VerticalAlignment.Center});
                var card=new Button{Content=row,MinHeight=54,Margin=new Thickness(3),Padding=new Thickness(7),HorizontalContentAlignment=HorizontalAlignment.Left,Background=i==index?Accent:StageCard,Foreground=i==index?Brushes.White:StageInk,BorderBrush=i==index?Accent:StageLine,ToolTip=$"第 {i+1} 题 · {summaries[i]}"};
                AutomationProperties.SetName(card,$"第 {i+1} 题 {summaries[i]}");card.Click+=(_,_)=>Choose(captured);cards.Children.Add(card);
            }
            count.Text=filtered.Length==0?"未找到相关题目":$"{filtered.Length} 道题";counter.Text=$"{page+1} / {pages}";
            prev.IsEnabled=page>0;next.IsEnabled=page+1<pages;scroller.ScrollToTop();
        }
        filtered=LectureCatalog.Filter(summaries,"");Refresh(false);
        search.TextChanged+=(_,_)=>Refresh(true);prev.Click+=(_,_)=>{page--;Refresh(false);};next.Click+=(_,_)=>{page++;Refresh(false);};
        search.PreviewKeyDown+=(_,e)=>{if(e.Key==Key.Enter&&filtered.Length==1){e.Handled=true;Choose(filtered[0]);}};
        dlg.SizeChanged+=(_,_)=>cards.Columns=dlg.ActualWidth<570?1:2;
        dlg.Loaded+=(_,_)=>search.Focus();dlg.Content=p;
        return dlg;
    }
    internal async Task ToggleBoard()
    {
        if(paper is null||busy)return;
        if(boardOpen){ProtectActive();CloseBoard();SetTool(tool);return;}
        await ShowBoard(boardIndex);
    }
    internal async Task ShowBoard(int n)
    {
        if(repository is null||paper is null||busy||n<1||n>Contract.BoardPages)return;
        ProtectActive();SetBusy(true);
        try
        {
            var state=await repository.Open(historyRecord is null?Scope.Board(paper.Gid,n):Scope.HistoryBoard(paper.Gid,SessionRecord,n),Contract.BoardHeight,true);
            CloseBoard();boardIndex=n;
            var panel=new DockPanel{Background=Dark,LastChildFill=true};
            var header=new WrapPanel{Background=Panel,HorizontalAlignment=HorizontalAlignment.Center};
            DockPanel.SetDock(header,Dock.Top);panel.Children.Add(header);
            header.Children.Add(IconButton("‹","上一张白板",()=>_ = Safe(()=>ShowBoard(boardIndex-1))));
            header.Children.Add(new TextBlock{Text=$"{(historyRecord is null?"试卷":"历史独立")}白板 {n}/12",Foreground=Brushes.White,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(8)});
            header.Children.Add(IconButton("›","下一张白板",()=>_ = Safe(()=>ShowBoard(boardIndex+1))));
            header.Children.Add(MenuButton("▦","白板背景",()=>new[]{("white","白纸"),("grid","网格"),("lines","横线"),("dots","点阵")}.Select(x=>(x.Item2,(Action)(()=>EditState(s=>{s.BeforeEdit();s.Doc.BoardBackground=x.Item1;s.Change();return true;})))).ToArray()));
            header.Children.Add(IconButton("↑","收起白板",()=>_ = Safe(ToggleBoard)));
            foreach(var button in header.Children.OfType<Button>())AddCaption(button);
            boardInk=Surface(state,true);boardViewbox=new Viewbox{Stretch=Stretch.Uniform,StretchDirection=StretchDirection.Both,Child=boardInk,Margin=new Thickness(8)};
            panel.Children.Add(boardViewbox);
            boardBorder=new Border{BorderBrush=Accent,BorderThickness=new Thickness(1),Background=Dark,Child=panel,HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Top,Margin=new Thickness(12,4,12,4)};
            contentStage.Children.Add(boardBorder);if(tool==InkTool.Browse)tool=InkTool.Pen;SetTool(tool);Fit();
        }
        finally{SetBusy(false);UpdateStatus();}
    }
    private void CloseBoard()
    {
        if(boardInk is not null)boardInk.Finish();
        if(boardBorder is not null)contentStage.Children.Remove(boardBorder);
        boardBorder=null;boardInk=null;boardViewbox=null;ApplyToolProperties();
    }
    private void Fit()
    {
        if(questionGrid is not null)
        {
            double scale=autoFit?Math.Clamp((stage.ActualWidth-65)/Contract.Width,.28,1.55):lectureZoom;
            lectureZoom=scale;questionGrid.LayoutTransform=new ScaleTransform(scale,scale);
        }
        if(boardBorder is not null)
        {
            boardBorder.Width=Math.Max(220,Math.Min(1050,stage.ActualWidth-24));
            boardBorder.Height=Math.Clamp(stage.ActualHeight*.68,170,620);
        }
    }
    private void SetTool(InkTool value)
    {
        CloseAid();tool=value;ApplyToolProperties();
        // highlight the matching persistent tool button, including accessible labels
        var map=new Dictionary<InkTool,string>{{InkTool.Browse,"浏览题面"},{InkTool.Pen,"画笔"},{InkTool.Highlighter,"荧光笔"},{InkTool.Eraser,"橡皮"}};
        if(activeToolButton is not null)PaintStageButton(activeToolButton,false);activeToolButton=null;
        if(!map.ContainsKey(value))PaintStageButton(aidMenuButton,true);
        if(map.TryGetValue(value,out string? label))
        {
            var match=toolbar.Buttons.FirstOrDefault(b=>AutomationProperties.GetName(b)==label);
            if(match is not null){PaintStageButton(match,true);activeToolButton=match;}
        }
    }
    private void ApplyToolProperties()
    {
        if(questionInk is not null){questionInk.InkColor=color;questionInk.InkWidth=width;questionInk.SetTool(boardOpen||aidLayer.Mode!=TeachingAidMode.None?InkTool.Browse:tool);}
        if(boardInk is not null){boardInk.InkColor=color;boardInk.InkWidth=width;boardInk.SetTool(aidLayer.Mode==TeachingAidMode.None?tool:InkTool.Browse);}
    }
    internal TeachingAidMode ActiveAid => aidLayer.Mode;
    internal TeachingAidLayer AidLayer => aidLayer;
    internal TeachingCountdown Countdown => countdown;
    internal bool TimerVisible => countdownPanel.Visibility==Visibility.Visible;
    internal double LectureZoom => lectureZoom;
    internal FrameworkElement? ActiveExportContent => boardOpen?boardInk:questionGrid;
    internal void SwitchAid(TeachingAidMode mode)
    {
        if(paper is null || busy)return;
        if(mode==TeachingAidMode.None || mode==aidLayer.Mode){SetTool(tool);return;}
        if(mode==TeachingAidMode.RegionCapture&&ActiveExportContent is null)return;
        try{ProtectActive();}catch{status.Text="本地草稿尚未保护，无法切换授课工具";return;}CloseAid();aidLayer.Open(mode);ApplyToolProperties();
        if(mode==TeachingAidMode.RegionCapture){var visible=CaptureBounds();if(visible.IsEmpty||visible.Width<8||visible.Height<8){SetTool(tool);status.Text="当前没有可截图区域";return;}aidLayer.SetCaptureBounds(visible);}
        if(activeToolButton is not null)PaintStageButton(activeToolButton,false);
        PaintStageButton(aidMenuButton,true);
        var controls=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center};
        string name=mode switch{TeachingAidMode.Spotlight=>"聚光灯",TeachingAidMode.Laser=>"激光笔",TeachingAidMode.Magnifier=>"放大镜",TeachingAidMode.RegionCapture=>"拖动框选内容区域，松开保存 PNG",_=>"遮幕"};
        controls.Children.Add(Label(name+"  ·  临时演示"));
        if(mode is TeachingAidMode.Spotlight or TeachingAidMode.Magnifier)
            controls.Children.Add(AidSlider("范围",60,300,aidLayer.Radius,v=>aidLayer.Radius=v));
        if(mode==TeachingAidMode.Magnifier)
            controls.Children.Add(AidSlider("倍率",1.5,3,aidLayer.Magnification,v=>aidLayer.Magnification=v,.5));
        if(mode==TeachingAidMode.Curtain)
        {
            var holder=AidSlider("显示",0,100,aidLayer.Reveal*100,v=>aidLayer.Reveal=v/100,5);
            var reveal=(Slider)holder.Children[1];
            revealHandler=v=>reveal.Value=v*100;aidLayer.RevealChanged+=revealHandler;

            controls.Children.Add(holder);
        }
        var close=IconButton("结束","结束临时授课工具",()=>SetTool(tool));close.FontSize=13;controls.Children.Add(close);
        aidPanel.Child=controls;aidPanel.Visibility=Visibility.Visible;
    }
    private static StackPanel AidSlider(string label,double min,double max,double initial,Action<double> changed,double step=10)
    {
        var host=new StackPanel{Orientation=Orientation.Horizontal,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(6,0,6,0)};
        host.Children.Add(Label(label));
        var bar=new Slider{Minimum=min,Maximum=max,Value=initial,TickFrequency=step,IsSnapToTickEnabled=false,Width=110,VerticalAlignment=VerticalAlignment.Center};
        AutomationProperties.SetName(bar,label);bar.ValueChanged+=(_,e)=>changed(e.NewValue);host.Children.Add(bar);return host;
    }
    private void CloseAid()
    {
        if(revealHandler is not null){aidLayer.RevealChanged-=revealHandler;revealHandler=null;}aidLayer.Close();aidPanel.Visibility=Visibility.Collapsed;aidPanel.Child=null;
        if(aidMenuButton is not null)PaintStageButton(aidMenuButton,false);
    }
    internal void SetTimerVisible(bool show)
    {
        if(show && paper is null)return;
        countdownPanel.Visibility=show?Visibility.Visible:Visibility.Collapsed;
        if(!show){countdown.Pause();countdownTick.Stop();}
        UpdateCountdown();
    }
    internal void ToggleCountdown(){countdown.Toggle();UpdateCountdown();}
    private void UpdateCountdown()
    {
        countdownText.Text=countdown.Display;
        countdownNotice.Text=countdown.Remaining==TimeSpan.Zero?"时间到":"";
        countdownText.Foreground=countdown.Remaining==TimeSpan.Zero?Brushes.Gold:Brushes.White;
        countdownStart.Content=countdown.Running?"暂停":"开始";
        if(countdown.Running&&TimerVisible){if(!countdownTick.IsEnabled)countdownTick.Start();}
        else countdownTick.Stop();
    }
    internal void ChangeZoom(double delta)
    {
        if(questionGrid is null)return;if(aidLayer.Mode==TeachingAidMode.RegionCapture)SetTool(tool);autoFit=false;lectureZoom=Math.Clamp(lectureZoom+delta,.28,3);Fit();
    }
    internal Rect CaptureBounds()
    {
        var source=ActiveExportContent;
        if(source is null||source.ActualWidth<=0||source.ActualHeight<=0)return Rect.Empty;
        var bounds=source.TransformToAncestor(contentStage).TransformBounds(new Rect(0,0,source.ActualWidth,source.ActualHeight));
        bounds.Intersect(new Rect(0,0,contentStage.ActualWidth,contentStage.ActualHeight));
        if(!boardOpen)
        {
            var viewport=scroll.TransformToAncestor(contentStage).TransformBounds(new Rect(0,0,Math.Min(scroll.ActualWidth,scroll.ViewportWidth),Math.Min(scroll.ActualHeight,scroll.ViewportHeight)));
            bounds.Intersect(viewport);
        }
        return bounds;
    }
    internal System.Windows.Media.Imaging.BitmapSource CaptureRegion(Rect stageRegion)
    {
        var source=ActiveExportContent??throw new InvalidOperationException("当前没有可截图内容");
        stageRegion.Intersect(CaptureBounds());
        if(stageRegion.IsEmpty)throw new InvalidOperationException("选区不在当前可见内容内");
        var inverse=source.TransformToAncestor(contentStage).Inverse??throw new InvalidOperationException("当前布局无法截图");
        return NativePngExport.RenderRegion(source,inverse.TransformBounds(stageRegion));
    }
    private void SaveSelectedRegion(Rect rect)
    {
        try
        {
            var bitmap=CaptureRegion(rect);
            SetTool(tool);
            var dialog=new Microsoft.Win32.SaveFileDialog{Filter="PNG 图片|*.png",FileName=boardOpen?$"白板-{boardIndex}-选区.png":$"题目-{index+1}-选区.png"};
            if(dialog.ShowDialog(this)==true){NativePngExport.SaveBitmap(bitmap,dialog.FileName);status.Text="选区 PNG 已导出";}
        }
        catch{SetTool(tool);status.Text="区域截图失败，请重试";}
    }
    private void ExportPng()
    {
        if(Active is not InkSurface ink)return;
        try
        {
            ProtectActive();
            FrameworkElement? source=ActiveExportContent;
            if(source is null)return;
            var dialog=new Microsoft.Win32.SaveFileDialog{Filter="PNG 图片|*.png",FileName=boardOpen?$"白板-{boardIndex}.png":$"题目-{index+1}.png"};
            if(dialog.ShowDialog(this)==true){NativePngExport.Save(source,Contract.Width,ink.State.Height,dialog.FileName);status.Text="PNG 已导出";}
        }
        catch{status.Text="PNG 导出失败，请检查文件路径及当前题面";}
    }
    private void Persist(PageState state)
    {
        try{repository?.Persist(state);localError=false;timer.Stop();timer.Start();}
        catch{localError=true;}
        UpdateStatus();
    }
    private void ProtectActive()
    {
        Active?.Finish();
        if(repository is null)return;
        foreach(var p in repository.Pages.Where(p=>p.Dirty))repository.Persist(p);
        localError=false;
    }
    private async Task Flush()
    {
        if(repository is null||flushing)return;flushing=true;
        try{await repository.Flush();}
        finally{flushing=false;UpdateStatus();}
    }
    private void EditState(Func<PageState,bool> edit)
    {
        var a=Active;if(a is null||a.State.Conflict)return;a.Finish();
        if(edit(a.State)){a.Refresh();Persist(a.State);}
    }
    private void ClearCurrent()
    {
        if(Active is null||Active.State.Conflict)return;
        if(MessageBox.Show(this,boardOpen?"只清空当前试卷白板，可撤销。":"只清空当前题页批注，可撤销。","清空批注",MessageBoxButton.OKCancel)!=MessageBoxResult.OK)return;
        EditState(p=>{p.Clear();return true;});
    }
    private async Task ResolveServer()
    {
        if(repository is null||Active is not InkSurface ink||!ink.State.Conflict)return;
        if(MessageBox.Show(this,"确认丢弃本机冲突稿并采用服务器版本？","版本冲突",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
        ink.SetState(await repository.UseServer(ink.State.Scope));ApplyToolProperties();UpdateStatus();
    }
    private async Task ResolveLocal()
    {
        if(repository is null||Active is not InkSurface ink||!ink.State.Conflict)return;
        if(MessageBox.Show(this,"确认使用本机冲突稿更新服务器这一页？","版本冲突",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
        ink.SetState(await repository.KeepLocal(ink.State.Scope));ApplyToolProperties();UpdateStatus();
    }
    private void CopyQuestion()
    {
        if(paper is null)return;var q=questions[index];Clipboard.SetText(q.Stem+"\n"+string.Join("\n",q.Choices().Select(x=>x.Key+". "+x.Text)));
    }
    private void Export()
    {
        if(Active is not InkSurface ink)return;
        var dlg=new Microsoft.Win32.SaveFileDialog{Filter="注释 JSON|*.json",FileName="lecture-annotation.json"};
        if(dlg.ShowDialog(this)==true)File.WriteAllText(dlg.FileName,JsonSerializer.Serialize(new{scope=ink.State.Scope,payload=ink.State.Doc},Contract.Json));
    }
    internal ProjectionFrame? BuildProjectionFrame()
    {
        // Never mirror the teacher window, menu, login, selector, or any other application.
        if(projectionBlank||classroomBlank||paper is null||busy||closing||WindowState==WindowState.Minimized||ActiveExportContent is not { } source)return null;
        try
        {
            var bounds=CaptureBounds();
            if(bounds.IsEmpty||bounds.Width<=0||bounds.Height<=0)return null;
            var inverse=source.TransformToAncestor(contentStage).Inverse;if(inverse is null)return null;
            var crop=inverse.TransformBounds(bounds);
            crop.Intersect(new Rect(0,0,source.ActualWidth,source.ActualHeight));
            if(crop.IsEmpty||crop.Width<=0||crop.Height<=0)return null;
            // Only aids that do not sample teacher content are safe on the audience display.
            bool safeAid=aidLayer.Mode is TeachingAidMode.Spotlight or TeachingAidMode.Laser or TeachingAidMode.Curtain;
            return new(source,crop,safeAid?aidLayer:null,bounds,TimerVisible?countdown.Display:null);
        }
        catch{return null;}
    }
    private void ChooseProjection()
    {
        if(paper is null||busy||ActiveExportContent is null){status.Text="请先打开试卷或历史讲题";return;}
        var choices=LectureDisplays.Other(this);
        var dialog=new Window{Title="副屏演示",Owner=this,Width=510,Height=385,MinWidth=400,MinHeight=320,
            WindowStartupLocation=WindowStartupLocation.CenterOwner,Background=Dark,Foreground=Brushes.White};
        var panel=new StackPanel{Margin=new Thickness(15)};
        panel.Children.Add(Label("选择教室显示器 · 只读镜像"));
        panel.Children.Add(new TextBlock{Text="只显示当前可见题面或白板及课堂笔迹；不会投射登录、菜单或其他软件。",TextWrapping=TextWrapping.Wrap,Foreground=Brushes.LightGray,Margin=new Thickness(0,6,0,10)});
        var list=new ListBox{Height=115,ItemsSource=choices,SelectedIndex=choices.Length>0?0:-1};
        AutomationProperties.SetName(list,"可用副屏");panel.Children.Add(list);
        panel.Children.Add(Label(choices.Length>0?"已排除讲题主窗口所在显示器":"没有可用的独立副屏，可使用窗口预览。"));
        LectureDisplay? picked=null;bool preview=false;
        var row=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,10,0,0)};
        var start=IconButton("开始副屏","开始副屏演示",()=>{if(list.SelectedItem is LectureDisplay d){picked=d;dialog.DialogResult=true;}});
        start.IsEnabled=choices.Length>0;start.FontSize=14;row.Children.Add(start);
        var pre=IconButton("窗口预览","窗口预览",()=>{preview=true;dialog.DialogResult=true;});pre.FontSize=14;row.Children.Add(pre);
        var cancel=IconButton("取消","取消",()=>dialog.DialogResult=false);cancel.FontSize=14;row.Children.Add(cancel);
        panel.Children.Add(row);dialog.Content=panel;
        if(dialog.ShowDialog()==true&&(preview||picked is not null))BeginProjection(picked);
    }
    private bool BeginProjection(LectureDisplay? target)
    {
        if(paper is null||busy||ActiveExportContent is null)return false;
        try{ProtectActive();}catch{status.Text="本地批注保存失败，未开始副屏演示";return false;}
        CloseProjection();
        projectionBlank=false;lastDisplayCheck=0;lastDisplayBounds=target?.Bounds;
        var window=new LectureProjectionWindow(target);
        window.Closed+=(_,_)=>{
            if(ReferenceEquals(projection,window)){projection=null;projectionTick.Stop();projectionBlank=false;lastDisplayBounds=null;projectionStatus.Visibility=Visibility.Collapsed;UpdateBlackoutButton();status.Text=window.DisplayClosing?"显示器环境已变化，请重新选择副屏":"副屏演示已结束";}
        };
        try
        {
            if(!window.Open(this)){status.Text="所选副屏不可用，请重新选择";return false;}
            projection=window;RefreshProjection();if(projection is null)return false;
            projectionTick.Start();projectionStatus.Text=target is null?"副屏预览":"副屏演示";projectionStatus.ToolTip=target?.ToString()??"窗口预览；不投射整个桌面";projectionStatus.Visibility=Visibility.Visible;UpdateBlackoutButton();status.Text=target is null?"副屏窗口预览":"副屏演示已开启";return true;
        }
        catch{try{window.Close();}catch{}projection=null;status.Text="副屏演示启动失败";return false;}
    }
    internal bool ClassroomBlank=>classroomBlank;
    internal void ToggleClassroomBlank()
    {
        if(!classroomBlank&&projection is not null){ToggleProjectionBlank();return;}
        if(!classroomBlank&&(paper is null||busy||closing))return;
        if(!classroomBlank)
        {
            Active?.Finish();focusBeforeBlackout=Keyboard.FocusedElement;
            classroomBlank=true;stage.IsEnabled=false;toolbar.IsEnabled=false;
            blackoutLayer.Visibility=Visibility.Visible;blackoutRestore.Focus();
        }
        else
        {
            classroomBlank=false;blackoutLayer.Visibility=Visibility.Collapsed;
            stage.IsEnabled=!busy;toolbar.IsEnabled=!busy;
            if(focusBeforeBlackout is UIElement previous&&previous.IsVisible&&previous.IsEnabled)previous.Focus();
            else Focus();
            focusBeforeBlackout=null;
        }
        UpdateBlackoutButton();RefreshProjection();
    }
    private void UpdateBlackoutButton()
    {
        string name=projectionBlank?"恢复副屏":projection is null?"黑屏":"副屏黑屏";
        blackoutButton.ToolTip=name+"（F8）";AutomationProperties.SetName(blackoutButton,name);
        if(blackoutButton.Content is StackPanel stack&&stack.Children.Count>1&&stack.Children[1] is TextBlock caption)caption.Text=name;
        PaintStageButton(blackoutButton,projectionBlank);
    }
    internal void ToggleProjectionBlank()
    {
        if(projection is null){status.Text="尚未开启副屏演示";return;}
        projectionBlank=!projectionBlank;RefreshProjection();if(projection is null)return;UpdateBlackoutButton();projectionStatus.Text=projectionBlank?"副屏黑屏":projection.Preview?"副屏预览":"副屏演示";status.Text=projectionBlank?"副屏已黑屏（F8 恢复）":"副屏已恢复";
    }
    internal LectureProjectionWindow? Projection=>projection;
    internal void RefreshProjection()
    {
        var active=projection;if(active is null)return;
        try
        {
            if(active.DisplayClosing){CloseProjection();status.Text="显示器环境已变化，请重新选择副屏";return;}
            if(active.Target is { } target)
            {
                if(!LectureDisplays.Matches(active,target)||string.Equals(LectureDisplays.Current(this),target.Device,StringComparison.OrdinalIgnoreCase))
                {CloseProjection();status.Text="副屏位置已变化，演示已结束，请重新选择";return;}
                var now=System.Diagnostics.Stopwatch.GetTimestamp();
                if(lastDisplayCheck==0||System.Diagnostics.Stopwatch.GetElapsedTime(lastDisplayCheck,now).TotalMilliseconds>=1000)
                {
                    lastDisplayCheck=now;
                    var next=LectureDisplays.Other(this).FirstOrDefault(x=>x.Device==target.Device);
                    if(next is null){CloseProjection();status.Text="副屏已断开或与主窗口重叠，演示已结束";return;}
                    if(lastDisplayBounds!=next.Bounds)
                    {
                        CloseProjection();status.Text="副屏布局已变化，请重新选择";return;
                    }
                }
            }
            active.Surface.Present(BuildProjectionFrame());
        }
        catch{active.Surface.Present(null);}
    }
    internal void CloseProjection()
    {
        projectionTick.Stop();projectionStatus.Visibility=Visibility.Collapsed;
        var old=projection;projection=null;projectionBlank=false;lastDisplayBounds=null;UpdateBlackoutButton();
        if(old is null)return;
        old.Surface.Present(null);old.Close();status.Text="副屏演示已结束";
    }
    private void ToggleFull()
    {full=!full;WindowState=full?WindowState.Maximized:WindowState.Normal;}
    private async Task SignOut()
    {
        if(busy)return;CloseProjection();ProtectActive();await Flush();repository=null;renderer=null;center?.Dispose();center=null;
        CloseBoard();ShowLogin();UpdateStatus();
    }
    private void OnKeys(object sender,KeyEventArgs e)
    {
        bool plain=Keyboard.Modifiers==ModifierKeys.None;
        if(classroomBlank)
        {
            if(plain&&(e.Key==Key.F8||e.Key==Key.Escape)){if(!e.IsRepeat)ToggleClassroomBlank();e.Handled=true;return;}
            // The only interactive element while paused is the restore button.
            if(e.Key is not (Key.Enter or Key.Space or Key.Tab))e.Handled=true;
            return;
        }
        if(e.OriginalSource is TextBox or PasswordBox)return;
        if(plain&&e.Key==Key.F8){if(!e.IsRepeat)ToggleClassroomBlank();e.Handled=true;return;}
        if(e.Key==Key.Escape){if(aidLayer.Mode!=TeachingAidMode.None)SetTool(tool);else if(countdownPanel.Visibility==Visibility.Visible)SetTimerVisible(false);else if(boardOpen)_=Safe(ToggleBoard);else if(full)ToggleFull();else Close();e.Handled=true;return;}
        if((Keyboard.Modifiers&ModifierKeys.Control)!=0)
        {
            if(e.Key==Key.S&&(Keyboard.Modifiers&ModifierKeys.Shift)!=0)SwitchAid(TeachingAidMode.RegionCapture);
            else if(e.Key==Key.Z)EditState(p=>p.Undo());else if(e.Key==Key.Y)EditState(p=>p.Redo());
            else if(e.Key==Key.B)_=Safe(ToggleBoard);else if(e.Key==Key.P)SetTool(InkTool.Pen);
            else if(e.Key==Key.M)SetTool(InkTool.Browse);else if(e.Key==Key.R)SetTool(InkTool.Eraser);else if(e.Key==Key.D)Active?.CopySelection();
            else return;e.Handled=true;return;
        }
        if(e.Key==Key.Delete&&tool==InkTool.Select&&aidLayer.Mode==TeachingAidMode.None){Active?.DeleteSelection();e.Handled=true;return;}
        if(!plain)return;
        if(e.Key is Key.Left or Key.PageUp){_ = Safe(()=>Navigate(-1));e.Handled=true;}
        else if(e.Key is Key.Right or Key.PageDown || e.Key==Key.Space&&e.OriginalSource is not Button){_ = Safe(()=>Navigate(1));e.Handled=true;}
        else if(e.Key is Key.Home or Key.End && paper is not null)
        {
            int target=e.Key==Key.Home?0:questions.Length-1;
            _=Safe(()=>lessonActive?ShowLesson(target,0):ShowQuestion(target,"question"));e.Handled=true;
        }
    }
    private async void OnClosing(object? sender,CancelEventArgs e)
    {
        if(allowClose)return;
        if(busy||closing){e.Cancel=true;return;}
        try{ProtectActive();}catch{e.Cancel=true;status.Text="本机保存失败，请修复后再退出。";return;}
        if(repository is null)return;
        e.Cancel=true;closing=true;timer.Stop();SetBusy(true);
        try
        {
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(3));
            try{await repository.Flush(timeout.Token);}catch{/* Already protected on disk */}
            if(repository.Pages.Any(p=>p.Dirty&&!p.Durable)){status.Text="草稿未可靠落盘，无法退出";SetBusy(false);closing=false;return;}
            allowClose=true;Close();
        }
        catch{SetBusy(false);closing=false;}
    }
}

/// <summary>Lecture stage dock: independent left management, middle tools and right pages.</summary>
internal sealed class LectureStageDock:Panel
{
    private const double Gap=8;
    internal IEnumerable<Button> Buttons=>Children.OfType<Border>().SelectMany(b=>((WrapPanel)b.Child).Children.OfType<Button>());
    private readonly List<int[]> rows=new();
    protected override Size MeasureOverride(Size available)
    {
        double width=double.IsInfinity(available.Width)?4096:Math.Max(1,available.Width);
        foreach(UIElement child in Children)child.Measure(new Size(width,double.PositiveInfinity));
        rows.Clear();
        if(Children.Count==3)
        {
            double total=Children.Cast<UIElement>().Sum(c=>c.DesiredSize.Width)+2*Gap;
            if(total<=width)rows.Add([0,1,2]);
            else if(Children[0].DesiredSize.Width+Children[2].DesiredSize.Width+Gap<=width){rows.Add([1]);rows.Add([0,2]);}
            else {rows.Add([0]);rows.Add([1]);rows.Add([2]);}
        }
        else if(Children.Count>0)rows.Add(Enumerable.Range(0,Children.Count).ToArray());
        double height=rows.Sum(row=>row.Max(i=>Children[i].DesiredSize.Height))+Gap*Math.Max(0,rows.Count-1);
        return new Size(width,height);
    }
    protected override Size ArrangeOverride(Size size)
    {
        double y=0;
        foreach(var row in rows)
        {
            double height=row.Max(i=>Children[i].DesiredSize.Height);
            double left=0;
            for(int p=0;p<row.Length;p++)
            {
                int i=row[p];var child=Children[i];double width=child.DesiredSize.Width;
                double ideal=i==0?0:i==1?(size.Width-width)/2:size.Width-width;
                double remainder=row.Skip(p+1).Sum(j=>Children[j].DesiredSize.Width+Gap);
                double x=Math.Max(left,Math.Min(ideal,size.Width-width-remainder));
                child.Arrange(new Rect(x,y+(height-child.DesiredSize.Height)/2,width,child.DesiredSize.Height));left=x+width+Gap;
            }
            y+=height+Gap;
        }
        return size;
    }
}