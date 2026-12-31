using System.Runtime.InteropServices;

namespace QBank.Lecture.Assistant;

// Shell notification icon and native context menu. No WinForms/WPF runtime.
internal sealed unsafe class NativeTray : IDisposable
{
    internal const uint Callback=0x801e;
    internal const uint Open=1, Hide=3, Exit=4, ToggleClock=5, ResetClock=6;
    readonly Func<string> clockLabel;
    readonly nint hwnd,icon;
    readonly bool ownsIcon;
    readonly Action<uint> command;
    readonly uint taskbarCreated;
    bool registered,version4,disposed;
    internal bool Available=>registered;
    internal NativeTray(nint hwnd,Action<uint> handler,Func<string> clockLabel)
    {
        this.clockLabel=clockLabel;
        this.hwnd=hwnd;command=handler;
        if(ExtractIconExW(Environment.ProcessPath!,0,out var large,out var small,1)>0)
        {
            icon=small!=0?small:large;ownsIcon=icon!=0;
            if(large!=0&&large!=icon)DestroyIcon(large);
        }
        if(icon==0)icon=LoadIconW(0,(nint)32512);
        taskbarCreated=RegisterWindowMessageW("TaskbarCreated");
        Register();
    }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Data
    {
        public uint Size;public nint Hwnd;public uint Id,Flags,CallbackMessage;public nint Icon;
        public fixed char Tip[128];public uint State,StateMask;
        public fixed char Info[256];public uint Version;public fixed char InfoTitle[64];
        public uint InfoFlags;public Guid Guid;public nint BalloonIcon;
    }
    Data Create()
    {
        Data d=new(){Size=(uint)sizeof(Data),Hwnd=hwnd,Id=1,Flags=1|2|4|0x80,CallbackMessage=Callback,Icon=icon};
        const string label="Fenbi PPT 批注助手";
        for(int i=0;i<label.Length;i++)d.Tip[i]=label[i];
        return d;
    }
    void Register()
    {
        if(disposed)return;
        var d=Create();
        registered=icon!=0&&Shell_NotifyIconW(0,ref d);
        version4=false;
        if(registered){d.Version=4;version4=Shell_NotifyIconW(4,ref d);}
    }
    internal bool Handle(uint m,nint w,nint l)
    {
        if(m==taskbarCreated&&m!=0){Register();NativeWindow.RefreshAll();return true;}
        if(m!=Callback)return false;
        int code=version4?(int)(l.ToInt64()&0xffff):(int)l;
        if(code is 0x7b or 0x205){ShowMenu(version4?w:null);return true;}
        if(code is 0x400 or 0x401 or 0x202 or 0x203){command(Open);return true;}
        return true;
    }
    nint MakeMenu()
    {
        var menu=CreatePopupMenu();if(menu==0)return 0;
        if(!AppendMenuW(menu,0,Open,"立即检测放映 / 恢复批注")||
            !AppendMenuW(menu,0,Hide,"暂停自动批注")||!AppendMenuW(menu,0x800,0,null)||
            !AppendMenuW(menu,0,ToggleClock,clockLabel())||!AppendMenuW(menu,0,ResetClock,"重置计时")||
            !AppendMenuW(menu,0x800,0,null)||!AppendMenuW(menu,0,Exit,"退出助手"))
        {DestroyMenu(menu);return 0;}
        SetMenuDefaultItem(menu,Open,false);return menu;
    }
    void ShowMenu(nint? anchor)
    {
        var menu=MakeMenu();if(menu==0)return;
        uint selected=0;
        try
        {
            GetCursorPos(out var pt);if(anchor is nint a){pt.X=(short)(a.ToInt64()&0xffff);pt.Y=(short)((a.ToInt64()>>16)&0xffff);}SetForegroundWindow(hwnd);
            selected=TrackPopupMenu(menu,0x100|0x2,pt.X,pt.Y,0,hwnd,0);
            PostMessageW(hwnd,0,0,0);
        }
        finally{DestroyMenu(menu);}
        if(selected!=0)command(selected);
    }
    internal int MenuCountTest(){var menu=MakeMenu();if(menu==0)return 0;try{return GetMenuItemCount(menu);}finally{DestroyMenu(menu);}}
    internal void InvokeTest(uint id)=>command(id);
    public void Dispose()
    {
        if(disposed)return;disposed=true;
        if(registered){var d=Create();Shell_NotifyIconW(2,ref d);registered=false;}
        if(ownsIcon)DestroyIcon(icon);
    }
    [StructLayout(LayoutKind.Sequential)]struct Point{public int X,Y;}
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool Shell_NotifyIconW(uint operation,ref Data data);
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern uint ExtractIconExW(string file,int index,out nint large,out nint small,uint count);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool DestroyIcon(nint h);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint LoadIconW(nint h,nint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern uint RegisterWindowMessageW(string name);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint CreatePopupMenu();
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool AppendMenuW(nint menu,uint flags,nuint id,string? text);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool SetMenuDefaultItem(nint menu,uint id,bool byPosition);
    [DllImport("user32.dll",ExactSpelling=true)]static extern int GetMenuItemCount(nint menu);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool DestroyMenu(nint menu);
    [DllImport("user32.dll",ExactSpelling=true)]static extern uint TrackPopupMenu(nint menu,uint flags,int x,int y,int reserved,nint owner,nint rect);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll",ExactSpelling=true)]static extern bool SetForegroundWindow(nint h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool PostMessageW(nint h,uint msg,nint w,nint l);
}
