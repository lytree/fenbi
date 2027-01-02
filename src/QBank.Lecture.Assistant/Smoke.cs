using System.Runtime.InteropServices;
using QBank.Lecture;
namespace QBank.Lecture.Assistant;

internal static class Smoke
{
    [StructLayout(LayoutKind.Sequential)]struct Pt{public int X,Y;}
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint SendMessageW(nint h,uint m,nint w,nint l);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint GetWindowLongPtrW(nint h,int i);
    [DllImport("user32.dll")]static extern bool ShowWindow(nint h,int c);
    [DllImport("user32.dll")]static extern nint WindowFromPoint(Pt p);
    [DllImport("dwmapi.dll")]static extern int DwmFlush();
    [DllImport("user32.dll")]static extern bool AttachThreadInput(uint a,uint b,bool attach);
    [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(nint h);
    static bool ActivateSyntheticToolbar(NativeWindow window,nint show)
    {
        var fg=NativeUi.GetForegroundWindow();
        if(fg!=show&&NativeUi.ProcessOf(fg)!=(uint)Environment.ProcessId)return false;
        uint remote=NativeUi.GetWindowThreadProcessId(fg,out _),local=GetCurrentThreadId();
        bool joined=remote!=0&&remote!=local&&AttachThreadInput(local,remote,true);
        try{window.Activate();SetForegroundWindow(window.Handle);return NativeUi.GetForegroundWindow()==window.Handle;}
        finally{if(joined)AttachThreadInput(local,remote,false);}
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern nint FindWindowExW(nint parent,nint childAfter,string className,string? title);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool PostMessageW(nint h,uint message,nint w,nint l);
    static bool CaptureTrayMenu(AssistantState state,string output,nint show,int x,int y)
    {
        if(!state.TrayAvailable)return false;
        uint thread=GetCurrentThreadId();nint owner=state.Main.Handle;
        // TrackPopupMenu pumps the actual native menu loop. Observe only the
        // menu window of this exact test process/thread; cancel, never choose a command.
        var capture=Task.Run(()=>{
            try{
                for(int i=0;i<50;i++){
                    nint popup=0;
                    while((popup=FindWindowExW(0,popup,"#32768",null))!=0){
                        if(NativeUi.GetWindowThreadProcessId(popup,out var pid)!=thread||pid!=(uint)Environment.ProcessId)continue;
                        DwmFlush();Thread.Sleep(120);
                        bool ok=NativeWindow.CapturePopupForTest(popup,output);
                        if(ok)NativeWindow.CaptureShowForTest(show,Path.Combine(Path.GetDirectoryName(output)!,"tray-show.png"));
                        PostMessageW(popup,0x001f,0,0);
                        if(ok)return true;
                    }
                    Thread.Sleep(100);
                }
                return false;
            }finally{PostMessageW(owner,0x001f,0,0);}
        });
        SendMessageW(owner,NativeTray.Callback,XY(x,y),0x205);
        return capture.Wait(TimeSpan.FromSeconds(7))&&capture.Result;
    }
    [DllImport("user32.dll")]static extern nint GetAncestor(nint h,uint f);
    [DllImport("user32.dll")]static extern bool SetWindowPos(nint h,nint z,int x,int y,int w,int height,uint f);
    static nint XY(int x,int y)=>(nint)((x&0xffff)|((y&0xffff)<<16));
    static void Require(bool ok,string what,List<string> lines){if(!ok)throw new InvalidOperationException("FAIL "+what);lines.Add("PASS "+what);}
    static double Contrast(uint a,uint b)
    {
        static double Linear(uint u){double c=u/255d;return c<=.04045?c/12.92:Math.Pow((c+.055)/1.055,2.4);}
        static double Luma(uint u)=>.2126*Linear((u>>16)&255)+.7152*Linear((u>>8)&255)+.0722*Linear(u&255);
        double x=Luma(a),y=Luma(b);return (Math.Max(x,y)+.05)/(Math.Min(x,y)+.05);
    }
    internal static int Model(string output)
    {
        Directory.CreateDirectory(output);var log=new List<string>();
        try
        {
            var legacy=Path.Combine(output,"legacy.native-ink-v2.enc");File.WriteAllText(legacy,"legacy untouched");
            var light=QBank.Desktop.DesktopPalette.Light;var dark=QBank.Desktop.DesktopPalette.DarkMode;
            Require(light.Accent==0x0062CE&&light.Canvas==0xF2F2F7&&dark.Accent==0x8FC4FF&&dark.Surface==0x2C2C2E,"learner native palettes match shared light and dark design",log);
            Require(Contrast(light.ButtonPrimary,light.ButtonForeground)>=4.5&&Contrast(dark.ButtonPrimary,dark.ButtonForeground)>=4.5,"native blue action contrast AA",log);
 Require(Contrast(light.Accent,light.OnAccent)>=4.5&&Contrast(dark.Accent,dark.OnAccent)>=4.5&&Contrast(light.Text,light.Surface)>=4.5&&Contrast(dark.Text,dark.Surface)>=4.5,"native primary and text contrast AA",log);
            var book=new InkBook();var p=book.Page(1);var stroke=new InkStroke(0xff123456,.006f,[new(.1f,.1f),new(.9f,.8f)]);
            Require(p.Add(stroke)&&p.CanUndo&&!p.CanRedo,"ink lives in memory",log);
            for(int i=2;i<=12;i++)book.Page(i).Add(stroke);
            Require(book.PageCount==12&&book.Page(1).Strokes.Count==1,"twelve marked pages remain",log);
            Require(new InkBook().Page(1).Strokes.Count==0,"new show starts empty",log);
            var board=new InkBook();Require(board.Page(1).Strokes.Count==0,"board book isolated",log);
            p.Undo();Require(p.Strokes.Count==0&&!p.CanUndo&&p.CanRedo,"undo capability",log);
            p.Redo();Require(p.Strokes.Count==1&&p.CanUndo&&!p.CanRedo,"redo capability",log);
            p.Undo();p.Add(stroke);Require(!p.CanRedo&&p.Strokes.Count==1,"writing after undo clears redo",log);
            var erase=book.Page(15);
            for(int i=1;i<=3;i++)erase.Add(new(0xff123456,.006f,[new(i*.2f,.5f)]));
            erase.BeginErase();for(int i=1;i<=3;i++)erase.Erase(new(i*.2f,.5f),1);erase.EndErase();
            Require(erase.Strokes.Count==0,"one eraser gesture removes three strokes",log);
            erase.Undo();Require(erase.Strokes.Count==3,"one undo restores entire gesture",log);
            erase.Redo();Require(erase.Strokes.Count==0,"one redo reapplies gesture",log);
            var limit=book.Page(16);
            for(int i=0;i<InkBook.MaxStrokes;i++)if(!limit.Add(new(0xff123456,.006f,[new(.1f,.1f)])))throw new InvalidOperationException("stroke quota");
            Require(!limit.Add(stroke)&&limit.Strokes.Count==500,"501st stroke rejected",log);
            var points=book.Page(17);
            Require(points.Add(new(0xff123456,.006f,Enumerable.Repeat(new InkPoint(.1f,.1f),InkBook.MaxPoints).ToList()))&&!points.Add(stroke)&&points.PointCount==40000,"40000-point limit",log);
            for(int i=18;i<330;i++){var pg=book.Page(i);pg.Add(stroke);pg.Add(stroke);}
            Require(book.HistoryCount<=InkBook.MaxHistoryEntries&&book.HistoryPoints<=InkBook.MaxHistoryPoints&&book.Page(1).Strokes.Count==1&&book.Page(100).Strokes.Count==2,"long deck history bound, current ink kept",log);
            book.Clear();board.Clear();Require(book.PageCount==0&&book.HistoryCount==0&&book.HistoryPoints==0&&p.Strokes.Count==0&&!p.CanUndo&&!p.CanRedo,"end clears pages plus history",log);
            Require(File.ReadAllText(legacy)=="legacy untouched"&&Directory.GetFiles(output).Length==1,"legacy unchanged, no added ink files",log);
            var deck=Path.Combine(output,"lesson.pptx");var png=Path.Combine(output,"lesson.png");
            Require(AssistantState.ValidatePngTarget(png,deck)==png,"valid PNG target",log);
            bool denied=false;try{AssistantState.ValidatePngTarget(deck,deck);}catch(ArgumentException){denied=true;}
            Require(denied,"source deck target rejected",log);
            denied=false;try{AssistantState.ValidatePngTarget(Path.Combine(output,"lesson.jpg"),deck);}catch(ArgumentException){denied=true;}
            Require(denied,"wrong suffix rejected",log);
            Require(CanvasRect.Fit(new PptWindows.Box{Left=0,Top=0,Right=1600,Bottom=1000},16d/9)==new CanvasRect(0,50,1600,900),"letterbox bounds",log);
            log.Add("PASS");return 0;
        }
        catch(Exception e){log.Add(e.Message);return 1;}
        finally{File.WriteAllLines(Path.Combine(output,"result.txt"),log);}
    }

    internal static async void Run(AssistantState state,string[] args)
    {
        string output=args.Length>=2?Path.GetFullPath(args[^1]):Path.Combine(Path.GetTempPath(),"fenbi-smoke-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(output);var log=new List<string>();
        try
        {
            if(args[0]=="--smoke-underlay")
            {
                var h=state.Main.Handle;
                ShowWindow(h,4);SetWindowPos(h,(nint)(-1),0,0,0,0,0x0013);
                File.WriteAllText(Path.Combine(output,"underlay-hwnd.txt"),h.ToInt64().ToString());
                while(!File.Exists(Path.Combine(output,"stop-underlay")))await Task.Delay(100).ConfigureAwait(false);
                state.Post(()=>state.Main.Close());return;
            }
            if(args[0]=="--smoke-ui")
            {
                var w=state.Main;
                Require(!w.IsVisible,"resident starts without a launcher or settings page",log);
                Require(w.ControlHandle("path")==0&&w.ControlHandle("open")==0&&w.ControlHandle("login")==0&&w.ControlHandle("fallbacksettings")==0,"no file loading or settings UI",log);
                Require(!state.ProbeForeground(w.Handle,true)&&!state.Connected.Value,"non Office foreground never attaches or starts Office",log);
                Require(state.Tray!=null&&state.Tray.MenuCountTest()==7,"tray includes timer controls",log);
                log.Add("Shell notification icon registered="+state.Tray!.Available);
                state.Tray.InvokeTest(NativeTray.Hide);
                Require(state.WatchingPaused,"tray pauses detection",log);
                state.Tray.InvokeTest(NativeTray.Open);
                Require(!state.WatchingPaused&&(!state.Tray.Available||!w.IsVisible),"tray resumes without opening a page",log);
                w.Hide();
                if(state.Tray.Available){w.TraySelectTest();Require(!w.IsVisible&&!w.IsClosed,"tray select has no settings page",log);}
                else Require(w.ControlHandle("resume")!=0&&w.ControlHandle("pause")!=0&&w.ControlHandle("exit")!=0,"shell fallback has only status controls",log);
                state.HasOverlay.Value=true;state.PageText.Value="12 / 30";
                using var bar=new NativeWindow("测试单行批注",520,58,true,w.Handle,strip:true);bar.Build=()=>AssistantView.Toolbar(state,bar);bar.Show();
                var primary=new[]{("prev","上一页"),("next","下一页"),("browse","浏览"),("pen","红笔"),("highlight","荧光笔"),("eraser","橡皮"),("undo","撤销"),("redo","重做"),("board","白板"),("more","更多工具"),("detach","关闭工具")};
                Require(primary.All(t=>bar.IconTest(t.Item1,t.Item2))&&bar.TipCountTest()==primary.Length,"essential icons retain native accessible names and tooltips",log);
                Require(bar.SingleRowTest(11)&&bar.ControlHandle("pos")!=0,"one row of 11 icons and one numeric counter without scroll",log);
                Require(bar.GroupGapTest("next","browse")&&bar.GroupGapTest("eraser","undo")&&bar.GroupGapTest("board","more"),"three group gaps true zero alpha",log);
                Require(!bar.ButtonEnabledTest("undo")&&!bar.ButtonEnabledTest("redo"),"empty page undo redo disabled",log);
                Require(bar.TransparentStripTest(),"native per-pixel layered strip is presented",log);
                Require(bar.StripAlphaTest("more")==1&&bar.StripAlphaTest("prev")==1,"resting button backgrounds are visually transparent but retain input alpha",log);
                Require(bar.PressTest("more",true)&&bar.StripAlphaTest("more")==220,"native pressed button displays translucent fill",log);
                bar.Capture(Path.Combine(output,"toolbar-pressed.png"));
                Require(bar.PressTest("more",false)&&bar.StripAlphaTest("more")==1,"released button restores transparent background",log);
                Require(bar.ControlHandle("clock")==0&&bar.ControlHandle("clear")==0&&bar.ControlHandle("spot")==0&&bar.ControlHandle("railtitle")==0,"secondary actions and headings not visible",log);
                Require(bar.HoverTest("browse"),"native hover state for icon",log);
                Require(new[]{"蓝笔","清屏","聚光","截图 PNG","结束放映","开始计时"}.All(name=>NativeToolMenu.Test(AssistantView.More(state),name)),"native More menu contains secondary actions",log);
                Require(NativeToolMenu.Test(AssistantView.More(state),"15 分钟",true)&&state.Clock.Value=="15:00"&&state.Minutes.Value=="15","timer preset invoked through native menu route",log);
                Require(NativeToolMenu.Test(AssistantView.More(state),"开始计时",true)&&state.TimerRunning&&NativeToolMenu.Test(AssistantView.More(state),"暂停计时",true)&&!state.TimerRunning,"timer start pause through More",log);
                Require(!File.Exists(Path.Combine(output,"preferences","assistant-settings.txt")),"no preferences written by menu or resident",log);
                state.TestExpireTimer();Require(state.Clock.Value=="00:00"&&state.ClockEnded.Value&&!state.TimerRunning,"timer reaches zero and latches",log);
                state.Tick();state.Tick();Require(state.Clock.Value=="00:00"&&state.ClockEnded.Value,"timer zero survives refresh",log);
                state.TimerReset();Require(state.Clock.Value=="15:00"&&!state.ClockEnded.Value,"timer reset",log);
                state.Tray.InvokeTest(NativeTray.ToggleClock);Require(state.TimerRunning,"tray starts timer",log);
                state.Tray.InvokeTest(NativeTray.ResetClock);Require(!state.TimerRunning&&state.Clock.Value=="15:00","tray resets timer",log);
                state.SetPenThickness(InkMode.Pen,2);state.SetPenColor(0xff2563eb);
                Require(state.PenThickness.Value==2&&state.HighlighterThickness.Value==1&&state.PenColor.Value==0xff2563eb,"pen color and width independent",log);
                state.SetPenThickness(InkMode.Highlighter,0);Require(state.PenThickness.Value==2&&state.HighlighterThickness.Value==0&&state.PenColor.Value==0xff2563eb,"highlighter width independent",log);
                state.PenColor.Value=0xff2563eb;state.Tool.Value="Pen";bar.Refresh();
                Require(bar.IconTest("pen","蓝笔")&&bar.TipCountTest()==primary.Length,"selected current pen changes icon name without extra color buttons",log);
                Require(bar.StripAlphaTest("pen")==220&&bar.StripAlphaTest("more")==1,"only selected pen has persistent fill",log);
                Require(bar.ColorMarkerTest("pen",0xff2563eb),"current pen has actual blue color marker",log);
                state.BoardVisible.Value=true;state.BoardPage.Value=4;bar.Refresh();
                Require(bar.IconTest("prev","上一板")&&bar.IconTest("next","下一板")&&bar.IconTest("board","返回幻灯片")&&bar.SingleRowTest(11),"whiteboard navigation reuses row without new buttons",log);
                Require(bar.ClickTest("next")&&state.BoardPage.Value==5,"actual native next button navigates board page",log);
                bar.Capture(Path.Combine(output,"toolbar-board.png"));
                state.BoardVisible.Value=false;state.PenColor.Value=0xffdc2626;state.Tool.Value="Browse";bar.Refresh();
                Require(bar.IconTest("prev","上一页")&&bar.IconTest("board","白板"),"restore slide controls",log);
                bar.Capture(Path.Combine(output,"toolbar.png"));
                bar.ResizeStripTest(360);Require(bar.SingleRowTest(9)&&bar.IconTest("more","更多工具")&&bar.TipCountTest()==9,"medium width compacts into one row",log);bar.Capture(Path.Combine(output,"toolbar-narrow.png"));
                bar.ResizeStripTest(250);Require(bar.SingleRowTest(6)&&bar.TipCountTest()==6,"narrow width compacts without clipping",log);
                bar.ResizeStripTest(180);Require(bar.SingleRowTest(4)&&bar.IconTest("detach","关闭工具"),"tiny width retains pen browse more close",log);
                bar.ResizeStripTest(118);Require(bar.SingleRowTest(3)&&bar.IconTest("more","更多工具"),"minimum useful width retains more menu",log);
                bar.ResizeStripTest(90);Require(bar.SingleRowTest(2)&&bar.TipCountTest()==2,"extreme width has only more and close",log);
                bar.ResizeStripTest(520);Require(bar.SingleRowTest(11)&&bar.TipCountTest()==11,"expanding restores icons without tooltip leak",log);
                using var overview=new NativeWindow("测试总览",720,620);state.Thumbs.Value=[new AssistantState.Thumb(1,File.ReadAllBytes(Path.Combine(output,"toolbar.png")))];overview.Build=()=>AssistantView.Overview(state,overview);overview.Show();
                Require(overview.ControlHandle("thumb:1")!=0,"native thumbnail overview remains available",log);
                state.Tray.InvokeTest(NativeTray.Exit);Require(w.IsClosed&&!state.Tray.Available,"explicit tray exit removes notification icon",log);
            }
            else if(args[0]=="--smoke-native")
            {
                state.Main.Capture(Path.Combine(output,"assistant.png"));
                var book=new InkBook();var page=book.Page(1);
                Require(page.Add(new(0xffdc2626,.006f,[new(.1f,.1f),new(.7f,.7f)])),"native ink stays in memory",log);
                Require(book.Page(2).Strokes.Count==0,"ink isolated by page",log);
                Require(new InkBook().Page(1).Strokes.Count==0,"another show starts empty",log);
                Require(!Directory.Exists(Path.Combine(output,"ink")),"no ink directory created",log);
                page.Undo();Require(page.Strokes.Count==0,"undo",log);page.Redo();Require(page.Strokes.Count==1,"redo",log);
                var owner=state.Main.Handle;
                if(args.Length==3&&long.TryParse(args[1],out long external)){state.Main.Hide();owner=(nint)external;}
                else{ShowWindow(owner,4);SetWindowPos(owner,(nint)(-1),0,0,0,0,0x0013);}
                Require(owner!=0&&PptWindows.ClientBounds(owner,out _),"real synthetic owner HWND",log);
                PptWindows.ClientBounds(owner,out var r);var bounds=CanvasRect.Fit(r,16d/9);
                // Raise only our synthetic test window and establish a real, unobstructed test point before creating the overlay.
                // Windows Explorer (notification flyouts etc.) may cover a fixed center point on the user's live desktop.
                SetWindowPos(owner,(nint)(-1),0,0,0,0,0x0013);
                Thread.Sleep(100);
                var candidates=new[]{(.5,.5),(.25,.25),(.75,.25),(.25,.75),(.75,.75)};
                Pt pt=default;bool found=false;
                foreach(var (x,y) in candidates)
                {
                    var probe=new Pt{X=bounds.X+(int)(bounds.Width*x),Y=bounds.Y+(int)(bounds.Height*y)};
                    var below=WindowFromPoint(probe);
                    if(below==owner||GetAncestor(below,2)==owner){pt=probe;found=true;break;}
                }
                if(!found)throw new InvalidOperationException("Synthetic owner has no unobstructed test point on the current desktop.");
                using var canvas=new NativeCanvas(owner,book);canvas.Refresh(1,bounds,false);SetWindowPos(canvas.Handle,(nint)(-1),0,0,0,0,0x0013);
                var hit=SendMessageW(canvas.Handle,0x84,0,XY(bounds.X+10,bounds.Y+10));
                Require(hit==-1&&(GetWindowLongPtrW(canvas.Handle,-20).ToInt64()&0x80020)==0x80020,"layered browse HTTRANSPARENT + WS_EX_TRANSPARENT",log);
                var underlying=WindowFromPoint(pt);
                log.Add("browse hit HWND="+underlying.ToInt64()+" owner="+owner.ToInt64()+" canvas="+canvas.Handle.ToInt64()+" root="+GetAncestor(underlying,2).ToInt64());
                Require(underlying==owner||GetAncestor(underlying,2)==owner,"actual WindowFromPoint reaches owner through browse layer",log);
                canvas.Switch(InkMode.Pen);
                Require((GetWindowLongPtrW(canvas.Handle,-20).ToInt64()&0x20)==0,"drawing disables click-through",log);
                Require(WindowFromPoint(pt)==canvas.Handle,"actual WindowFromPoint reaches ink layer in writing mode",log);
                using(var bar=new NativeWindow("测试单行",520,58,true,owner,strip:true))
                {
                    bar.Build=()=>AssistantView.Toolbar(state,bar);NativeUi.PlaceBottom(bar.Handle,r,canvas.Handle);bar.Show();NativeUi.PlaceBottom(bar.Handle,r,canvas.Handle);
                    Require(PptWindows.GetWindowRect(bar.Handle,out var br)&&br.Left>=r.Left&&br.Right<=r.Right&&br.Bottom<=r.Bottom&&Math.Abs((br.Left+br.Right)-(r.Left+r.Right))<=2,"bar bottom centered within real presentation bounds",log);
                    DwmFlush();
                    var button=bar.ControlHandle("more");
                    if(PptWindows.GetWindowRect(button,out var probeRect)){var target=new Pt{X=(probeRect.Left+probeRect.Right)/2,Y=(probeRect.Top+probeRect.Bottom)/2};var actual=WindowFromPoint(target);log.Add("toolbar hit="+actual+" root="+GetAncestor(actual,2)+" expected="+bar.Handle+" button="+button+" canvas="+canvas.Handle+" owner="+owner);}
                    Require(button!=0&&PptWindows.GetWindowRect(button,out var buttonRect)&&GetAncestor(WindowFromPoint(new Pt{X=(buttonRect.Left+buttonRect.Right)/2,Y=(buttonRect.Top+buttonRect.Bottom)/2}),2)==bar.Handle,"single row remains clickable above writing canvas",log);
                    var gap=new Pt{X=(br.Left+br.Right)/2,Y=br.Top+2};
                    var gapHit=WindowFromPoint(gap);
                    Require(gapHit==canvas.Handle||gapHit==owner||GetAncestor(gapHit,2)==owner,"fully transparent strip margin passes input to canvas or presentation",log);
                    Require(PptWindows.GetWindowRect(button,out var quietRect)&&bar.StripAlphaTest("more")==1&&WindowFromPoint(new Pt{X=quietRect.Left+4,Y=(quietRect.Top+quietRect.Bottom)/2})==button,"visually transparent off-glyph button area is a real input target",log);
                    var nextRect=default(PptWindows.Box);var browseRect=default(PptWindows.Box);
                    Require(PptWindows.GetWindowRect(bar.ControlHandle("next"),out nextRect)&&PptWindows.GetWindowRect(bar.ControlHandle("browse"),out browseRect),"internal group rectangles",log);
                    var groupHit=WindowFromPoint(new Pt{X=(nextRect.Right+browseRect.Left)/2,Y=(nextRect.Top+nextRect.Bottom)/2});
                    Require(groupHit==canvas.Handle||groupHit==owner||GetAncestor(groupHit,2)==owner,"actual internal group gap passes through",log);
                    bar.Capture(Path.Combine(output,"toolbar-transparent.png"));
                }
                SendMessageW(canvas.Handle,0x201,1,XY(30,30));SendMessageW(canvas.Handle,0x200,1,XY(90,90));SendMessageW(canvas.Handle,0x202,0,XY(140,60));
                Require(canvas.StrokeCount==2,"native mouse messages draw independent stroke",log);
                canvas.Switch(InkMode.Pen,0xff2563eb,.012f);
                SendMessageW(canvas.Handle,0x201,1,XY(35,50));SendMessageW(canvas.Handle,0x202,0,XY(60,50));
                Require(page.Strokes.Count==3&&page.Strokes[^1].Width==.012f&&page.Strokes[^1].Argb==0xff2563eb&&page.Strokes[0].Width==.006f,"real strokes retain width and color",log);
                canvas.Undo();Require(canvas.StrokeCount==2&&canvas.CanRedo,"native undo redo state",log);
                canvas.SavePng(Path.Combine(output,"stroke.png"),null);
                Require(new FileInfo(Path.Combine(output,"stroke.png")).Length>500,"native PNG image exported",log);
                canvas.Refresh(2,bounds,false);Require(canvas.StrokeCount==0,"real canvas page switch loads distinct ink",log);
                canvas.Refresh(1,bounds,false);Require(canvas.StrokeCount==2,"real canvas page switch restores ink",log);
                canvas.Refresh(1,bounds,true);Require(!canvas.Visible,"black screen hides overlay",log);
            }
            else if((args[0]=="--smoke-office"||args[0]=="--smoke-office-lifecycle"||args[0]=="--smoke-office-evidence"||args[0]=="--smoke-office-evidence-light")&&args.Length==3)
            {
                using var office=OfficeController.Connect("KWPP.Application",args[1],true,true);
                Require(office.Count>1&&office.Alive,"real WPS slideshow",log);
                office.Go(2);Require(office.Current==2,"real WPS goto",log);
                Require(office.Handle!=0&&PptWindows.IsLikelyShowWindow(office.Handle),"real WPS full-screen presentation HWND",log);
                using(var attach=OfficeController.AttachForeground(office.Handle,["KWPP.Application","PowerPoint.Application"],log.Add))Require(attach!=null&&attach.Current==2&&attach.Count==office.Count,"running-only WPS attachment without opening a deck",log);
                Require(state.ProbeForeground(office.Handle,true)&&state.Connected.Value&&state.HasOverlay.Value,"resident attaches actual WPS slideshow and creates independent overlay",log);
                var toolbar=state.ToolbarWindow??throw new InvalidOperationException("real WPS toolbar missing");toolbar.Refresh();Require(toolbar.SingleRowTest(11),"real WPS uses single row toolbar",log);
                Require(toolbar.TransparentStripTest(),"real WPS uses transparent resting icons and per-pixel hit targets",log);
                state.Mode(InkMode.Pen);var canvas=state.ActiveCanvas??throw new InvalidOperationException("no ink canvas");
                SendMessageW(canvas.Handle,0x201,1,XY(40,80));SendMessageW(canvas.Handle,0x202,0,XY(75,90));
                Require(canvas.StrokeCount==1&&state.CanUndo&&!state.CanRedo,"WPS slide ink and undo",log);
                state.SetPenColor(0xff2563eb);state.SetPenThickness(InkMode.Pen,2);toolbar.Refresh();
                if(args[0] is "--smoke-office-evidence" or "--smoke-office-evidence-light"){
                    // This capture mode is for the explicitly supplied synthetic deck only.
                    File.WriteAllText(Path.Combine(output,"ready.txt"),$"{office.Handle.ToInt64()} {NativeUi.ProcessOf(office.Handle)} {toolbar.Handle.ToInt64()} {Environment.ProcessId}");
                    // Windows may legitimately keep the initiating application foreground.
                    // Do not attempt global input or capture unrelated windows while waiting.
                    for(int i=0;i<150&&!NativeUi.Relevant(office.Handle);i++){Thread.Sleep(100);}
                    log.Add($"foreground={NativeUi.GetForegroundWindow()} owner={office.Handle} toolbar={toolbar.Handle}");
                    state.Tick();
                    Require(NativeUi.Relevant(office.Handle)&&toolbar.IsVisible,"actual synthetic WPS foreground and toolbar visible",log);
                    toolbar.Capture(Path.Combine(output,"toolbar-visible.png"));
                    Require(File.Exists(Path.Combine(output,"toolbar-visible.png")),"native visible toolbar screenshot",log);
                    log.Add("actual WPS toolbar composite="+NativeWindow.CaptureShowForTest(office.Handle,Path.Combine(output,"toolbar-show.png")));
                }
                if(args[0] is "--smoke-office" or "--smoke-office-evidence" or "--smoke-office-evidence-light"){
                Require(ActivateSyntheticToolbar(toolbar,office.Handle),"synthetic toolbar actively receives focus before panel click",log);
                Require(toolbar.ClickTest("pen")&&toolbar.PenPanelOpen&&toolbar.PanelMouseCaptureTest(),"selected pen opens native options with capture",log);
                if(args[0] is "--smoke-office-evidence" or "--smoke-office-evidence-light"){
                    toolbar.PenPanelWindow!.Capture(Path.Combine(output,"pen-panel-visible.png"));
                    log.Add("actual WPS pen panel composite="+NativeWindow.CaptureShowForTest(office.Handle,Path.Combine(output,"pen-panel-show.png")));
                }
                var panel=toolbar.PenPanelWindow??throw new InvalidOperationException("no pen panel");
                Require(panel.ClickTest("color:purple")&&toolbar.PenPanelOpen&&state.PenThickness.Value==2&&state.PenColor.Value==0xff7664a0,"panel color preserves width",log);
                Require(panel.ClickTest("width:0")&&toolbar.PenPanelOpen&&state.PenColor.Value==0xff7664a0&&state.PenThickness.Value==0,"panel width preserves color",log);
                Require(toolbar.PanelEscTest()&&office.Alive&&canvas.StrokeCount==1,"Escape closes only panel",log);
                Require(ActivateSyntheticToolbar(toolbar,office.Handle)&&toolbar.ClickTest("pen")&&toolbar.PenPanelOpen&&toolbar.PanelOutsideTest()&&office.Alive&&canvas.StrokeCount==1,"outside press and release closes panel without drawing",log);
                }
                if(args[0] is "--smoke-office-evidence" or "--smoke-office-evidence-light"){
                    Require(PptWindows.GetWindowRect(office.Handle,out var rect),"synthetic fullscreen bounds",log);
                    Require(CaptureTrayMenu(state,Path.Combine(output,"tray-menu.png"),office.Handle,rect.Left+80,rect.Top+80),"actual native tray menu captured and cancelled",log);
                    Require(office.Alive&&canvas.StrokeCount==1,"tray capture did not change presentation or ink",log);
                }
                state.Navigate(-1);Require(office.Current==1,"actually moved to slide one",log);state.Navigate(1);Require(office.Current==2,"actually returned to slide two",log);
                Require(state.ActiveCanvas?.StrokeCount==1,"WPS flip return retains ink",log);
                state.Mode(InkMode.Laser);log.Add($"before laser flip Office state={office.State} slide={office.Current} mode={state.Tool.Value}");state.Navigate(-1);log.Add($"after laser flip Office state={office.State} slide={office.Current} mode={state.Tool.Value} notice={state.Notice.Value}");Require(office.Current==1&&state.Tool.Value=="Browse","turn resets laser state",log);state.Navigate(1);
                state.ToggleBoard();state.BoardTurn(1);var board=state.ActiveCanvas??throw new InvalidOperationException("no board canvas");
                SendMessageW(board.Handle,0x201,1,XY(50,70));SendMessageW(board.Handle,0x202,0,XY(80,95));
                Require(board.StrokeCount==1&&state.BoardPage.Value==2,"board two annotated",log);
                state.ToggleBoard();Require(state.ActiveCanvas?.StrokeCount==1&&state.Tool.Value=="Browse","board independent and browse synchronized",log);
                state.Detach();
                Require(office.Alive&&!state.Connected.Value&&!state.ProbeForeground(office.Handle,true),"detach leaves presentation and suppresses show",log);
                state.ResumeWatching();
                Require(state.ProbeForeground(office.Handle,true)&&state.Connected.Value&&state.ActiveCanvas?.StrokeCount==1,"resume same show restores slide ink",log);
                state.ToggleBoard();Require(state.ActiveCanvas?.StrokeCount==1&&state.BoardPage.Value==2,"resume same show restores board",log);
                state.TestClear(false);Require(state.ActiveCanvas?.StrokeCount==1,"cancel clear preserves board",log);
                state.TestClear(true);Require(state.ActiveCanvas?.StrokeCount==0&&state.CanUndo,"clear affects current board only",log);
                state.Undo();Require(state.ActiveCanvas?.StrokeCount==1,"undo current board clear",log);
                state.ToggleBoard();Require(state.ActiveCanvas?.StrokeCount==1,"board clear does not alter slide ink",log);
                state.PauseWatching();
                Require(office.Alive&&!state.Connected.Value&&state.WatchingPaused,"pause detaches without ending",log);
                state.ResumeWatching();
                Require(state.Connected.Value&&state.ActiveCanvas?.StrokeCount==1,"pause resume preserves ink",log);
                state.TestTemporaryDisconnect();Require(!state.Connected.Value&&office.Alive,"uncertain presence detaches UI but not show",log);
                state.Tick();Require(state.Connected.Value&&state.ActiveCanvas?.StrokeCount==1,"reverified same identity restores ink",log);
                state.TestEnd(false);Require(office.Alive&&state.ActiveCanvas?.StrokeCount==1,"end confirmation cancelled keeps content",log);
                state.TestScreenshot(null);string shot=Path.Combine(output,"manual.png");state.TestScreenshot(shot);
                Require(File.Exists(shot)&&new FileInfo(shot).Length>500,"manual PNG screenshot",log);
                office.Pointer(2);office.Pointer(1);office.Blank();Require(office.State==3,"real WPS black screen",log);
                office.Blank();Require(office.State==1,"real WPS restore",log);
                office.ExportSlide(2,Path.Combine(output,"slide.png"),640);Require(File.Exists(Path.Combine(output,"slide.png")),"real WPS slide PNG",log);
                log.Add("WPS slideshow HWND="+office.Handle.ToInt64());log.Add("WPS visible candidates="+PptWindows.DescribeSynthetic(office.Host,office.PathName));
                office.End();for(int i=0;i<30&&state.HasSession;i++){state.Tick();Thread.Sleep(100);}
                log.Add($"external end confirmed: hasSession={state.HasSession} connected={state.Connected.Value}");
                Require(!state.HasSession&&!state.Connected.Value&&!state.HasOverlay.Value&&state.ActiveCanvas==null&&File.Exists(shot),"external show end clears session and keeps manual PNG",log);
                office.Dispose();
                using var second=OfficeController.Connect("KWPP.Application",args[1],true,true);
                second.Go(2);
                for(int i=0;i<30&&!state.Connected.Value;i++){state.ProbeForeground(second.Handle,true);Thread.Sleep(100);}
                log.Add($"reopen HWND={second.Handle} connected={state.Connected.Value} session={state.HasSession} ink={state.ActiveCanvas?.StrokeCount}");
                Require(state.Connected.Value&&state.ActiveCanvas?.StrokeCount==0&&!state.CanUndo&&!state.CanRedo,"reopening same file starts with empty slide and history",log);
                state.ToggleBoard();state.BoardTurn(1);Require(state.ActiveCanvas?.StrokeCount==0&&!state.CanUndo&&!state.CanRedo,"new show board starts empty",log);
                state.TestEnd(true);for(int i=0;i<30&&state.HasSession;i++){state.Tick();Thread.Sleep(100);}Require(!state.HasSession&&!state.Connected.Value&&!state.HasOverlay.Value&&!second.Alive&&File.Exists(shot),"confirmed assistant end clears and leaves manual PNG",log);
                Require(!Directory.Exists(Path.Combine(output,"preferences","ppt-native-ink"))&&!Directory.Exists(Path.Combine(output,"preferences","ppt-native-board")),"no session ink written to legacy locations",log);
            }
            else if(args[0]=="--smoke-center")
            {
                using var reader=new BinaryReader(Console.OpenStandardInput());
                string origin=reader.ReadString(),id=reader.ReadString(),secret=reader.ReadString(),raw=reader.ReadString(),paper=reader.ReadString();
                using var client=new CenterSession(LaunchTicket.NormalizeOrigin(origin));
                await client.Login(id,secret).ConfigureAwait(false);
                Require(client.Token.Length>0&&client.AccountId.Length>0,"NativeAOT center login",log);
                var target=await client.Redeem(LaunchTicket.Parse(raw)).ConfigureAwait(false);
                Require(target.Paper==paper&&target.Question=="real-q1","NativeAOT web launch ticket redemption",log);
                var rows=await client.Papers().ConfigureAwait(false);
                Require(rows.Any(x=>x.Gid==paper),"NativeAOT published paper list",log);
            }
                        else if(args[0]=="--smoke-web-pptx")
              {
                  using var reader=new BinaryReader(Console.OpenStandardInput());
                  string origin=reader.ReadString(),id=reader.ReadString(),secret=reader.ReadString(),raw=reader.ReadString();
                  using var client=new CenterSession(LaunchTicket.NormalizeOrigin(origin));
                  await client.Login(id,secret).ConfigureAwait(false);
                  var file=await client.RedeemPptx(LaunchTicket.Parse(raw)).ConfigureAwait(false);
                  Require(File.Exists(file)&&new FileInfo(file).Length>0,"NativeAOT receives Web-generated PPTX",log);
                  log.Add("PPTX "+file);
              }
              else throw new InvalidOperationException("unknown smoke");
            log.Add("PASS");
        }
        catch(Exception ex){log.Add(ex.ToString());}
        finally
        {
            if(args[0]!="--smoke-underlay"){File.WriteAllLines(Path.Combine(output,"result.txt"),log);state.Post(()=>state.Main.Close());}
        }
    }
}
