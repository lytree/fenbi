using System.Runtime.InteropServices;
using QBank.Lecture;

namespace QBank.Lecture.Assistant;

// Native popup menus preserve low-frequency commands without adding a second toolbar or settings window.
internal static class NativeToolMenu
{
    internal record Entry(string Name,Action? Click=null,bool Enabled=true,bool Checked=false,Entry[]? Children=null);
    static nint Build(Entry[] entries,Dictionary<uint,Entry> commands,ref uint next)
    {
        nint menu=CreatePopupMenu();if(menu==0)throw new InvalidOperationException("无法建立工具菜单");
        try
        {
            foreach(var entry in entries)
            {
                if(entry.Children is {Length:>0} children)
                {
                    nint sub=Build(children,commands,ref next);
                    if(!AppendMenuW(menu,0x10,(nuint)sub,entry.Name)){DestroyMenu(sub);throw new InvalidOperationException("无法建立子菜单");}
                }
                else
                {
                    uint id=++next;commands[id]=entry;
                    uint flags=(entry.Enabled?0u:3u)|(entry.Checked?8u:0u);
                    if(!AppendMenuW(menu,flags,id,entry.Name))throw new InvalidOperationException("无法建立工具菜单项");
                }
            }
            return menu;
        }
        catch{DestroyMenu(menu);throw;}
    }
    internal static void Show(nint owner,nint anchor,Entry[] entries)
    {
        if(owner==0||anchor==0||!PptWindows.GetWindowRect(anchor,out var rect))return;
        Dictionary<uint,Entry> commands=[];uint next=0;nint menu=Build(entries,commands,ref next);uint selected;
        try{SetForegroundWindow(owner);selected=TrackPopupMenu(menu,0x100|0x20|0x4|0x2,(rect.Left+rect.Right)/2,rect.Top-4,0,owner,0);}
        finally{DestroyMenu(menu);}
        if(commands.TryGetValue(selected,out var command)&&command.Enabled)command.Click?.Invoke();
    }
    internal static bool Test(Entry[] entries,string target,bool invoke=false)
    {
        Dictionary<uint,Entry> commands=[];uint next=0;nint menu=Build(entries,commands,ref next);
        try{if(GetMenuItemCount(menu)!=entries.Length)return false;var match=commands.FirstOrDefault(kv=>kv.Value.Name==target);if(match.Key==0)return false;
            if(invoke&&match.Value.Enabled)match.Value.Click?.Invoke();return true;}
        finally{DestroyMenu(menu);}
    }
    [DllImport("user32.dll")]static extern nint CreatePopupMenu();
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern bool AppendMenuW(nint menu,uint flags,nuint id,string? value);
    [DllImport("user32.dll")]static extern bool DestroyMenu(nint menu);
    [DllImport("user32.dll")]static extern int GetMenuItemCount(nint menu);
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")]static extern uint TrackPopupMenu(nint menu,uint flags,int x,int y,int reserved,nint owner,nint rect);
}
