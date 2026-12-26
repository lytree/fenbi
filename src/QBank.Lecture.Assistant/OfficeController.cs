using System.Runtime.InteropServices;
using Microsoft.Win32;
using QBank.Lecture;

namespace QBank.Lecture.Assistant;

internal enum ShowPresence { Active, Uncertain, Ended }

internal sealed class OfficeController : IDisposable
{
    readonly Dispatch app, show;
    readonly Dispatch? ownedDeck;
    readonly bool ownsCom,closeTest;
    readonly HashSet<nint>? previous;
    nint fallback;
    bool disposed;
    internal string Host {get;}
    internal string PathName {get;}
    private OfficeController(Dispatch a,Dispatch s,Dispatch? deck,bool com,string host,string path,HashSet<nint>? prior,bool test)
    {
        app=a;show=s;ownedDeck=deck;ownsCom=com;Host=host;PathName=path;previous=prior;closeTest=test;
        if(prior!=null)fallback=PptWindows.UniqueNew(host,prior,path);
    }
    internal static string[] Available()=>new[]{"KWPP.Application","PowerPoint.Application"}.Where(h=>{using var key=Registry.ClassesRoot.OpenSubKey(h+"\\CLSID");return key!=null;}).ToArray();
    static string PathOf(Dispatch show){using var p=show.Object("Presentation");return p.Text("FullName");}
    static Dispatch Find(Dispatch app,string path)
    {
        using var windows=app.Object("SlideShowWindows");int count=windows.Number("Count");
        Dispatch? match=null;
        try
        {
            for(int i=1;i<=count;i++)
            {
                Dispatch? s=windows.Object("Item",i);
                try
                {
                    if(!string.Equals(PathOf(s),path,StringComparison.OrdinalIgnoreCase))continue;
                    if(match!=null)throw new InvalidOperationException("同一课件存在多个放映，不能唯一连接");
                    match=s;s=null;
                }
                finally{s?.Dispose();}
            }
            return match??throw new InvalidOperationException("没有该课件的放映窗口");
        }
        catch{match?.Dispose();throw;}
    }
    static string Full(string path)
    {
        if(!Path.IsPathFullyQualified(path)||!File.Exists(path)||!Path.GetExtension(path).Equals(".pptx",StringComparison.OrdinalIgnoreCase))throw new ArgumentException("请选择存在的 PPTX 文件");
        return Path.GetFullPath(path);
    }
    internal static string[] Running(string host)
    {
        int hr=Dispatch.CoInitializeEx(0,2);if(hr<0)throw new InvalidOperationException("Office STA unavailable");
        try
        {
            using var app=Dispatch.Create(host);
            using var windows=app.Object("SlideShowWindows");
            var list=new List<string>();
            for(int i=1;i<=windows.Number("Count");i++)
            {
                using var s=windows.Object("Item",i);
                try{list.Add(Full(PathOf(s)));}catch{}
            }
            return list.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        }
        finally{Dispatch.CoUninitialize();}
    }
    internal static OfficeController? AttachForeground(nint foreground,string[] hosts,Action<string>? diagnostic=null)
    {
        if(!PptWindows.IsLikelyShowWindow(foreground))return null;
        foreach(var host in hosts)
        {
            if(!PptWindows.IsPresentationProcess(foreground,host)){diagnostic?.Invoke(host+": foreground is not Office");continue;}diagnostic?.Invoke(host+": foreground="+foreground);
            int hr=Dispatch.CoInitializeEx(0,2);if(hr<0)continue;
            Dispatch? app=null,show=null;bool transferred=false;
            try
            {
                try{app=Dispatch.Active(host);diagnostic?.Invoke("ROT OK");}
                catch(Exception ex)
                {diagnostic?.Invoke("ROT failed "+ex.Message);
                    // PowerPoint can expose the running native object before ROT registration.
                    foreach(var hwnd in PptWindows.NativeObjectCandidates(foreground))
                    {
                        try{using var item=Dispatch.NativeObject(hwnd);app=item.Object("Application");diagnostic?.Invoke("NativeOM OK");break;}catch(Exception e){diagnostic?.Invoke("NativeOM "+e.Message);}
                    }
                    if(app==null)continue;
                }
                using var windows=app.Object("SlideShowWindows");int count=windows.Number("Count");diagnostic?.Invoke("show count="+count);
                for(int i=1;i<=count;i++)
                {
                    show=windows.Object("Item",i);
                    string path=PathOf(show);
                    // Saved local presentations only; no opening, editing or saving documents.
                    if(!Path.IsPathFullyQualified(path)||!File.Exists(path)){show.Dispose();show=null;continue;}
                    nint h=0;try{h=(nint)Convert.ToInt64(show.Call("HWND"));}catch{}
                    if(!PptWindows.IsPresentationProcess(h,host))
                    {
                        nint appHwnd=0;try{appHwnd=(nint)Convert.ToInt64(app.Call("HWND"));}catch{}
                        h=PptWindows.MatchExisting(host,path,appHwnd,count==1);
                    }
                    diagnostic?.Invoke("resolved show="+h+" expected="+foreground);if(h==foreground&&PptWindows.ClientBounds(h,out _))
                    {
                        using var view=show.Object("View");if(view.Number("State") is >=1 and <=4)
                        {var result=new OfficeController(app,show,null,true,host,path,null,false);result.fallback=h;transferred=true;app=null;show=null;return result;}
                    }
                    show.Dispose();show=null;
                }
            }
            catch(Exception e){diagnostic?.Invoke("attachment failed "+e.Message);}
            finally{show?.Dispose();app?.Dispose();if(!transferred)Dispatch.CoUninitialize();}
        }
        return null;
    }
    internal static OfficeController Connect(string host,string path,bool open=false,bool test=false)
    {
        path=Full(path);int h=Dispatch.CoInitializeEx(0,2);
        if(h<0)throw new InvalidOperationException("Office STA unavailable");
        Dispatch? app=null,deck=null,show=null;
        try
        {
            app=Dispatch.Create(host);
            HashSet<nint>? prior=null;
            if(open)
            {
                try{app.Put("Visible",-1);}catch{}
                using(var decks=app.Object("Presentations"))deck=decks.Object("Open",path,-1,0,-1);
                prior=PptWindows.Visible(host);
                using(var settings=deck.Object("SlideShowSettings"))
                {
                    if(test)settings.Put("ShowType",1);
                    try{show=settings.Call("Run") as Dispatch;}catch{}
                }
                if(show!=null&&!string.Equals(PathOf(show),path,StringComparison.OrdinalIgnoreCase)){show.Dispose();show=null;}
                for(int i=0;show==null&&i<20;i++){try{show=Find(app,path);}catch{Thread.Sleep(100);}}
            }
            else show=Find(app,path);
            return new OfficeController(app,show??throw new InvalidOperationException("放映未建立"),deck,true,host,path,prior,test);
        }
        catch{show?.Dispose();if(deck!=null){if(test)try{deck.Call("Close");}catch{}deck.Dispose();}app?.Dispose();Dispatch.CoUninitialize();throw;}
    }
    internal int Current{get{using var v=show.Object("View");try{using var slide=v.Object("Slide");return slide.Number("SlideIndex");}catch{return v.Number("CurrentShowPosition");}}}
    internal int SlideKey{get{try{using var v=show.Object("View");using var s=v.Object("Slide");int n=s.Number("SlideID");return n>0?n:Current;}catch{return Current;}}}
    internal int Count{get{using var p=show.Object("Presentation");using var slides=p.Object("Slides");return slides.Number("Count");}}
    internal int State{get{using var v=show.Object("View");return v.Number("State");}}
    internal double Aspect{get{try{using var p=show.Object("Presentation");using var ps=p.Object("PageSetup");var w=Convert.ToDouble(ps.Call("SlideWidth"));var h=Convert.ToDouble(ps.Call("SlideHeight"));return w>0&&h>0?w/h:16d/9;}catch{return 16d/9;}}}
    internal bool Alive{get{try{return !disposed&&State is >=1 and <=4&&Current>=1&&Current<=Count;}catch{return false;}}}
    // An Office automation error is not evidence that a presentation finished.
    // The original COM show and HWND/PID must still belong to the same session.
    internal bool? SameShow(OfficeController other){try{return show.SameIdentity(other.show);}catch{return null;}}
    internal ShowPresence Presence(nint original,uint pid,bool verifyMembership=false)=>InspectPresence(original,pid,verifyMembership,out _);
    internal ShowPresence InspectPresence(nint original,uint pid,bool verifyMembership,out nint verified)
    {
        verified=0;
        if(disposed)return ShowPresence.Ended;
        bool sameWindow=original!=0&&PptWindows.IsWindow(original)&&NativeUi.ProcessOf(original)==pid&&PptWindows.IsPresentationProcess(original,Host);
        bool live=false;
        try
        {
            int state=State;
            if(state==5)return ShowPresence.Ended;
            live=state is >=1 and <=4&&Current>=1&&Current<=Count&&string.Equals(PathOf(show),PathName,StringComparison.OrdinalIgnoreCase);
            if(live&&sameWindow&&PptWindows.IsWindowVisible(original)&&Handle==original&&!verifyMembership){verified=original;return ShowPresence.Active;}
        }
        catch{}
        try
        {
            using var windows=app.Object("SlideShowWindows");
            int count=windows.Number("Count");bool found=false;
            for(int i=1;i<=count;i++)
            {
                using var candidate=windows.Object("Item",i);
                if(candidate.SameIdentity(show)){found=true;break;}
            }
            if(!found)return ShowPresence.Ended;
            if(live)
            {
                nint h=Handle;
                if(h!=0&&PptWindows.IsWindow(h)&&NativeUi.ProcessOf(h)==pid&&PptWindows.IsLikelyShowWindow(h)&&PptWindows.IsPresentationProcess(h,Host))
                {verified=h;return ShowPresence.Active;}
            }
            // A window can be transiently unavailable. Never show the old ink on an
            // unverified HWND even if the COM object is still in the collection.
            return ShowPresence.Uncertain;
        }
        catch{}
        if(!sameWindow&&pid!=0)
        {
            try{using var p=System.Diagnostics.Process.GetProcessById((int)pid);if(p.HasExited)return ShowPresence.Ended;}
            catch(ArgumentException){return ShowPresence.Ended;}
            catch{}
        }
        return ShowPresence.Uncertain;
    }
    internal nint Handle
    {
        get
        {
            try{var h=(nint)Convert.ToInt64(show.Call("HWND"));if(PptWindows.IsPresentationProcess(h,Host))return h;}catch{}
            if(previous!=null&&!PptWindows.IsPresentationProcess(fallback,Host))fallback=PptWindows.UniqueNew(Host,previous,PathName);
            if(PptWindows.IsPresentationProcess(fallback,Host))return fallback;
            try{nint appHwnd=0;try{appHwnd=(nint)Convert.ToInt64(app.Call("HWND"));}catch{}using var windows=app.Object("SlideShowWindows");return PptWindows.MatchExisting(Host,PathName,appHwnd,windows.Number("Count")==1);}catch{return 0;}
        }
    }
    internal void Go(int page){if(!Alive||page<1||page>Count)throw new InvalidOperationException("放映已结束或页码无效");using var v=show.Object("View");int state=v.Number("State");if(state is 3 or 4)throw new InvalidOperationException("请先恢复放映画面");if(state==2){try{v.Put("State",1);}catch{}}v.Call("GotoSlide",page);}
    internal bool Pointer(int mode,int? rgb=null){if(!Alive||State is not (1 or 2))throw new InvalidOperationException("请先恢复放映");using var v=show.Object("View");v.Put("PointerType",mode);if(rgb==null)return true;try{using var p=v.Object("PointerColor");p.Put("RGB",rgb.Value);return true;}catch{return false;}}
    internal void Blank(bool white=false){if(!Alive)throw new InvalidOperationException("放映已结束");using var v=show.Object("View");v.Put("State",State is 3 or 4?1:white?4:3);}
    internal bool End(){if(!Alive)return false;using var v=show.Object("View");v.Call("Exit");return true;}
    internal void ExportSlide(int page,string file,int width=1600)
    {
        if(page<1||page>Count||width is <64 or >3000)throw new ArgumentException("无效幻灯片");
        using var p=show.Object("Presentation");using var slides=p.Object("Slides");using var s=slides.Object("Item",page);
        s.Call("Export",file,"PNG",width,Math.Max(1,(int)(width/Aspect)));
        if(!File.Exists(file)||new FileInfo(file).Length<20)throw new IOException("放映软件未导出图片");
    }
    public void Dispose()
    {
        if(disposed)return;
        if(closeTest&&ownedDeck!=null){try{End();ownedDeck.Call("Close");}catch{}}
        disposed=true;ownedDeck?.Dispose();show.Dispose();app.Dispose();if(ownsCom)Dispatch.CoUninitialize();
    }
}