using System.IO;
using System.Runtime.InteropServices;

namespace QBank.Lecture;

/// <summary>Only automates the explicitly opened/created document; never ActivePresentation or global keystrokes.</summary>
internal sealed class OfficePptSession : IDisposable
{
    private dynamic? application;
    private dynamic? presentation;
    private dynamic? show;
    private bool readOnly;
    private IntPtr fallbackHandle;
    private HashSet<IntPtr>? beforeShow;
    internal string DeckKey {get;private set;}="";
    internal string Host {get;}
    internal static string[] Available()=>new[]{"PowerPoint.Application","KWPP.Application"}.Where(x=>Type.GetTypeFromProgID(x,false)!=null).ToArray();
    internal OfficePptSession(string host)
    {
        if(host is not ("PowerPoint.Application" or "KWPP.Application"))throw new ArgumentException("未知放映软件");
        Host=host;var type=Type.GetTypeFromProgID(host,false)??throw new InvalidOperationException("未安装所选演示软件");
        application=Activator.CreateInstance(type)??throw new InvalidOperationException("无法初始化演示软件");
    }
    private static int Rgb(int r,int g,int b)=>r|(g<<8)|(b<<16);
    internal void Export(IReadOnlyList<PptDeckExport.Page> pages,string output,bool overwrite=true,CancellationToken ct=default)
    {
        if(pages.Count is <1 or >PptDeckExport.MaxSlides)throw new InvalidDataException("无效课件页数");
        string full=Path.GetFullPath(output);
        if(!full.EndsWith(".pptx",StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("必须保存为 .pptx");
        var temp=Path.Combine(Path.GetDirectoryName(full)!, ".fenbi-"+Guid.NewGuid().ToString("N")+".pptx");
        dynamic? deck=null;
        try
        {
            deck=application!.Presentations.Add(0);
            deck.PageSetup.SlideWidth=960f;deck.PageSetup.SlideHeight=540f;
            for(int i=0;i<pages.Count;i++)
            {
                ct.ThrowIfCancellationRequested();var p=pages[i];dynamic slide=deck.Slides.Add(i+1,12);
                slide.FollowMasterBackground=0;slide.Background.Fill.Solid();slide.Background.Fill.ForeColor.RGB=Rgb(242,216,211);
                dynamic frame=slide.Shapes.AddShape(5,14f,14f,932f,512f);frame.Fill.Solid();frame.Fill.ForeColor.RGB=Rgb(232,244,248);frame.Line.ForeColor.RGB=Rgb(203,223,229);
                var scale=Math.Min(890/p.Width,470/p.Height);float w=(float)(p.Width*scale),h=(float)(p.Height*scale);
                slide.Shapes.AddPicture(p.File,0,-1,(960-w)/2,(506-h)/2+14,w,h);
                dynamic label=slide.Shapes.AddTextbox(1,25f,507f,910f,18f);label.TextFrame.TextRange.Text=p.Label;
                label.TextFrame.TextRange.Font.Size=10;label.TextFrame.TextRange.Font.Name="Microsoft YaHei";label.TextFrame.TextRange.ParagraphFormat.Alignment=3;
                Release(label);Release(frame);Release(slide);
            }
            deck.SaveAs(temp,24);deck.Close();Release(deck);deck=null;
            if(!File.Exists(temp)||new FileInfo(temp).Length<1024)throw new IOException("PPTX 未成功生成");
            ct.ThrowIfCancellationRequested();File.Move(temp,full,overwrite);
        }
        finally
        {
            if(deck is not null){try{deck.Saved=-1;deck.Close();}catch{}Release(deck);}
            if(File.Exists(temp))File.Delete(temp);
        }
    }
    internal void OpenShow(string path,bool windowedReadOnly=false)
    {
        if(presentation!=null)throw new InvalidOperationException("已有放映");
        string full=Path.GetFullPath(path);
        if(!full.EndsWith(".pptx",StringComparison.OrdinalIgnoreCase)||!File.Exists(full))throw new InvalidDataException("仅打开明确选择的 PPTX 文件");
        readOnly=windowedReadOnly;
        try{application!.Visible=-1;}catch(COMException){}
        presentation=application!.Presentations.Open(full,readOnly?-1:0,0,-1);
        if(windowedReadOnly)presentation.SlideShowSettings.ShowType=2;
        DeckKey=Fingerprint(full);
        var previouslyVisible=PptWindows.Visible(Host);beforeShow=previouslyVisible;
        // Some WPS versions start the show but return void or a COM marshaling error.
        try{show=presentation.SlideShowSettings.Run();}catch(COMException){}
        if(show!=null&&!IsTarget(show,full)){Release(show);show=null;}
        for(int attempt=0;show is null&&attempt<15;attempt++)
        {
            try
            {
                dynamic windows=application.SlideShowWindows;
                int count=windows.Count;
                for(int i=1;i<=count;i++)
                {
                    dynamic candidate=windows.Item(i);
                    if(IsTarget(candidate,full)){show=candidate;break;}
                    Release(candidate);
                }
                Release(windows);
            }catch(COMException){}
            if(show is null)Thread.Sleep(100);
        }
        if(show is null)throw new InvalidOperationException("未能进入真实幻灯片放映；文件仍可手动打开。");
        fallbackHandle=PptWindows.UniqueNew(Host,previouslyVisible);
    }
    private static string Fingerprint(string full)
    {
        using var stream=new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
        var digest=Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(stream));
        return Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(full.ToUpperInvariant()+"|"+digest)));
    }
    internal string[] RunningShows()
    {
        var result=new List<string>();
        dynamic windows=application!.SlideShowWindows;
        try
        {
            int count=windows.Count;
            for(int n=1;n<=count;n++)
            {
                dynamic candidate=windows.Item(n);
                try
                {
                    string full=candidate.Presentation.FullName;
                    if(Path.IsPathFullyQualified(full)&&File.Exists(full)&&Path.GetExtension(full).Equals(".pptx",StringComparison.OrdinalIgnoreCase))
                        result.Add(Path.GetFullPath(full));
                }catch{}finally{Release(candidate);}
            }
        }
        finally{Release(windows);}
        return result.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }
    internal void Attach(string full)
    {
        if(show!=null||presentation!=null)throw new InvalidOperationException("已经连接放映");
        full=Path.GetFullPath(full);
        if(!RunningShows().Contains(full,StringComparer.OrdinalIgnoreCase))throw new InvalidOperationException("所选 PPTX 已结束放映");
        dynamic windows=application!.SlideShowWindows;
        try
        {
            int count=windows.Count;
            var matches=new List<object>();
            for(int n=1;n<=count;n++)
            {
                dynamic item=windows.Item(n);
                if(IsTarget(item,full))matches.Add(item);else Release(item);
            }
            if(matches.Count!=1){foreach(var item in matches)Release(item);throw new InvalidOperationException("该文稿有多个放映窗口，无法唯一定位");}
            show=matches[0];presentation=show.Presentation;DeckKey=Fingerprint(full);
            if(count==1)fallbackHandle=PptWindows.UniqueNew(Host,new HashSet<IntPtr>());
        }
        finally{Release(windows);}
    }
    private static bool IsTarget(dynamic window,string path)
    {
        try{return string.Equals(Path.GetFullPath((string)window.Presentation.FullName),path,StringComparison.OrdinalIgnoreCase);}catch{return false;}
    }
    internal int Count=>presentation is null?0:(int)presentation.Slides.Count;
    internal int Current=>show is null?0:(int)show.View.Slide.SlideIndex;
    internal int State=>show is null?0:(int)show.View.State;
    internal double Aspect=>presentation is null?16d/9:(double)presentation.PageSetup.SlideWidth/(double)presentation.PageSetup.SlideHeight;
    internal int SlideKey
    {
        get {try{int id=show!.View.Slide.SlideID;return id>0?id:Current;}catch{return Current;}}
    }
    internal void ExportSlide(int n,string path,int width=1600)
    {
        if(presentation is null||n<1||n>Count)throw new InvalidOperationException("没有可导出的幻灯片");
        dynamic slide=presentation.Slides.Item(n);
        try{slide.Export(path,"PNG",width,Math.Max(1,(int)(width/Aspect)));}
        finally{Release(slide);}
        if(!File.Exists(path)||new FileInfo(path).Length==0)throw new IOException("当前放映接口不支持幻灯片图片导出");
    }
    internal IntPtr Handle
    {
        get
        {
            if(show is null)return IntPtr.Zero;
            try{var exact=new IntPtr(Convert.ToInt64(show.HWND));if(PptWindows.IsPresentationProcess(exact,Host))return exact;}catch{}
            if(beforeShow is not null&&!PptWindows.IsPresentationProcess(fallbackHandle,Host))fallbackHandle=PptWindows.UniqueNew(Host,beforeShow);
            return PptWindows.IsPresentationProcess(fallbackHandle,Host)?fallbackHandle:IntPtr.Zero;
        }
    }
    internal bool Alive
    {
        get {try{return show!=null&&State is >=1 and <=4&&Current>=1&&Current<=Count;}catch{return false;}}
    }
    internal void Go(int n){if(!Alive||State!=1||n<1||n>Count)throw new InvalidOperationException("已到首末页或放映已结束");show!.View.GotoSlide(n,-1);}
    internal bool Pointer(int type,int? color=null)
    {
        if(!Alive||State!=1)throw new InvalidOperationException("请先恢复放映");
        show!.View.PointerType=type;
        if(!color.HasValue)return true;
        try
        {
            dynamic palette=show.View.PointerColor;
            if(palette is null)return false; // WPS exposes pointer but may not expose native color object.
            palette.RGB=color.Value;Release(palette);return true;
        }
        catch(COMException){return false;}
        catch(Microsoft.CSharp.RuntimeBinder.RuntimeBinderException){return false;}
    }
    internal bool Color(int r,int g,int b)=>Pointer(2,Rgb(r,g,b));
    internal void Erase(){if(!Alive||State!=1)throw new InvalidOperationException("放映已结束");show!.View.EraseDrawing();}
    internal void Blank(bool white=false){if(!Alive)throw new InvalidOperationException("放映已结束");show!.View.State=State is 3 or 4?1:white?4:3;}
    internal void End(){if(Alive)show!.View.Exit();}
    internal static void Release(object? value){if(value is not null&&Marshal.IsComObject(value))Marshal.ReleaseComObject(value);}
    public void Dispose()
    {
        if(readOnly&&presentation is not null){try{if(Alive)End();presentation.Close();}catch{}}
        Release(show);show=null;Release(presentation);presentation=null;Release(application);application=null;
    }
}
