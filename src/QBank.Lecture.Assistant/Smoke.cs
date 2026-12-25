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
    [DllImport("user32.dll")]static extern nint GetAncestor(nint h,uint f);
    [DllImport("user32.dll")]static extern bool SetWindowPos(nint h,nint z,int x,int y,int w,int height,uint f);
    static nint XY(int x,int y)=>(nint)((x&0xffff)|((y&0xffff)<<16));
    static void Require(bool ok,string what,List<string> lines){if(!ok)throw new InvalidOperationException("FAIL "+what);lines.Add("PASS "+what);}
    internal static int Model(string output)
    {
        Directory.CreateDirectory(output);var log=new List<string>();try{var fingerprint=new string((char)97,64);var book=new InkBook(Path.Combine(output,"ink"),fingerprint);var p=book.Page(1);Require(p.Add(new(0xff123456,.006f,[new(.1f,.1f),new(.9f,.8f)])),"ink model write",log);Require(new InkBook(Path.Combine(output,"ink"),fingerprint).Page(1).Strokes.Count==1,"DPAPI model read",log);Require(book.Page(2).Strokes.Count==0,"scope isolation",log);p.Undo();Require(p.Strokes.Count==0,"undo",log);p.Redo();Require(p.Strokes.Count==1,"redo",log);var fit=CanvasRect.Fit(new PptWindows.Box{Left=0,Top=0,Right=1600,Bottom=1000},16d/9);Require(fit==new CanvasRect(0,50,1600,900),"letterbox bounds",log);log.Add("PASS");return 0;}catch(Exception e){log.Add(e.Message);return 1;}finally{File.WriteAllLines(Path.Combine(output,"result.txt"),log);}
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
                Require(!w.IsVisible,"resident starts without a document launcher window",log);
                Require(w.ControlHandle("path")==0&&w.ControlHandle("open")==0&&w.ControlHandle("login")==0&&w.ControlHandle("center")==0,"no file chooser or Web login in resident UI",log);
                Require(!state.ProbeForeground(w.Handle,true)&&!state.Connected.Value,"non Office foreground never attaches or starts Office",log);
                Require(state.Tray!=null&&state.Tray.MenuCountTest()==5,"real native tray menu for detect settings pause and exit",log);
                log.Add("Shell notification icon registered="+state.Tray!.Available);
                state.Tray.InvokeTest(NativeTray.Hide);
                Require(state.WatchingPaused,"tray pauses automatic annotation",log);
                state.Tray.InvokeTest(NativeTray.Open);
                Require(!state.WatchingPaused&&(!state.Tray.Available||!w.IsVisible),"tray resumes without opening a launcher",log);
                w.Hide();
                state.Tray.InvokeTest(NativeTray.Settings);
                var settings=state.SettingsWindow??throw new InvalidOperationException("settings window missing");
                Require(settings.IsVisible&&settings.ControlHandle("minutes")!=0&&settings.ControlHandle("savesettings")!=0&&settings.ControlHandle("origin")==0,"tray settings contains timer without center credentials",log);
                Require(settings.KindTest("savesettings")=="accent"&&settings.KindTest("minutes:frame")=="fieldframe","Fluent settings action and field",log);
                Require(settings.HoverTest("cancelsettings"),"Fluent hover leave updates native button",log);
                Require(settings.EditTest("minutes","0")&&settings.ClickTest("savesettings")&&state.SettingsWindow!=null&&state.SettingMessage.Value.Length>0,"invalid timer rejected",log);
                Require(settings.EditTest("minutes","15")&&settings.ClickTest("savesettings")&&state.SettingsWindow==null&&state.Minutes.Value=="15","save timer in tray settings",log);
                var profileDir=Path.Combine(output,"preferences");
                var saved=AssistantPreferences.Load(Path.Combine(profileDir,"assistant-settings.txt"),Path.Combine(profileDir,"trusted-origin.txt"),state.Hosts);
                Require(saved.Minutes==15&&File.ReadAllLines(Path.Combine(profileDir,"assistant-settings.txt")).Length==3,"preferences persisted without credentials",log);
                state.Tray.InvokeTest(NativeTray.Settings);settings=state.SettingsWindow!;
                settings.Capture(Path.Combine(output,"settings.png"));
                Require(settings.EditTest("minutes","30")&&settings.ClickTest("cancelsettings")&&state.Minutes.Value=="15","cancel preserves original settings",log);
                if(state.Tray.Available){w.TraySelectTest();Require(!w.IsVisible&&!w.IsClosed,"tray select does not open removed page",log);}
                else Require(w.ControlHandle("fallbacksettings")!=0,"shell fallback remains reachable",log);
                state.HasOverlay.Value=true;
                using var rail=new NativeWindow("测试批注",112,400,true,w.Handle);rail.Build=()=>AssistantView.Rail(state,rail,true);rail.Show();
                var left=new[]{("browse","浏览"),("red","红笔"),("blue","蓝笔"),("purple","紫笔"),("highlight","荧光笔"),("eraser","橡皮"),("undo","撤销"),("redo","重做"),("spot","聚光"),("laser","激光"),("curtain","遮幕"),("zoom","框选放大"),("clear","清屏"),("black","黑屏 / 恢复"),("white","白屏 / 恢复")};
                Require(left.All(t=>rail.IconTest(t.Item1,t.Item2))&&rail.TipCountTest()==left.Length,"all annotation icons retain native button names and tooltip registration",log);
                Require(rail.ControlHandle("railtitle")==0&&rail.ControlHandle("effects")==0&&rail.ControlHandle("railnotice")==0,"no visible annotation tool labels or section titles",log);
                Require(rail.HoverTest("browse"),"icon hover states use real Win32 messages",log);
                using var rightRail=new NativeWindow("测试放映",112,412,true,w.Handle);rightRail.Build=()=>AssistantView.Rail(state,rightRail,false);rightRail.Show();
                var right=new[]{("prev","上一页"),("next","下一页"),("overview","缩略图目录"),("board","白板"),("capture","截图 PNG"),("timerreset","重置计时"),("timertoggle","开始计时"),("end","结束放映"),("detach","关闭工具")};
                Require(right.All(t=>rightRail.IconTest(t.Item1,t.Item2))&&rightRail.TipCountTest()==right.Length,"playback icons have native accessible names and tooltips",log);
                Require(rightRail.ControlHandle("minutes")==0&&rightRail.ControlHandle("railtitle")==0&&rightRail.ControlHandle("railnotice")==0,"only page and timer counters remain visible",log);
                Require(rightRail.ClickTest("timertoggle")&&state.TimerRunning&&rightRail.IconTest("timertoggle","暂停计时"),"play changes into pause icon and tooltip",log);
                Require(rightRail.ClickTest("timertoggle")&&!state.TimerRunning&&rightRail.IconTest("timertoggle","开始计时")&&rightRail.TipCountTest()==right.Length,"pause changes to play without leaking tooltip",log);
                state.BoardVisible.Value=true;rightRail.Refresh();
                Require(rightRail.IconTest("board","返回幻灯片")&&rightRail.IconTest("prevboard","上一板")&&rightRail.IconTest("nextboard","下一板"),"whiteboard navigation icon and dynamic tooltips",log);
                rightRail.Capture(Path.Combine(output,"rail-board.png"));
                state.BoardVisible.Value=false;rightRail.Refresh();
                Require(rightRail.TipCountTest()==right.Length&&rightRail.ControlHandle("prevboard")==0,"whiteboard tooltip resources removed after returning",log);
                rightRail.Capture(Path.Combine(output,"rail-right.png"));
                rail.Capture(Path.Combine(output,"rail.png"));
                using var overview=new NativeWindow("测试总览",720,620);state.Thumbs.Value=[new AssistantState.Thumb(1,File.ReadAllBytes(Path.Combine(output,"settings.png")))];overview.Build=()=>AssistantView.Overview(state,overview);overview.Show();
                Require(overview.ControlHandle("thumb:1")!=0,"native thumbnail owner-draw control",log);
                state.Tray.InvokeTest(NativeTray.Exit);Require(w.IsClosed&&!state.Tray.Available,"explicit tray exit unregisters notification icon",log);
            }
            else if(args[0]=="--smoke-native")
            {
                state.Main.Capture(Path.Combine(output,"assistant.png"));
                string key=new string('a',64);
                var book=new InkBook(Path.Combine(output,"ink"),key);var page=book.Page(1);
                Require(page.Add(new(0xffdc2626,.006f,[new(.1f,.1f),new(.7f,.7f)])),"encrypted native ink saved",log);
                Require(book.Page(2).Strokes.Count==0,"ink isolated by page",log);
                Require(new InkBook(Path.Combine(output,"ink"),key).Page(1).Strokes.Count==1,"reopen native ink",log);
                Require(new InkBook(Path.Combine(output,"ink"),new string('b',64)).Page(1).Strokes.Count==0,"isolate by deck revision",log);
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
                SendMessageW(canvas.Handle,0x201,1,XY(30,30));SendMessageW(canvas.Handle,0x200,1,XY(90,90));SendMessageW(canvas.Handle,0x202,0,XY(140,60));
                Require(canvas.StrokeCount==2,"native mouse messages draw independent stroke",log);
                canvas.SavePng(Path.Combine(output,"stroke.png"),null);
                Require(new FileInfo(Path.Combine(output,"stroke.png")).Length>500,"native PNG image exported",log);
                canvas.Refresh(2,bounds,false);Require(canvas.StrokeCount==0,"real canvas page switch loads distinct ink",log);
                canvas.Refresh(1,bounds,false);Require(canvas.StrokeCount==2,"real canvas page switch restores ink",log);
                canvas.Refresh(1,bounds,true);Require(!canvas.Visible,"black screen hides overlay",log);
            }
            else if(args[0]=="--smoke-office"&&args.Length==3)
            {
                using var office=OfficeController.Connect("KWPP.Application",args[1],true,true);
                Require(office.Count>1&&office.Alive,"real WPS slideshow",log);
                office.Go(2);Require(office.Current==2,"real WPS goto",log);
                Require(office.Handle!=0&&PptWindows.IsLikelyShowWindow(office.Handle),"real WPS full-screen presentation HWND",log);
                using(var attach=OfficeController.AttachForeground(office.Handle,["KWPP.Application","PowerPoint.Application"],log.Add))Require(attach!=null&&attach.Current==2&&attach.Count==office.Count,"running-only WPS attachment without opening a deck",log);
                Require(state.ProbeForeground(office.Handle,true)&&state.Connected.Value&&state.HasOverlay.Value,"resident attaches actual WPS slideshow and creates independent overlay",log);
                state.Detach();
                Require(office.Alive&&!state.Connected.Value&&!state.ProbeForeground(office.Handle,true),"detach leaves presentation running and suppresses same show",log);
                state.ResumeWatching();
                Require(state.ProbeForeground(office.Handle,true)&&state.Connected.Value,"resume attaches running WPS without opening",log);
                state.PauseWatching();
                Require(office.Alive&&!state.Connected.Value&&state.WatchingPaused,"pause detaches overlay without ending WPS slideshow",log);
                office.Pointer(2);office.Pointer(1);office.Blank();Require(office.State==3,"real WPS black screen",log);
                office.Blank();Require(office.State==1,"real WPS restore",log);
                office.ExportSlide(2,Path.Combine(output,"slide.png"),640);Require(File.Exists(Path.Combine(output,"slide.png")),"real WPS slide PNG",log);
                log.Add("WPS slideshow HWND="+office.Handle.ToInt64());log.Add("WPS visible candidates="+PptWindows.DescribeSynthetic(office.Host,office.PathName));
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