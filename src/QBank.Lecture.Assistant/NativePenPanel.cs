using System.Runtime.InteropServices;
using QBank.Lecture;

namespace QBank.Lecture.Assistant;

// Owned transient property panel. A single mouse capture consumes the dismissal click
// through button-up rather than passing it to the slideshow/ink layer underneath.
internal sealed unsafe partial class NativeWindow
{
    NativeWindow? penPanel;
    InkMode panelMode;
    internal NativeWindow? PenPanelWindow=>penPanel;
    internal bool PenPanelOpen=>penPanel!=null&&!penPanel.IsClosed;
    Func<uint,nint,bool>? KeyHook;
    bool HasPanelFocus=>GetForegroundWindow()==Handle;

    internal void TogglePenPanel(AssistantState s,InkMode mode,string anchorKey)
    {
        if(mode is not (InkMode.Pen or InkMode.Highlighter)||!s.HasOverlay.Value)return;
        if(PenPanelOpen&&mode==panelMode){DismissPenPanel();return;}
        DismissPenPanel(false);
        if(s.Tool.Value!=mode.ToString())s.SelectPen(mode);
        if(s.Tool.Value!=mode.ToString())return;
        var owner=GetWindow(Handle,4);
        if(owner==0)owner=Handle;
        var anchor=ControlHandle(anchorKey);
        if(anchor==0)anchor=Handle;
        if(!GetWindowRect(anchor,out var ar))return;
        var p=new NativeWindow(mode==InkMode.Pen?"画笔选项":"荧光笔选项",300,144,true,Handle,popupPanel:true);
        penPanel=p;panelMode=mode;
        p.Build=()=>AssistantView.PenPanel(s,p,mode);
        bool closing=false, outsideDown=false;
        Control? pressed=null;
        void ClosePanel(bool restore)
        {
            if(closing)return;
            closing=true;
            if(pressed!=null&&p.Handle!=0)SendMessageW(pressed.H,0x00F3,0,0);
            pressed=null;
            if(GetCapture()==p.Handle)ReleaseCapture();
            bool wasForeground=p.HasPanelFocus||GetForegroundWindow()==Handle;
            if(penPanel==p)penPanel=null;
            // Restore while this process is still the active foreground owner.
            // On Alt+Tab / another app activation restore is explicitly false.
            if(restore&&wasForeground&&owner!=0)SetForegroundWindow(owner);
            p.Close();
        }
        p.Closed+=()=>{if(penPanel==p)penPanel=null;};
        p.CloseRequested=()=>{ClosePanel(true);return true;};
        p.KeyHook=(message,key)=>
        {
            if(key!=0x1B||message is not (0x100 or 0x101))return false;
            if(message==0x101)ClosePanel(true);
            return true;
        };
        p.MessageHook=(message,w,l)=>
        {
            switch(message)
            {
                case 0x0006: // switching to another app: never restore focus
                    if((w.ToInt64()&0xffff)==0&&!closing)ClosePanel(false);
                    return false;
                case 0x0215: // capture stolen, e.g. Alt+Tab or system dialog
                    if(!closing&&l!=p.Handle)ClosePanel(false);
                    return false;
                case 0x001f: // WM_CANCELMODE
                    if(!closing)ClosePanel(false);
                    return true;
                case 0x0201:case 0x0203:case 0x0204:case 0x0207:
                {
                    int x=(short)(l.ToInt64()&0xffff),y=(short)((l.ToInt64()>>16)&0xffff);
                    GetClientRect(p.Handle,out var client);
                    outsideDown=x<0||y<0||x>=client.R||y>=client.B;
                    if(!outsideDown&&message is 0x0201 or 0x0203)
                    {
                        pressed=p.controls.Values.FirstOrDefault(c=>c.Item.Click!=null&&c.Item.Enabled&&x>=c.X&&x<c.X+c.W&&y>=c.Y&&y<c.Y+c.Ht);
                        if(pressed!=null){SetFocus(pressed.H);SendMessageW(pressed.H,0x00F3,1,0);}
                    }
                    return true;
                }
                case 0x0202:case 0x0205:case 0x0208:
                {
                    int x=(short)(l.ToInt64()&0xffff),y=(short)((l.ToInt64()>>16)&0xffff);
                    var hit=pressed;pressed=null;
                    if(hit!=null&&p.Handle!=0)
                    {
                        SendMessageW(hit.H,0x00F3,0,0);
                        if(x>=hit.X&&x<hit.X+hit.W&&y>=hit.Y&&y<hit.Y+hit.Ht)SendMessageW(hit.H,0x00F5,0,0);
                    }
                    if(outsideDown)ClosePanel(true);
                    outsideDown=false;
                    return true;
                }
                case 0x020A: case 0x020E:return true; // panel does not scroll or advance slides
            }
            return false;
        };
        int width=p.Scale(300),height=p.Scale(144);
        var monitor=MonitorFromWindow(Handle,2);
        var info=new PanelMonitorInfo{Size=(uint)sizeof(PanelMonitorInfo)};
        if(monitor==0||!GetMonitorInfoW(monitor,ref info))
        {GetWindowRect(Handle,out info.Work);info.Work.T-=height;info.Work.B+=height;}
        int left=Math.Clamp((ar.L+ar.R-width)/2,info.Work.L,Math.Max(info.Work.L,info.Work.R-width));
        int top=ar.T-height-p.Scale(5);
        if(top<info.Work.T)top=ar.B+p.Scale(5);
        top=Math.Clamp(top,info.Work.T,Math.Max(info.Work.T,info.Work.B-height));
        SetWindowPos(p.Handle,0,left,top,width,height,0x10);
        p.Activate();
        if(!p.HasPanelFocus){ClosePanel(false);return;}
        SetCapture(p.Handle);
        if(GetCapture()!=p.Handle){ClosePanel(true);return;}
        var first=p.ControlHandle(mode==InkMode.Pen?"color:red":"color:yellow");
        if(first!=0)SetFocus(first);
    }
    // Close through the same path as a user dismissal, but never steal focus on a
    // lifecycle Hide, detach or when the presentation loses foreground.
    internal void DismissPenPanel(bool restoreFocus=true)
    {
        var p=penPanel;if(p==null)return;
        penPanel=null;
        if(restoreFocus&&p.CloseRequested!=null){p.CloseRequested();return;}
        if(GetCapture()==p.Handle)ReleaseCapture();
        p.Close();
    }
    internal bool GroupGapTest(string left,string right)
    {
        if(stripBits==0||!controls.TryGetValue(left,out var a)||!controls.TryGetValue(right,out var b))return false;
        if(b.X<=a.X+a.W)return false;
        int x=(a.X+a.W+b.X)/2,y=a.Y+a.Ht/2;
        return x>=0&&x<stripWidth&&y>=0&&y<stripHeight&&(((uint*)stripBits)[y*stripWidth+x]>>24)==0;
    }
    internal bool ButtonEnabledTest(string key)=>controls.TryGetValue(key,out var c)&&c.Item.Enabled&&IsWindowEnabled(c.H);
    internal bool SelectedTest(string key)=>controls.TryGetValue(key,out var c)&&c.Item.Selected;
    internal bool PanelMouseCaptureTest()=>penPanel is { } p&&GetCapture()==p.Handle;
    internal bool PanelOutsideTest()
    {
        var p=penPanel;if(p?.MessageHook==null)return false;
        nint xy=(nint)unchecked((int)0xfffffff0); // x=-16, y=-1
        return p.MessageHook(0x0201,1,xy)&&PenPanelOpen&&p.MessageHook(0x0202,0,xy)&&!PenPanelOpen;
    }
    internal bool ColorMarkerTest(string key,uint color)
    {
        if(stripBits==0||!controls.TryGetValue(key,out var c))return false;
        int x=(c.X+c.X+c.W)/2,y=c.Y+c.Ht-Scale(3)-Math.Max(2,Scale(3))/2;
        return x>=0&&y>=0&&x<stripWidth&&y<stripHeight&&((uint*)stripBits)[y*stripWidth+x]==(color|0xff000000u);
    }
    internal bool PanelEscTest()
    {
        var p=penPanel;if(p?.KeyHook==null)return false;
        return p.KeyHook(0x100,0x1b)&&p.KeyHook(0x101,0x1b)&&!PenPanelOpen;
    }
    [StructLayout(LayoutKind.Sequential)]struct PanelMonitorInfo{public uint Size;public Rect Monitor,Work;public uint Flags;}
    [DllImport("user32.dll")]static extern nint MonitorFromWindow(nint h,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetMonitorInfoW(nint m,ref PanelMonitorInfo info);
    [DllImport("user32.dll")]static extern nint GetWindow(nint h,uint command);
    [DllImport("user32.dll")]static extern nint GetForegroundWindow();
    [DllImport("user32.dll")]static extern nint SetCapture(nint h);
    [DllImport("user32.dll")]static extern bool ReleaseCapture();
}