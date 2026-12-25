using QBank.Lecture;
using System.Diagnostics;
namespace QBank.Lecture.Assistant;
internal sealed class AssistantState : IDisposable
{
    internal readonly NativeWindow Main;
    internal readonly State<int> BoardPage=new(1),OverviewPage=new(0);
    internal readonly State<string> Host=new(""),Origin=new("http://127.0.0.1:8787"),Notice=new("请在 WPS 或 PowerPoint 中开始放映，助手自动附加。"),PageText=new("— / —"),Clock=new("05:00"),JumpText=new("1"),Minutes=new("5"),Tool=new("浏览");
    internal readonly State<uint> PenColor=new(0xffdc2626);
    internal readonly State<bool> Connected=new(false),BoardVisible=new(false),HasOverlay=new(false);
    internal readonly State<Thumb[]> Thumbs=new([]);
    internal readonly string[] Hosts;
    internal record Thumb(int Page,byte[]? Image);
    readonly string profile,preferences;
    readonly string inkRoot;
    OfficeController? session;
    NativeCanvas? ink,board;
    nint target,rejectedTarget,suppressedTarget;
    uint targetPid;
    NativeWindow? left,right,overview,settings;
    internal NativeTray? Tray {get;private set;}
    internal NativeWindow? SettingsWindow=>settings;
    internal bool TrayAvailable=>Tray?.Available==true;
    internal readonly State<string> SettingHost=new(""),SettingOrigin=new(""),SettingMinutes=new(""),SettingMessage=new("");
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
        Host.Value=saved.Host;Origin.Value=saved.Origin;Minutes.Value=saved.Minutes.ToString(System.Globalization.CultureInfo.InvariantCulture);
        timerSeconds=saved.Minutes*60;UpdateClock();
        if(ticket!=null)Notice.Value="旧版网页链接不再传送课件；请下载 PPTX 后在 WPS 或 PowerPoint 中放映。";
    }
    internal void InstallTray()
    {
        Tray=new NativeTray(Main.Handle,TrayCommand);
        Main.MessageHook=(m,w,l)=>{
            bool handled=Tray.Handle(m,w,l);
            if(handled&&!Tray.Available&&!Main.IsClosed)Main.Show();
            return handled;
        };
        Main.CloseRequested=()=>{if(!TrayAvailable)return false;Main.Hide();return true;};
    }
    internal void ResumeWatching(){paused=false;suppressedTarget=0;lastProbe=0;if(session!=null&&target==0)Detach(false);Notice.Value="请在 WPS 或 PowerPoint 中开始放映，助手自动附加。";if(!TrayAvailable&&!Main.IsClosed)Main.Activate();}
    internal void PauseWatching(){paused=true;Detach(false);Notice.Value="已暂停自动批注。";}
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
            case NativeTray.Settings:OpenSettings();break;
            case NativeTray.Hide:PauseWatching();break;
            case NativeTray.Exit:
                if(Connected.Value&&!NativeUi.Confirm("退出 PPT 助手？将停止独立批注与控制，Office 文稿保持原样。"))return;
                Tray?.Dispose();Main.Close();break;
        }
    }
    internal void OpenSettings()
    {
        if(settings!=null&&!settings.IsClosed){settings.Activate();return;}
        SettingHost.Value=Host.Value;SettingOrigin.Value=Origin.Value;SettingMinutes.Value=Minutes.Value;SettingMessage.Value="";
        var window=new NativeWindow("Fenbi · 设置",560,360);
        settings=window;window.Build=()=>AssistantView.SettingsPanel(this,window);
        window.Closed+=()=>{settings=null;};
        window.Activate();
    }
    internal void SaveSettings()
    {
        try
        {
            var value=AssistantPreferences.Validate(SettingHost.Value,SettingOrigin.Value,SettingMinutes.Value,Hosts);
            value.Save(preferences);
            Host.Value=value.Host;Origin.Value=value.Origin;Minutes.Value=value.Minutes.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if(!Connected.Value&&!timerRunning)TimerReset();
            Notice.Value="设置已保存。";settings?.Close();
        }
        catch(Exception ex){SettingMessage.Value=ex is ArgumentException or InvalidOperationException?ex.Message:"设置保存失败，请检查本机目录。";}
    }
    internal void Post(Action a)=>Main.Post(a);
    internal void Activate(LaunchTicket? t){ResumeWatching();if(t!=null)NativeUi.Notice("请从网页下载 PPTX，使用 WPS 或 PowerPoint 打开放映。Fenbi 只负责批注。");}
    void Safe(Action action)
    {
        try{action();if(Connected.Value)Tick();}
        catch(Exception ex){Notice.Value=ex is ArgumentException or InvalidOperationException or IOException?ex.Message:"操作失败，请检查演示软件或文件。";NativeUi.Notice(Notice.Value);}
    }
    // Probe only a foreground presentation; do not launch Office or open files.
    internal bool ProbeForeground(nint foreground=0,bool force=false)
    {
        if(paused||session!=null||disposed!=0)return false;
        long now=Stopwatch.GetTimestamp();
        if(!force&&lastProbe!=0&&Stopwatch.GetElapsedTime(lastProbe,now).TotalMilliseconds<900)return false;
        lastProbe=now;
        if(suppressedTarget!=0&&!PptWindows.IsLikelyShowWindow(suppressedTarget))suppressedTarget=0;
        if(foreground==0)foreground=NativeUi.GetForegroundWindow();
        if(foreground==0||foreground==suppressedTarget)return false;
        var hosts=Hosts.OrderByDescending(h=>h==Host.Value).ToArray();
        session=OfficeController.AttachForeground(foreground,hosts);
        if(session==null)return false;
        Connected.Value=true;Tool.Value="Browse";Notice.Value="已连接正在放映的课件。";
        Tick();return Connected.Value;
    }
    internal void Tick()
    {
        if(detaching||disposed!=0)return;
        if(session==null){ProbeForeground();return;}
        try
        {
            if(!session.Alive){Detach(false);return;}
            var n=session.Handle;
            if(target!=0&&(NativeUi.ProcessOf(target)!=targetPid||!PptWindows.IsWindow(target)||n!=target)){DetachCanvas();target=0;}
            if(target==0&&n!=0&&n!=rejectedTarget&&PptWindows.IsPresentationProcess(n,session.Host))
            {
                target=n;targetPid=NativeUi.ProcessOf(n);
                try{ink=new NativeCanvas(target,new InkBook(Path.Combine(inkRoot,"ppt-native-ink"),session.DeckKey));HasOverlay.Value=true;CreateRails();Notice.Value="独立 Win32 墨迹层已连接。";}
                catch{rejectedTarget=n;DetachCanvas();target=0;Notice.Value="独立墨迹层不可用，使用 Office 原生画笔。";}
            }
            PageText.Value=$"{session.Current} / {session.Count}";
            UpdateClock();
            if(target!=0)
            {
                bool valid=PptWindows.ClientBounds(target,out var rect)&&NativeUi.Relevant(target);
                bool blank=session.State is 3 or 4;
                var fit=valid?CanvasRect.Fit(rect,session.Aspect):default;
                ink?.Refresh(session.SlideKey,fit,!valid||blank||BoardVisible.Value);
                board?.Refresh(BoardPage.Value,fit,!valid||blank||!BoardVisible.Value);
                if(ink?.Failed==true||board?.Failed==true)Notice.Value="本机墨迹保存失败；保留内存数据，请勿关闭直到检查保存路径。";
                if(valid)
                {
                    if(!railVisible){left?.Show();right?.Show();railVisible=true;}
                    PlaceRails(rect);
                }
                else if(railVisible){left?.Hide();right?.Hide();railVisible=false;}
            }
            else if(!TrayAvailable&&!Main.IsVisible&&!Main.IsClosed)Main.Show();
        }
        catch{if(session?.Alive!=true)Detach(false);else{rejectedTarget=target;DetachCanvas();target=0;Notice.Value="透明层定位失败；保持 Office 原生控制。";}}
    }
    void CreateRails()
    {
        left=new NativeWindow("Fenbi 批注",112,400,true,target);
        right=new NativeWindow("Fenbi 翻页",112,412,true,target);
        left.Build=()=>AssistantView.Rail(this,left,true);
        right.Build=()=>AssistantView.Rail(this,right,false);
        left.Closed+=()=>{if(!detaching)Detach();};right.Closed+=()=>{if(!detaching)Detach();};
        left.Show();right.Show();railVisible=true;Main.Hide();
    }
    void PlaceRails(PptWindows.Box r)
    {
        NativeUi.Place(left?.Handle??0,r,false);
        NativeUi.Place(right?.Handle??0,r,true);
    }
    void DetachCanvas()
    {
        bool old=detaching;detaching=true;
        try{left?.Close();right?.Close();overview?.Close();left=right=overview=null;railVisible=false;board?.Dispose();board=null;ink?.Dispose();ink=null;BoardVisible.Value=false;HasOverlay.Value=false;}
        finally{detaching=old;}
        if(!TrayAvailable&&!Main.IsVisible&&!Main.IsClosed&&disposed==0)Main.Show();
    }
    internal void Detach(bool suppress=true)
    {
        if(detaching)return;detaching=true;
        if(suppress&&target!=0)suppressedTarget=target;
        try{DetachCanvas();session?.Dispose();session=null;target=0;rejectedTarget=0;Connected.Value=false;PageText.Value="— / —";Notice.Value="已断开批注，Office 文稿保持原样。";}
        finally{detaching=false;}
    }
    internal void End()=>Safe(()=>{if(session!=null&&NativeUi.Confirm("结束当前选中的放映？")){session.End();Detach(false);}});
    internal void Navigate(int delta)=>Safe(()=>{if(session!=null)session.Go(Math.Clamp(session.Current+delta,1,session.Count));});
    internal void Jump(int page)=>Safe(()=>{session?.Go(page);overview?.Close();});
    internal void Blank(bool white=false)=>Safe(()=>session?.Blank(white));
    NativeCanvas? Active=>BoardVisible.Value?board:ink;
    internal void Mode(InkMode mode,uint color=0xffdc2626)=>Safe(()=>
    {
        if(session==null)return;
        if(Active is NativeCanvas canvas){session.Pointer(1);canvas.Switch(mode,color);PenColor.Value=color;Tool.Value=mode.ToString();}
        else if(mode is InkMode.Pen or InkMode.Browse or InkMode.Eraser)
        {bool ok=session.Pointer(mode==InkMode.Pen?2:mode==InkMode.Eraser?5:1,mode==InkMode.Pen?(int)(((color>>16)&255)|((color>>8)&255)<<8|(color&255)<<16):null);if(ok){PenColor.Value=color;Tool.Value=mode.ToString();}Notice.Value=ok?"Office 原生画笔":"此 Office 接口不提供笔色";}
        else Notice.Value="未定位到可靠放映窗口，独立工具暂不可用。";
    });
    internal void Clear()=>Safe(()=>{if(!NativeUi.Confirm("清除当前页独立墨迹？"))return;if(Active is NativeCanvas canvas)canvas.Clear();else session?.Erase();});
    internal void Undo()=>Safe(()=>Active?.Undo());
    internal void Redo()=>Safe(()=>Active?.Redo());
    internal void ToggleBoard()=>Safe(()=>
    {
        if(session==null||target==0)return;
        if(BoardVisible.Value){BoardVisible.Value=false;board?.Hide();ink?.Switch(InkMode.Browse);Tool.Value="Browse";return;}
        board??=new NativeCanvas(target,new InkBook(Path.Combine(inkRoot,"ppt-native-board"),session.DeckKey),true);
        BoardVisible.Value=true;board.Switch(InkMode.Pen);PenColor.Value=0xffdc2626;Tool.Value="Pen";
    });
    internal void BoardTurn(int d){BoardPage.Value=Math.Clamp(BoardPage.Value+d,1,12);Tick();}
    internal void Zoom()=>Safe(()=>
    {
        if(session==null||ink==null||BoardVisible.Value)return;
        string temp=Path.Combine(Path.GetTempPath(),"fenbi-zoom-"+Guid.NewGuid().ToString("N")+".png");
        try{session.ExportSlide(session.Current,temp,2000);ink.Zoom(temp);Tool.Value="框选放大";}catch{try{File.Delete(temp);}catch{}throw;}
    });
    internal void Screenshot()=>Safe(()=>
    {
        if(session==null)return;
        var file=NativeUi.Choose(true,"png",BoardVisible.Value?$"白板-{BoardPage.Value}.png":$"幻灯片-{session.Current}.png");
        if(file==null)return;
        string temp=Path.Combine(Path.GetTempPath(),"fenbi-slide-"+Guid.NewGuid().ToString("N")+".png");
        string final=Path.Combine(Path.GetDirectoryName(file)!,".fenbi-"+Guid.NewGuid().ToString("N")+".png");
        try
        {
            if(BoardVisible.Value&&board!=null)board.SavePng(final,null);
            else{session.ExportSlide(session.Current,temp);if(ink!=null)ink.SavePng(final,temp);else File.Copy(temp,final);}
            File.Move(final,file,true);Notice.Value=ink==null?"已导出原稿图片（不含 Office 临时墨迹）":"已导出当前页及独立笔迹";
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
    void UpdateClock(){int remaining=timerRunning?Math.Max(0,timerSeconds-(int)Stopwatch.GetElapsedTime(timerStart).TotalSeconds):timerSeconds;if(remaining==0)timerRunning=false;Clock.Value=$"{remaining/60:00}:{remaining%60:00}";}
    internal void TimerToggle(){if(timerRunning){timerSeconds=Math.Max(0,timerSeconds-(int)Stopwatch.GetElapsedTime(timerStart).TotalSeconds);timerRunning=false;}else{if(timerSeconds==0)TimerReset();timerStart=Stopwatch.GetTimestamp();timerRunning=true;}UpdateClock();NativeWindow.RefreshAll();}
    internal void TimerReset(){if(int.TryParse(Minutes.Value,out int m)&&m is >=1 and <=120){timerSeconds=m*60;timerRunning=false;UpdateClock();NativeWindow.RefreshAll();}else Notice.Value="请输入 1–120 分钟。";}
    public void Dispose(){if(Interlocked.Exchange(ref disposed,1)!=0)return;poll?.Dispose();poll=null;Tray?.Dispose();settings?.Close();Detach(false);}
}