using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace QBank.Lecture;

/// <summary>Resolve only a newly created, uniquely identified presentation window.</summary>
internal static class PptWindows
{
    private delegate bool EnumProc(IntPtr hwnd,IntPtr data);
    [DllImport("user32.dll")]private static extern bool EnumWindows(EnumProc proc,IntPtr data);
    [DllImport("user32.dll")]private static extern bool EnumChildWindows(IntPtr parent,EnumProc proc,IntPtr data);
    [DllImport("user32.dll")]internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")]internal static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]internal static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]private static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]private static extern int GetClassName(IntPtr hwnd,StringBuilder name,int max);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]private static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int max);
    [DllImport("user32.dll")]internal static extern bool GetWindowRect(IntPtr hwnd,out Box rect);
    [DllImport("user32.dll")]private static extern bool GetClientRect(IntPtr hwnd,out Box rect);
    [DllImport("user32.dll")]private static extern bool ClientToScreen(IntPtr hwnd,ref Point origin);
    [StructLayout(LayoutKind.Sequential)]internal struct Box{public int Left,Top,Right,Bottom;}
    [StructLayout(LayoutKind.Sequential)]private struct Point{public int X,Y;}
    internal static bool IsPresentationProcess(IntPtr hwnd,string host)
    {
        try
        {
            if(hwnd==IntPtr.Zero||!IsWindow(hwnd))return false;
            GetWindowThreadProcessId(hwnd,out uint pid);
            using var p=Process.GetProcessById((int)pid);
            return p.ProcessName.Equals("wpp",StringComparison.OrdinalIgnoreCase)||p.ProcessName.Equals("wps",StringComparison.OrdinalIgnoreCase)||host=="PowerPoint.Application"&&p.ProcessName.Equals("POWERPNT",StringComparison.OrdinalIgnoreCase);
        }catch{return false;}
    }
    internal static nint[] NativeObjectCandidates(nint foreground){var found=new List<nint>{foreground};EnumChildWindows(foreground,(h,_)=>{if(found.Count<64)found.Add(h);return found.Count<64;},0);return found.ToArray();}
    internal static HashSet<IntPtr> Visible(string host)
    {
        var handles=new HashSet<IntPtr>();
        EnumWindows((hwnd,_)=>{if(IsWindowVisible(hwnd)&&IsPresentationProcess(hwnd,host))handles.Add(hwnd);return true;},IntPtr.Zero);
        return handles;
    }
    private static string ClassOf(nint hwnd){var b=new StringBuilder(256);GetClassName(hwnd,b,b.Capacity);return b.ToString();}
    internal static bool IsLikelyShowWindow(nint hwnd)=>hwnd!=0&&IsWindow(hwnd)&&IsWindowVisible(hwnd)&&!IsIconic(hwnd)&&SizeOkay(hwnd)&&(StrictShow(ClassOf(hwnd))||ClassOf(hwnd)=="Qt5QWindowIcon");
    private static bool StrictShow(string cls)=>cls.Contains("screenClass",StringComparison.OrdinalIgnoreCase)||cls.Contains("SlideShow",StringComparison.OrdinalIgnoreCase);
    private static bool TitleMatches(nint hwnd,string path)
    {
        if(string.IsNullOrEmpty(path))return false;
        var b=new StringBuilder(1024);GetWindowText(hwnd,b,b.Capacity);
        string stem=Path.GetFileNameWithoutExtension(path);
        return stem.Length>2&&b.ToString().Contains(stem,StringComparison.OrdinalIgnoreCase);
    }
    private static bool SizeOkay(nint hwnd)=>GetWindowRect(hwnd,out var r)&&r.Right-r.Left>=240&&r.Bottom-r.Top>=160;
    internal static IntPtr UniqueNew(string host,ISet<IntPtr> previous,string path="")
    {
        var candidates=Visible(host).Where(h=>!previous.Contains(h)&&SizeOkay(h))
            .Where(h=>StrictShow(ClassOf(h))||(ClassOf(h)=="Qt5QWindowIcon"&&TitleMatches(h,path))).ToArray();
        return candidates.Length==1?candidates[0]:0;
    }
    internal static nint MatchExisting(string host,string path,nint appHwnd,bool onlyComShow)
    {
        uint appPid=0;if(appHwnd!=0&&IsPresentationProcess(appHwnd,host))GetWindowThreadProcessId(appHwnd,out appPid);
        var candidates=Visible(host).Where(SizeOkay).Where(h=>
        {
            GetWindowThreadProcessId(h,out uint pid);if(appPid!=0&&pid!=appPid)return false;
            string cls=ClassOf(h);bool matching=TitleMatches(h,path);
            return matching&&(StrictShow(cls)||cls=="Qt5QWindowIcon")||onlyComShow&&appPid!=0&&pid==appPid&&StrictShow(cls);
        }).ToArray();
        return candidates.Length==1?candidates[0]:0;
    }
    internal static string DescribeSynthetic(string host,string path)
    {
        return string.Join("; ",Visible(host).Select(h=>{GetWindowRect(h,out var r);return ClassOf(h)+":"+(r.Right-r.Left)+"x"+(r.Bottom-r.Top)+":match="+TitleMatches(h,path);}));
    }
    internal static bool ClientBounds(IntPtr hwnd,out Box rect)
    {
        rect=default;if(!IsWindow(hwnd)||!IsWindowVisible(hwnd)||IsIconic(hwnd)||!GetClientRect(hwnd,out var c))return false;
        var p=new Point();if(!ClientToScreen(hwnd,ref p))return false;
        rect=new(){Left=p.X,Top=p.Y,Right=p.X+c.Right,Bottom=p.Y+c.Bottom};
        return rect.Right>rect.Left&&rect.Bottom>rect.Top;
    }
}
