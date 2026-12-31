using QBank.Lecture;
using System.Diagnostics;
namespace QBank.Lecture.Assistant;
internal sealed class AssistantState : IDisposable
{
    internal readonly NativeWindow Main;
    internal readonly State<int> BoardPage=new(1),OverviewPage=new(0);
    internal readonly State<string> Notice=new("请在 WPS 或 PowerPoint 中开始放映，助手自动附加。"),PageText=new("— / —"),Clock=new("05:00"),JumpText=new("1"),Minutes=new("5"),Tool=new("浏览");
    internal readonly State<uint> PenColor=new(0xffdc2626);
    internal readonly State<int> PenThickness=new(1),HighlighterThickness=new(1);
    internal readonly State<bool> ClockEnded=new(false);
    internal bool CanUndo=>Active?.CanUndo==true;
    internal bool CanRedo=>Active?.CanRedo==true;
    internal NativeCanvas? ActiveCanvas=>Active;
    internal bool HasSession=>session!=null;
    internal readonly State<bool> Connected=new(false),BoardVisible=new(false),HasOverlay=new(false);
    internal readonly State<Thumb[]> Thumbs=new([]);
    internal readonly string[] Hosts;
    internal record Thumb(int Page,byte[]? Image);
    readonly string profile,preferences;
    readonly string inkRoot;
    OfficeController? session;
    NativeCanvas? ink,board;
    // Books belong to the observed slideshow, not to a window or a file path.
    InkBook? slideBook,boardBook;
    nint target,rejectedTarget,sessionWindow;
    uint sessionPid;
    bool suppressed;
    uint targetPid;
    NativeWindow? toolbar,overview,hint;
    long hintUntil;
    int lastSlideKey;
    bool wasUndo,wasRedo;
    internal NativeTray? Tray {get;private set;}
    internal NativeWindow? ToolbarWindow=>toolbar;
    internal bool TrayAvailable=>Tray?.Available==true;
    System.Threading.Timer? poll;
    int tickQueued,disposed;
    bool detaching,railVisible,paused;
    long lastProbe;
    long timerStart;
    int timerSeconds=300;
    bool timerRunning;
    internal bool TimerRunning=>timerRunning;
    internal bool WatchingPaused=>paused;
    internal AssistantState(NativeWindow NativeWindow,LaunchTicket? ticket,string? storageOverride=null)
    {
        Main=NativeWindow;
        inkRoot=storageOverride??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"QBank.Lecture");
        profile=Path.Combine(inkRoot,"trusted-origin.txt");preferences=Path.Combine(inkRoot,"assistant-settings.txt");
        Hosts=OfficeController.Available();
        var saved=AssistantPreferences.Load(preferences,profile,Hosts);
        Minutes.Value=saved.Minutes.ToString(System.Globalization.CultureInfo.InvariantCulture);
        timerSeconds=saved.Minutes*60;UpdateClock();
        if(ticket!=null)Notice.Value="旧版网页链接不再传送课件；请下载 PPTX 后在 WPS 或 PowerPoint 中放映。";
    }
    internal void InstallTray()
    {
        Tray=new NativeTray(Main.Handle,TrayCommand,()=>(TimerRunning?"暂停计时":"开始计时")+" · "+Clock.Value);
        Main.MessageHook=(m,w,l)=>{
            bool handled=Tray.Handle(m,w,l);
            if(handled&&!Tray.Available&&!Main.IsClosed)Main.Show();
            return handled;
        };
        Main.CloseRequested=()=>{if(!TrayAvailable)return false;Main.Hide();return true;};
    }
    internal void ResumeWatching(){paused=false;suppressed=false;rejectedTarget=0;lastProbe=0;Notice.Value="请在 WPS 或 PowerPoint 中开始放映，助手自动附加。";if(session!=null)Tick();if(!TrayAvailable&&!Main.IsClosed&&!Connected.Value)Main.Activate();}
    internal void PauseWatching(){paused=true;SuspendCanvas();Notice.Value="已暂停自动批注，本次放映笔迹仍保留。";}
    internal void StartWatching()
    {
        if(poll!=null)return;
        poll=new System.Threading.Timer(_=>{if(Interlocked.Exchange(ref tickQueued,1)==0)Post(()=>{try{Tick();}finally{Interlocked.Exchange(ref tickQueued,0);}});},null,0,250);
    }
    internal void Exit()=>TrayCommand(NativeTray.Exit);
    void TrayCommand(uint id)
    {
        switch(id)
        {
            case NativeTray.Open:ResumeWatching();break;
            case NativeTray.Hide:PauseWatching();break;
            case NativeTray.ToggleClock:TimerToggle();break;
            case NativeTray.ResetClock:TimerReset();break;
            case NativeTray.Exit:
                if(Connected.Value&&!NativeUi.Confirm("退出 PPT 助手？将停止独立批注与控制，Office 文稿保持原样。"))return;
                Tray?.Dispose();Main.Close();break;
        }
    }
    internal void Post(Action a)=>Main.Post(a);
    internal void Activate(LaunchTicket? t){ResumeWatching();if(t!=null)NativeUi.Notice("请从网页下载 PPTX，使用 WPS 或 PowerPoint 打开放映。Fenbi 只负责批注。");}
    void Safe(Action action)
    {
        try{action();if(Connected.Value)Tick();}
        catch(Exception ex){ShowHint(ex is ArgumentException or InvalidOperationException or IOException?ex.Message:"操作失败，请检查演示软件或文件。");}
    }
    // Probe only a foreground presentation; do not launch Office or open files.
    internal bool ProbeForeground(nint foreground=0,bool force=false)
    {
        if(paused||suppressed||disposed!=0)return false;
        if(session!=null)
        {
            if(force)Tick();
            if(session!=null){if(force&&!Connected.Value&&!paused&&!suppressed)TryReconcile(foreground,true);return Connected.Value;}
        }
        long now=Stopwatch.GetTimestamp();
        if(!force&&lastProbe!=0&&Stopwatch.GetElapsedTime(lastProbe,now).TotalMilliseconds<900)return false;
        lastProbe=now;
        if(foreground==0)foreground=NativeUi.GetForegroundWindow();
        if(foreground==0)return false;
        var attached=OfficeController.AttachForeground(foreground,Hosts);
        if(attached==null)return false;
        Adopt(attached,foreground);
        Tick();return Connected.Value;
    }
    void Adopt(OfficeController attached,nint foreground)
    {
        session=attached;sessionWindow=foreground;sessionPid=NativeUi.ProcessOf(foreground);
        slideBook=new();boardBook=new();lastSlideKey=0;
        PenColor.Value=0xffdc2626;PenThickness.Value=HighlighterThickness.Value=1;
        BoardPage.Value=1;TimerReset();Tool.Value="Browse";
        Notice.Value="已连接正在放映的课件。";
    }
    // A fresh, independently verified show can disambiguate a COM disconnect.
    // Preserve the old books only for an exact COM identity match; if the original
    // HWND vanished and the foreground is a new verified show, begin empty.
    void TryReconcile(nint foreground=0,bool force=false)
    {
        var previous=session;
        if(previous==null||paused||suppressed)return;
        long now=Stopwatch.GetTimestamp();
        if(!force&&lastProbe!=0&&Stopwatch.GetElapsedTime(lastProbe,now).TotalMilliseconds<900)return;
        if(foreground==0)foreground=NativeUi.GetForegroundWindow();
        if(!PptWindows.IsLikelyShowWindow(foreground))return;
        lastProbe=now;
        var current=OfficeController.AttachForeground(foreground,Hosts);
        if(current==null)return;
        var same=previous.SameShow(current);
        bool originalGone=!PptWindows.IsWindow(sessionWindow)||NativeUi.ProcessOf(sessionWindow)!=sessionPid;
        if(same==true)
        {
            SuspendCanvas();previous.Dispose();session=current;sessionWindow=foreground;sessionPid=NativeUi.ProcessOf(foreground);rejectedTarget=0;
            Tick();return;
        }
        if(originalGone||same==false&&foreground==sessionWindow)
        {
            ReleaseSession();Adopt(current,foreground);Tick();return;
        }
        current.Dispose();
    }
    internal void Tick()
    {
        if(detaching||disposed!=0)return;
        if(hint!=null&&Environment.TickCount64>=hintUntil)CloseHint();
        if(session==null){ProbeForeground();return;}
        UpdateClock();
        var presence=session.InspectPresence(sessionWindow,sessionPid,!Connected.Value&&!paused&&!suppressed,out var verifiedWindow);
        if(presence==ShowPresence.Ended){ReleaseSession();return;}
        if(presence==ShowPresence.Uncertain)
        {
            SuspendUncertain();
            TryReconcile();
            return;
        }
        if(verifiedWindow!=0&&verifiedWindow!=sessionWindow){SuspendCanvas();sessionWindow=verifiedWindow;rejectedTarget=0;}
        if(paused||suppressed)return;
        try
        {
            var n=sessionWindow;
            if(target!=0&&(NativeUi.ProcessOf(target)!=targetPid||!PptWindows.IsWindow(target)||n!=target)){SuspendCanvas();}
            if(target==0&&n!=0&&n!=rejectedTarget&&PptWindows.IsPresentationProcess(n,session.Host))
            {
                target=n;targetPid=NativeUi.ProcessOf(n);
                try
                {
                    ink=new NativeCanvas(target,slideBook!,capacityNotice:ShowHint,changed:SyncCanvas);
                    ink.SetPenStyle(PenColor.Value,WidthFor(InkMode.Pen));
                    HasOverlay.Value=true;CreateRails();Connected.Value=true;Notice.Value="独立 Win32 墨迹层已连接。";
                }
                catch{rejectedTarget=n;SuspendCanvas();Notice.Value="独立墨迹层不可用，Office 原生控制不受影响。";}
            }
            PageText.Value=$"{session.Current} / {session.Count}";
            if(target!=0)
            {
                bool valid=PptWindows.ClientBounds(target,out var rect)&&NativeUi.Relevant(target);
                bool blank=session.State is 3 or 4;
                int slideKey=session.SlideKey;
                if(lastSlideKey!=0&&lastSlideKey!=slideKey)toolbar?.DismissPenPanel(false);
                lastSlideKey=slideKey;
                var fit=valid?CanvasRect.Fit(rect,session.Aspect):default;
                ink?.Refresh(slideKey,fit,!valid||blank||BoardVisible.Value);
                board?.Refresh(BoardPage.Value,fit,!valid||blank||!BoardVisible.Value);
                SyncCanvas();
                if(valid)
                {
                    NativeUi.PlaceBottom(toolbar?.Handle??0,rect,Active?.Handle??0);
                    if(!railVisible){toolbar?.Show();railVisible=true;}
                    NativeUi.PlaceBottom(toolbar?.Handle??0,rect,Active?.Handle??0);
                }
                else if(railVisible){toolbar?.Hide();CloseHint();railVisible=false;}
            }
            else if(!TrayAvailable&&!Main.IsVisible&&!Main.IsClosed)Main.Show();
        }
        catch
        {
            // No destructive action on a single failed COM/window query.
            if(target!=0)SuspendCanvas();
            Notice.Value="暂时无法连接放映，已保留本场笔迹。";
        }
    }
    void SuspendUncertain(){if(target!=0)SuspendCanvas();Notice.Value="暂时无法确认放映身份，保留本场笔迹，等待重新连接。";}
    internal void TestTemporaryDisconnect()=>SuspendUncertain();
    void CreateRails()
    {
        toolbar=new NativeWindow("Fenbi 批注工具栏",520,58,true,target,strip:true);
        toolbar.Build=()=>AssistantView.Toolbar(this,toolbar);
        toolbar.Closed+=()=>{if(!detaching)Detach();};
        Main.Hide();
    }
    void CloseHint(){hint?.Close();hint=null;}
    void ShowHint(string text)
    {
        Notice.Value=text;
        if(toolbar==null||!railVisible||!NativeUi.Relevant(target))return;
        CloseHint();
        hint=new NativeWindow("Fenbi 提示",268,52,true,target);
        var current=hint;
        current.Build=()=>current.Add(new("hint","muted",text,10,9,current.Width-20,36));
        NativeUi.PlaceHint(current.Handle,toolbar.Handle);
        current.Show();NativeUi.PlaceHint(current.Handle,toolbar.Handle);
        hintUntil=Environment.TickCount64+3200;
    }
    void SyncCanvas()
    {
        Tool.Value=(Active?.Mode??InkMode.Browse).ToString();
        bool undo=CanUndo,redo=CanRedo;
        if(undo!=wasUndo||redo!=wasRedo){wasUndo=undo;wasRedo=redo;NativeWindow.RefreshAll();}
    }
    void SuspendCanvas()
    {
        bool old=detaching;detaching=true;
        try
        {
            CloseHint();toolbar?.DismissPenPanel(false);toolbar?.Close();overview?.Close();toolbar=overview=null;railVisible=false;
            board?.Dispose();board=null;ink?.Dispose();ink=null;
            target=0;Connected.Value=false;BoardVisible.Value=false;HasOverlay.Value=false;Tool.Value="Browse";wasUndo=wasRedo=false;
        }
        finally{detaching=old;}
        if(!TrayAvailable&&!Main.IsVisible&&!Main.IsClosed&&disposed==0)Main.Show();
    }
    // Closing the toolbar is not ending the slideshow. Retain the books and
    // original COM identity; monitor the show while paused/suppressed.
    internal void Detach(bool suppress=true)
    {
        if(detaching)return;
        if(suppress){suppressed=true;SuspendCanvas();Notice.Value="已关闭批注浮栏，本次放映内容仍保留。";}
        else ReleaseSession();
    }
    void ReleaseSession()
    {
        if(detaching)return;
        detaching=true;
        try
        {
            SuspendCanvas();slideBook?.Clear();boardBook?.Clear();slideBook=boardBook=null;
            session?.Dispose();session=null;sessionWindow=0;sessionPid=0;rejectedTarget=0;suppressed=false;lastSlideKey=0;
            BoardPage.Value=1;PageText.Value="— / —";TimerReset();
            Notice.Value=paused?"已暂停自动批注。":"请在 WPS 或 PowerPoint 中开始放映，助手自动附加。";
        }
        finally{detaching=false;}
    }
    internal void End()=>Safe(()=>
    {
        var candidate=session;if(candidate==null)return;
        EndSelected(candidate,NativeUi.Confirm("结束当前选中的放映？"));
    });
    void EndSelected(OfficeController? candidate,bool confirmed)
    {
        if(confirmed&&candidate!=null&&session==candidate&&candidate.Presence(sessionWindow,sessionPid,true)==ShowPresence.Active&&candidate.End())Tick();
    }
    internal void TestEnd(bool confirmed)=>EndSelected(session,confirmed);
    internal void Navigate(int delta)=>Safe(()=>{if(session!=null){int current=session.Current,next=Math.Clamp(current+delta,1,session.Count);if(next!=current)session.Go(next);}});
    internal void Jump(int page)=>Safe(()=>{session?.Go(page);overview?.Close();});
    internal void Blank(bool white=false)=>Safe(()=>session?.Blank(white));
    NativeCanvas? Active=>BoardVisible.Value?board:ink;
    internal float WidthFor(InkMode mode)=>mode==InkMode.Highlighter
        ? new float[]{.015f,.025f,.04f}[HighlighterThickness.Value]
        : new float[]{.003f,.006f,.012f}[PenThickness.Value];
    internal void SelectPen(InkMode mode){if(mode is InkMode.Pen or InkMode.Highlighter)Mode(mode);}
    internal void SetPenColor(uint color)
    {
        if(color is not (0xffdc2626 or 0xff2563eb or 0xff7664a0))return;
        PenColor.Value=color;if(Active?.Mode==InkMode.Pen)Active.SetPenStyle(color,WidthFor(InkMode.Pen));
    }
    internal void SetPenThickness(InkMode mode,int value)
    {
        if(value is <0 or >2||mode is not (InkMode.Pen or InkMode.Highlighter))return;
        if(mode==InkMode.Pen)PenThickness.Value=value;else HighlighterThickness.Value=value;
        if(Active?.Mode==mode)Active.SetPenStyle(mode==InkMode.Pen?PenColor.Value:0xffffd54f,WidthFor(mode));
    }
    internal void Mode(InkMode mode,uint? color=null)=>Safe(()=>
    {
        if(session==null||Active is not NativeCanvas canvas)return;
        if(mode==InkMode.Pen&&color.HasValue)SetPenColor(color.Value);
        try{session.Pointer(1);}catch{ /* Independent Win32 ink does not depend on Office pointer COM. */ }
        canvas.Switch(mode,mode==InkMode.Pen?PenColor.Value:mode==InkMode.Highlighter?0xffffd54f:0xffdc2626,WidthFor(mode));
        SyncCanvas();
    });
    internal void Clear()=>Safe(()=>
    {
        var canvas=Active;if(canvas==null||!HasOverlay.Value||canvas.CurrentPage<=0)return;
        int key=canvas.CurrentPage;string page=BoardVisible.Value?$"白板 {BoardPage.Value}":$"幻灯片 {session?.Current}";
        ClearSelected(canvas,key,NativeUi.Confirm($"清除 {page} 的独立批注？"));
    });
    void ClearSelected(NativeCanvas? canvas,int key,bool confirmed)
    {if(confirmed&&canvas!=null&&Active==canvas&&canvas.CurrentPage==key&&HasOverlay.Value)canvas.Clear();}
    internal void TestClear(bool confirmed)=>ClearSelected(Active,Active?.CurrentPage??0,confirmed);
    internal void Undo()=>Safe(()=>{if(CanUndo)Active?.Undo();});
    internal void Redo()=>Safe(()=>{if(CanRedo)Active?.Redo();});
    internal void ToggleBoard()=>Safe(()=>
    {
        if(session==null||target==0||ink==null)return;
        toolbar?.DismissPenPanel(false);
        if(BoardVisible.Value){BoardVisible.Value=false;board?.Hide();ink.Switch(InkMode.Browse);SyncCanvas();return;}
        board??=new NativeCanvas(target,boardBook!,true,ShowHint,SyncCanvas);
        BoardVisible.Value=true;board.Switch(InkMode.Pen,PenColor.Value,WidthFor(InkMode.Pen));SyncCanvas();
    });
    internal void BoardTurn(int d){toolbar?.DismissPenPanel(false);BoardPage.Value=Math.Clamp(BoardPage.Value+d,1,12);Tick();}
    internal void Zoom()=>Safe(()=>
    {
        if(session==null||ink==null||BoardVisible.Value)return;
        string temp=Path.Combine(Path.GetTempPath(),"fenbi-zoom-"+Guid.NewGuid().ToString("N")+".png");
        try{session.ExportSlide(session.Current,temp,2000);ink.Zoom(temp);SyncCanvas();}catch{try{File.Delete(temp);}catch{}throw;}
    });
    internal void Screenshot()=>SaveScreenshot(null,false);
    internal void TestScreenshot(string? path)=>SaveScreenshot(path,true);
    void SaveScreenshot(string? testPath,bool useTestPath)=>Safe(()=>
    {
        var original=session;var canvas=Active;if(original==null||canvas==null||!HasOverlay.Value)return;
        bool isBoard=BoardVisible.Value;int page=isBoard?BoardPage.Value:original.Current,key=canvas.CurrentPage;
        var file=useTestPath?testPath:NativeUi.Choose(true,"png",isBoard?$"白板-{page}.png":$"幻灯片-{page}.png");
        if(file==null)return;
        file=ValidatePngTarget(file,original.PathName);
        if(session!=original||Active!=canvas||canvas.CurrentPage!=key||BoardVisible.Value!=isBoard)
            throw new InvalidOperationException("截图期间已切换页面，请重新截图。");
        string temp=Path.Combine(Path.GetTempPath(),"fenbi-slide-"+Guid.NewGuid().ToString("N")+".png");
        string final=Path.Combine(Path.GetDirectoryName(file)!,".fenbi-"+Guid.NewGuid().ToString("N")+".png");
        try
        {
            if(isBoard)canvas.SavePng(final,null);
            else{original.ExportSlide(page,temp);canvas.SavePng(final,temp);}
            if(session!=original||Active!=canvas||canvas.CurrentPage!=key)throw new InvalidOperationException("截图期间放映已变化。");
            File.Move(final,file,true);Notice.Value="已导出当前页及独立笔迹";
        }
        finally{try{File.Delete(temp);File.Delete(final);}catch{}}
    });
    internal void Overview()=>Safe(()=>
    {
        if(session==null)return;
        if(overview!=null){overview.Activate();return;}
        OverviewPage.Value=(session.Current-1)/12;ReadThumbnails();
        overview=new NativeWindow("幻灯片总览",720,620);
        overview.Build=()=>AssistantView.Overview(this,overview);
        overview.Closed+=()=>{overview=null;Thumbs.Value=[];};overview.Show();
    });
    internal void ThumbTurn(int d)=>Safe(()=>{if(session==null)return;OverviewPage.Value=Math.Clamp(OverviewPage.Value+d,0,(session.Count-1)/12);ReadThumbnails();});
    void ReadThumbnails()
    {
        if(session==null)return;
        var list=new List<Thumb>();int from=OverviewPage.Value*12+1;
        for(int i=from;i<=Math.Min(from+11,session.Count);i++)
        {
            string path=Path.Combine(Path.GetTempPath(),"fenbi-thumb-"+Guid.NewGuid().ToString("N")+".png");byte[]? image=null;
            try{session.ExportSlide(i,path,240);if(new FileInfo(path).Length<1_000_000)image=File.ReadAllBytes(path);}catch{}finally{try{File.Delete(path);}catch{}}
            list.Add(new(i,image));
        }
        Thumbs.Value=list.ToArray();
    }
    internal static string ValidatePngTarget(string file,string deck)
    {
        var path=Path.GetFullPath(file);
        if(string.Equals(path,Path.GetFullPath(deck),StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("不能覆盖原课件。");
        if(!string.Equals(Path.GetExtension(path),".png",StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("截图仅允许保存为 PNG 图片。");
        return path;
    }
    void UpdateClock()
    {
        int remaining=timerRunning?Math.Max(0,timerSeconds-(int)Stopwatch.GetElapsedTime(timerStart).TotalSeconds):timerSeconds;
        if(timerRunning&&remaining==0){timerSeconds=0;timerRunning=false;ClockEnded.Value=true;ShowHint("倒计时已结束 · 00:00");}
        Clock.Value=$"{remaining/60:00}:{remaining%60:00}";
    }
    internal void TimerToggle()
    {
        UpdateClock();
        if(timerRunning){timerSeconds=Math.Max(0,timerSeconds-(int)Stopwatch.GetElapsedTime(timerStart).TotalSeconds);timerRunning=false;}
        else{if(timerSeconds==0)TimerReset();timerStart=Stopwatch.GetTimestamp();timerRunning=true;ClockEnded.Value=false;}
        UpdateClock();NativeWindow.RefreshAll();
    }
    internal void TimerPreset(int minutes){if(minutes is <1 or >120)return;Minutes.Value=minutes.ToString(System.Globalization.CultureInfo.InvariantCulture);TimerReset();}
    internal void TimerReset(){if(int.TryParse(Minutes.Value,out int m)&&m is >=1 and <=120){timerSeconds=m*60;timerRunning=false;ClockEnded.Value=false;UpdateClock();NativeWindow.RefreshAll();}else Notice.Value="请输入 1–120 分钟。";}
    internal void TestExpireTimer(){timerSeconds=1;timerStart=Stopwatch.GetTimestamp()-2*Stopwatch.Frequency;timerRunning=true;UpdateClock();}
    public void Dispose(){if(Interlocked.Exchange(ref disposed,1)!=0)return;poll?.Dispose();poll=null;Tray?.Dispose();Detach(false);}
}
