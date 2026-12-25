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
                Require(!w.IsVisible,"resident starts without a launcher or settings page",log);
                Require(w.ControlHandle("path")==0&&w.ControlHandle("open")==0&&w.ControlHandle("login")==0&&w.ControlHandle("fallbacksettings")==0,"no file loading or settings UI",log);
                Require(!state.ProbeForeground(w.Handle,true)&&!state.Connected.Value,"non Office foreground never attaches or starts Office",log);
                Require(state.Tray!=null&&state.Tray.MenuCountTest()==4,"actual tray contains resume pause exit only",log);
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
                state.PenColor.Value=0xff2563eb;state.Tool.Value="Pen";bar.Refresh();
                Require(bar.IconTest("pen","蓝笔")&&bar.TipCountTest()==primary.Length,"selected current pen changes icon name without extra color buttons",log);
                Require(bar.StripAlphaTest("pen")==220&&bar.StripAlphaTest("more")==1,"only selected pen has persistent fill",log);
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
                using(var bar=new NativeWindow("测试单行",520,58,true,owner,strip:true))
                {
                    bar.Build=()=>AssistantView.Toolbar(state,bar);NativeUi.PlaceBottom(bar.Handle,r);bar.Show();NativeUi.PlaceBottom(bar.Handle,r);
                    Require(PptWindows.GetWindowRect(bar.Handle,out var br)&&br.Left>=r.Left&&br.Right<=r.Right&&br.Bottom<=r.Bottom&&Math.Abs((br.Left+br.Right)-(r.Left+r.Right))<=2,"bar bottom centered within real presentation bounds",log);
                    DwmFlush();
                    var button=bar.ControlHandle("more");
                    if(PptWindows.GetWindowRect(button,out var probeRect)){var target=new Pt{X=(probeRect.Left+probeRect.Right)/2,Y=(probeRect.Top+probeRect.Bottom)/2};var actual=WindowFromPoint(target);log.Add("toolbar hit="+actual+" root="+GetAncestor(actual,2)+" expected="+bar.Handle+" button="+button+" canvas="+canvas.Handle+" owner="+owner);}
                    Require(button!=0&&PptWindows.GetWindowRect(button,out var buttonRect)&&GetAncestor(WindowFromPoint(new Pt{X=(buttonRect.Left+buttonRect.Right)/2,Y=(buttonRect.Top+buttonRect.Bottom)/2}),2)==bar.Handle,"single row remains clickable above writing canvas",log);
                    var gap=new Pt{X=(br.Left+br.Right)/2,Y=br.Top+2};
                    var gapHit=WindowFromPoint(gap);
                    Require(gapHit==canvas.Handle||gapHit==owner||GetAncestor(gapHit,2)==owner,"fully transparent strip margin passes input to canvas or presentation",log);
                    Require(PptWindows.GetWindowRect(button,out var quietRect)&&bar.StripAlphaTest("more")==1&&WindowFromPoint(new Pt{X=quietRect.Left+4,Y=(quietRect.Top+quietRect.Bottom)/2})==button,"visually transparent off-glyph button area is a real input target",log);
                    bar.Capture(Path.Combine(output,"toolbar-transparent.png"));
                }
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
                var toolbar=state.ToolbarWindow??throw new InvalidOperationException("real WPS toolbar missing");toolbar.Refresh();Require(toolbar.SingleRowTest(11),"real WPS uses single row toolbar",log);
                Require(toolbar.TransparentStripTest(),"real WPS uses transparent resting icons and per-pixel hit targets",log);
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