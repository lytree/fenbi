using System.Runtime.InteropServices;
namespace QBank.Lecture.Assistant;
internal static unsafe class NativeUi
{
    [StructLayout(LayoutKind.Sequential)] struct OpenFile
    {
        public int Size;public nint Owner,Instance,Filter,CustomFilter;public int MaxCustomFilter,FilterIndex;public nint File;public int MaxFile;public nint FileTitle;public int MaxFileTitle;public nint InitialDir,Title;public uint Flags;public ushort Offset,Extension;public nint DefaultExt,CustomData,Hook,Template,Reserved;public int Reserved2,FlagsEx;
    }
    [DllImport("comdlg32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool GetOpenFileNameW(ref OpenFile o);
    [DllImport("comdlg32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool GetSaveFileNameW(ref OpenFile o);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern int MessageBoxW(nint owner,string text,string caption,uint style);
    [DllImport("user32.dll")]internal static extern nint GetForegroundWindow();
    [DllImport("user32.dll")]static extern nint GetAncestor(nint hwnd,uint flags);
    [DllImport("user32.dll")]internal static extern uint GetWindowThreadProcessId(nint hwnd,out uint pid);
    [DllImport("user32.dll")]internal static extern bool SetProcessDpiAwarenessContext(nint mode);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint GetWindowLongPtrW(nint hwnd,int index);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint SetWindowLongPtrW(nint hwnd,int index,nint value);
    [DllImport("user32.dll")]static extern bool SetWindowPos(nint hwnd,nint after,int x,int y,int w,int h,uint flags);
    internal static bool Relevant(nint target)
    {
        var fg=GetForegroundWindow();if(fg==0)return false;
        GetWindowThreadProcessId(fg,out var pid);
        return pid==Environment.ProcessId||fg==target||GetAncestor(fg,2)==target||GetAncestor(fg,3)==target;
    }
    internal static uint ProcessOf(nint target){GetWindowThreadProcessId(target,out var pid);return pid;}
    internal static void Own(nint own,nint target){if(own!=0&&target!=0)SetWindowLongPtrW(own,-8,target);}
    [DllImport("user32.dll")]static extern uint GetDpiForWindow(nint hwnd);
    internal static void PlaceBottom(nint own,QBank.Lecture.PptWindows.Box r,nint canvas=0)
    {
        if(own==0||!QBank.Lecture.PptWindows.GetWindowRect(own,out var current))return;
        int dpi=(int)GetDpiForWindow(own);if(dpi<96)dpi=96;
        int margin=8*dpi/96,w=Math.Max(1,Math.Min(520*dpi/96,r.Right-r.Left-2*margin)),h=Math.Min(58*dpi/96,Math.Max(1,r.Bottom-r.Top-2*margin));
        int x=r.Left+(r.Right-r.Left-w)/2,y=r.Bottom-margin-h;
        // A fullscreen topmost Office owner can have a topmost ink layer.
        // Inherit that owner band explicitly; otherwise keep the strip non-topmost.
        // This prevents canvas input from covering the strip without stealing focus.
        var owner=GetWindowLongPtrW(own,-8);
        bool ownerTop=owner!=0&&(GetWindowLongPtrW(owner,-20).ToInt64()&8)!=0;
        bool canvasTop=canvas!=0&&(GetWindowLongPtrW(canvas,-20).ToInt64()&8)!=0;
        bool stripTop=(GetWindowLongPtrW(own,-20).ToInt64()&8)!=0;
        nint band=ownerTop||canvasTop?(nint)(-1):stripTop?(nint)(-2):0;
        SetWindowPos(own,band,x,y,w,h,0x0210);
        // Explicit sibling z-order: even a newly raised layered ink HWND must
        // sit immediately behind the strip, preserving the full button hit areas.
        if(canvas!=0&&canvas!=own&&QBank.Lecture.PptWindows.IsWindow(canvas))
            SetWindowPos(canvas,own,0,0,0,0,0x0213);
    }
    internal static void PlaceHint(nint own,nint toolbar)
    {
        if(own==0||toolbar==0||!QBank.Lecture.PptWindows.GetWindowRect(toolbar,out var r)||!QBank.Lecture.PptWindows.GetWindowRect(own,out var hint))return;
        int w=hint.Right-hint.Left,h=hint.Bottom-hint.Top;
        SetWindowLongPtrW(own,-20,(nint)(GetWindowLongPtrW(own,-20).ToInt64()|0x08000000));
        nint band=(GetWindowLongPtrW(toolbar,-20).ToInt64()&8)!=0?(nint)(-1):0;
        SetWindowPos(own,band,(r.Left+r.Right-w)/2,r.Top-h-6,0,0,0x0211);
    }
    internal static bool Confirm(string text,string caption="Fenbi PPT 放映助手")=>MessageBoxW(GetForegroundWindow(),text,caption,0x24|0x100)==6;
    internal static void Notice(string text)=>MessageBoxW(GetForegroundWindow(),text,"Fenbi PPT 放映助手",0x40);
    internal static string? Choose(bool save,string extension,string proposed="")
    {
        string ext=extension=="png"?"png":"pptx";
        string filter=ext=="png"?"PNG 图片\0*.png\0\0":"PowerPoint 演示文稿\0*.pptx\0\0";
        char[] buffer=new char[32768];proposed.AsSpan(0,Math.Min(proposed.Length,buffer.Length-1)).CopyTo(buffer);
        fixed(char* f=filter,b=buffer,e=ext)
        {
            var of=new OpenFile{Size=sizeof(OpenFile),Owner=GetForegroundWindow(),Filter=(nint)f,FilterIndex=1,File=(nint)b,MaxFile=buffer.Length,DefaultExt=(nint)e,Flags=0x00080000|0x00000800|0x00000008|(save?0x2u:0x1000u)};
            bool ok=save?GetSaveFileNameW(ref of):GetOpenFileNameW(ref of);
            if(!ok)return null;string path=new(b);return Path.GetFullPath(path);
        }
    }
}