using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;

namespace QBank.Lecture.Assistant;

internal sealed class State<T>(T initial)
{
    T value=initial;
    internal T Value {get=>value;set{if(EqualityComparer<T>.Default.Equals(this.value,value))return;this.value=value;NativeWindow.RefreshAll();}}
}

internal sealed unsafe class NativeWindow : IDisposable
{
    const uint WM_APP=0x8000, WS_CHILD=0x40000000, WS_VISIBLE=0x10000000;
    const uint Bg=0x00F8F5F6, White=0x00FFFFFF, Ink=0x002B2123, Accent=0x00A06476, Border=0x00E8DBDE, Muted=0x00705C62;
    static readonly Dictionary<nint,NativeWindow> windows=[];
    static readonly uint uiThread=GetCurrentThreadId();
    static readonly nint instance=GetModuleHandleW(null);
    static readonly nint bgBrush=CreateSolidBrush(Bg),whiteBrush=CreateSolidBrush(White);
    static bool registered;
    readonly ConcurrentQueue<Action> queue=new();
    readonly Dictionary<string,Control> controls=[];
    readonly Dictionary<nint,Control> handles=[];
    readonly bool rail;
    nint font,titleFont;
    int dpi=96,scroll,contentHeight,viewHeight,viewWidth;
    bool rendering,queued,closed;
    internal nint Handle {get;private set;}
    internal bool IsClosed=>closed;
    internal bool IsVisible=>Handle!=0&&IsWindowVisible(Handle);
    internal Action? Build;
    internal event Action? Closed;
    internal Func<uint,nint,nint,bool>? MessageHook;
    internal Func<bool>? CloseRequested;
    internal int Width=>Math.Max(100,viewWidth*96/dpi);
    internal int Scale(int v)=>v*dpi/96;
    internal record Item(string Key,string Kind,string Text,int X,int Y,int W,int H,Action? Click=null,Action<string>? Changed=null,bool Selected=false,bool Enabled=true,byte[]? Image=null);
    sealed class Control(nint handle,Item item){internal nint H=handle;internal Item Item=item;internal int X=int.MinValue,Y=int.MinValue,W,Ht;internal byte[]? Image;internal nint Bitmap;internal void Release(){if(Bitmap!=0){DeleteObject(Bitmap);Bitmap=0;}Image=null;}}
    readonly List<Item> items=[];
    int end;
    internal NativeWindow(string title,int width,int height,bool rail=false,nint owner=0)
    {
        this.rail=rail;
        if(!registered)
        {
            InitCommonControls();
            ExtractIconExW(Environment.ProcessPath!,0,out var icon,out var smallIcon,1);
            WndClass c=new(){Size=(uint)sizeof(WndClass),Proc=(nint)(delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nint>)&WndProc,Instance=instance,Icon=icon,SmallIcon=smallIcon,Cursor=LoadCursorW(0,(nint)32512),Background=bgBrush};
            fixed(char* name="Fenbi.Native.Control"){c.Name=(nint)name;if(RegisterClassExW(ref c)==0)throw new InvalidOperationException("无法注册 Win32 控件窗口");}
            registered=true;
        }
        dpi=(int)GetDpiForSystem();if(dpi<=0)dpi=96;
        uint style=rail?0x80000000u|0x00800000u|0x00200000u:0x00CF0000u|0x00200000u;
        uint ex=rail?0x00000080u:0x00040000u;
        Handle=CreateWindowExW(ex,"Fenbi.Native.Control",title,style, unchecked((int)0x80000000),unchecked((int)0x80000000),Scale(width),Scale(height),owner,0,instance,0);
        if(Handle==0)throw new InvalidOperationException("无法创建 Win32 控制窗口");
        windows.Add(Handle,this);
        dpi=(int)GetDpiForWindow(Handle);if(dpi<=0)dpi=96;Fonts();
        if(!rail){GetWindowRect(Handle,out var r);int w=r.R-r.L,h=r.B-r.T;SetWindowPos(Handle,0,Math.Max(0,(GetSystemMetrics(0)-w)/2),Math.Max(0,(GetSystemMetrics(1)-h)/2),0,0,0x15);}
    }
    void Fonts(){if(font!=0)DeleteObject(font);if(titleFont!=0)DeleteObject(titleFont);font=MakeFont(14,400);titleFont=MakeFont(22,600);}
    nint MakeFont(int size,int weight)=>CreateFontW(-Scale(size),0,0,0,weight,0,0,0,1,0,0,5,0,"Microsoft YaHei UI");
    internal static void RefreshAll(){if(GetCurrentThreadId()!=uiThread)return;foreach(var w in windows.Values.ToArray())w.Schedule();}
    void Schedule(){if(closed||queued)return;queued=true;PostMessageW(Handle,WM_APP+2,0,0);}
    internal void Post(Action a){if(closed)return;if(GetCurrentThreadId()==uiThread){a();return;}Enqueue(a);} internal void Enqueue(Action a){if(closed)return;queue.Enqueue(a);PostMessageW(Handle,WM_APP+1,0,0);}
    internal void Show(){if(closed)return;Refresh();ShowWindow(Handle,rail?4:5);}
    internal void Hide(){if(!closed)ShowWindow(Handle,0);}
    internal void Activate(){if(!closed){Show();ShowWindow(Handle,9);SetForegroundWindow(Handle);}}
    internal void Close(){if(!closed)DestroyWindow(Handle);}
    public void Dispose()=>Close();
    internal static void Quit()=>PostQuitMessage(0);
    internal static int Run(){while(GetMessageW(out var m,0,0,0)>0){var root=GetAncestor(m.Hwnd,2);if(root!=0&&windows.ContainsKey(root)&&IsDialogMessageW(root,ref m))continue;TranslateMessage(ref m);DispatchMessageW(ref m);}return 0;}
    internal void Add(Item item){items.Add(item);end=Math.Max(end,item.Y+item.H+12);}
    internal void Refresh()
    {
        if(closed||rendering||Build==null)return;
        rendering=true;
        try
        {
            GetClientRect(Handle,out var r);viewWidth=r.R;viewHeight=r.B;
            items.Clear();end=0;Build();
            contentHeight=Scale(end);scroll=Math.Clamp(scroll,0,Math.Max(0,contentHeight-viewHeight));
            ScrollInfo si=new(){Size=(uint)sizeof(ScrollInfo),Mask=7,Min=0,Max=Math.Max(0,contentHeight-1),Page=(uint)Math.Max(0,viewHeight),Pos=scroll};SetScrollInfo(Handle,1,ref si,true);
            var active=items.Select(i=>i.Key).ToHashSet();
            foreach(var key in controls.Keys.Where(k=>!active.Contains(k)).ToArray()){var c=controls[key];handles.Remove(c.H);controls.Remove(key);DestroyWindow(c.H);c.Release();}
            foreach(var item in items)
            {
                bool isEdit=item.Kind is "edit" or "password";bool button=item.Kind=="button";
                if(!controls.TryGetValue(item.Key,out var c))
                {
                    uint style=WS_CHILD|WS_VISIBLE|(button?0x10000u|0x0Bu:isEdit?0x10000u|0x80u|(item.Kind=="password"?0x20u:0):0u);
                    var h=CreateWindowExW(isEdit?0x200u:0u,button?"BUTTON":isEdit?"EDIT":"STATIC",item.Text,style,0,0,1,1,Handle,0,instance,0);
                    if(h==0)throw new InvalidOperationException("Win32 子控件创建失败");c=new Control(h,item);controls[item.Key]=c;handles[h]=c;
                    if(isEdit)SendMessageW(h,0x00C5,item.Kind=="password"?256:4096,0);
                }
                var old=c.Item; c.Item=item;
                if(old.Text!=item.Text&&(!isEdit||TextOf(c.H)!=item.Text))SetWindowTextW(c.H,item.Text);
                if(old.Image!=item.Image||c.Image!=item.Image){c.Release();c.Image=item.Image;if(item.Image!=null)c.Bitmap=LoadBitmap(item.Image);}
                if(old.Selected!=item.Selected||old.Enabled!=item.Enabled||old.Text!=item.Text||old.Image!=item.Image)InvalidateRect(c.H,0,true);
                if(IsWindowEnabled(c.H)!=item.Enabled)EnableWindow(c.H,item.Enabled);
                var desiredFont=item.Kind=="title"?titleFont:font;if(SendMessageW(c.H,0x31,0,0)!=desiredFont)SendMessageW(c.H,0x30,desiredFont,1);
                int y=Scale(item.Y)-scroll;
                int x=Scale(item.X),cw=Math.Max(1,Scale(item.W)),ch=Math.Max(1,Scale(item.H));if(c.X!=x||c.Y!=y||c.W!=cw||c.Ht!=ch){SetWindowPos(c.H,0,x,y,cw,ch,0x14);c.X=x;c.Y=y;c.W=cw;c.Ht=ch;}
                bool visible=y+Scale(item.H)>0&&y<viewHeight;bool hasVisible=(GetWindowLongPtrW(c.H,-16).ToInt64()&WS_VISIBLE)!=0;if(visible!=hasVisible)ShowWindow(c.H,visible?4:0);
            }
        }
        finally{rendering=false;}
    }
    static string TextOf(nint h){int n=GetWindowTextLengthW(h);var b=new StringBuilder(Math.Max(n+1,1));GetWindowTextW(h,b,b.Capacity);return b.ToString();}
    void ScrollTo(int y){int next=Math.Clamp(y,0,Math.Max(0,contentHeight-viewHeight));if(next==scroll)return;scroll=next;Refresh();}
    void Draw(ref DrawItem d)
    {
        if(!handles.TryGetValue(d.Hwnd,out var c))return;var i=c.Item;bool disabled=(d.State&4)!=0, pressed=(d.State&1)!=0;
        uint fill=disabled?0x00F0EDF0:i.Selected?(pressed?0x00774759:Accent):pressed?0x00F8E7EE:White;
        nint brush=CreateSolidBrush(fill),pen=CreatePen(0,1,i.Selected?Accent:Border);
        var oldB=SelectObject(d.Dc,brush);var oldP=SelectObject(d.Dc,pen);
        RoundRect(d.Dc,d.Rect.L,d.Rect.T,d.Rect.R,d.Rect.B,Scale(8),Scale(8));SelectObject(d.Dc,oldB);SelectObject(d.Dc,oldP);DeleteObject(brush);DeleteObject(pen);
        SetBkMode(d.Dc,1);SetTextColor(d.Dc,disabled?0x00989898:i.Selected?White:Ink);var oldF=SelectObject(d.Dc,font);
        var rect=d.Rect;rect.L+=Scale(6);rect.R-=Scale(6);
        if(c.Bitmap!=0){nint dc=CreateCompatibleDC(d.Dc);var old=SelectObject(dc,c.Bitmap);GetObjectW(c.Bitmap,sizeof(Bitmap),out var b);int maxW=rect.R-rect.L,maxH=rect.B-rect.T-Scale(24);if(b.Width>0&&b.Height>0&&maxH>0){double f=Math.Min((double)maxW/b.Width,(double)maxH/b.Height);int w=(int)(b.Width*f),h=(int)(b.Height*f);SetStretchBltMode(d.Dc,4);StretchBlt(d.Dc,rect.L+(maxW-w)/2,rect.T+Scale(3),w,h,dc,0,0,b.Width,b.Height,0x00CC0020);}SelectObject(dc,old);DeleteDC(dc);rect.T=rect.B-Scale(22);}
        DrawTextW(d.Dc,i.Text,-1,ref rect,0x00000001|0x00000004|0x20|0x8000|0x800);SelectObject(d.Dc,oldF);
        if((d.State&0x10)!=0){var focus=d.Rect;focus.L+=3;focus.T+=3;focus.R-=3;focus.B-=3;DrawFocusRect(d.Dc,ref focus);}
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvStdcall)])]
    static nint WndProc(nint h,uint m,nint w,nint l)
    {
        if(!windows.TryGetValue(h,out var a))return DefWindowProcW(h,m,w,l);
        try
        {
            if(a.MessageHook?.Invoke(m,w,l)==true)return 0;
            switch(m)
            {
                case WM_APP+1:while(a.queue.TryDequeue(out var action))action();return 0;
                case WM_APP+2:a.queued=false;a.Refresh();return 0;
                case 0x0005:a.Refresh();return 0;
                case 0x02E0: a.dpi=(int)(w&0xffff);var r=*(Rect*)l;SetWindowPos(h,0,r.L,r.T,r.R-r.L,r.B-r.T,0x14);a.Fonts();a.Refresh();return 0;
                case 0x0024:if(!a.rail){var p=(MinMax*)l;p->MinTrack.X=a.Scale(480);p->MinTrack.Y=a.Scale(400);}return 0;
                case 0x0010:if(a.CloseRequested?.Invoke()!=true)a.Close();return 0;
                case 0x0002:a.closed=true;windows.Remove(h);a.Handle=0;foreach(var c in a.controls.Values)c.Release();a.controls.Clear();a.handles.Clear();if(a.font!=0)DeleteObject(a.font);if(a.titleFont!=0)DeleteObject(a.titleFont);a.Closed?.Invoke();return 0;
                case 0x0111:
                    if(!a.rendering&&a.handles.TryGetValue(l,out var ctl))
                    {int code=(int)((w.ToInt64()>>16)&0xffff);if(code==0)ctl.Item.Click?.Invoke();else if(code==0x300)ctl.Item.Changed?.Invoke(TextOf(ctl.H));}
                    return 0;
                case 0x002B:a.Draw(ref *(DrawItem*)l);return 1;
                case 0x0133:SetTextColor(w,Ink);SetBkColor(w,White);return whiteBrush;
                case 0x0138:SetTextColor(w,a.handles.TryGetValue(l,out var label)&&label.Item.Kind=="muted"?Muted:Ink);SetBkColor(w,Bg);return bgBrush;
                case 0x020A:a.ScrollTo(a.scroll-(short)((w.ToInt64()>>16)&0xffff)*a.Scale(42)/120);return 0;
                case 0x0115:
                    int code2=(int)(w&0xffff);if(code2 is 4 or 5){ScrollInfo si=new(){Size=(uint)sizeof(ScrollInfo),Mask=16};GetScrollInfo(h,1,ref si);a.ScrollTo(si.TrackPos);}else a.ScrollTo(code2 switch{0=>a.scroll-a.Scale(32),1=>a.scroll+a.Scale(32),2=>a.scroll-a.viewHeight,3=>a.scroll+a.viewHeight,6=>0,7=>a.contentHeight,_=>a.scroll});return 0;
            }
        }catch(Exception ex){System.Diagnostics.Debug.WriteLine(ex);}
        return DefWindowProcW(h,m,w,l);
    }
    // GDI+ decodes PNG thumbnails directly from a native memory stream; no managed imaging dependency.
    static nuint gdip;
    static bool GdiReady(){if(gdip!=0)return true;Startup s=new(){Version=1};return GdiplusStartup(out gdip,ref s,0)==0;}
    static nint LoadBitmap(byte[] bytes)
    {
        if(!GdiReady())return 0;fixed(byte* data=bytes){nint stream=SHCreateMemStream(data,(uint)bytes.Length);if(stream==0)return 0;nint image=0;try{if(GdipLoadImageFromStream(stream,out image)!=0)return 0;return GdipCreateHBITMAPFromBitmap(image,out var bitmap,0xffffffff)==0?bitmap:0;}finally{if(image!=0)GdipDisposeImage(image);Marshal.Release(stream);}}
    }
    internal void Capture(string output)
    {
        if(!GdiReady())return;GetWindowRect(Handle,out var r);int w=r.R-r.L,h=r.B-r.T;
        var screen=GetDC(0);var dc=CreateCompatibleDC(screen);var bitmap=CreateCompatibleBitmap(screen,w,h);var old=SelectObject(dc,bitmap);
        try{ShowWindow(Handle,4);UpdateWindow(Handle);PrintWindow(Handle,dc,0);SendMessageW(Handle,0x0317,dc,0x1e);if(GdipCreateBitmapFromHBITMAP(bitmap,0,out var image)==0){try{var png=new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e");GdipSaveImageToFile(image,output,ref png,0);}finally{GdipDisposeImage(image);}}}
        finally{SelectObject(dc,old);DeleteObject(bitmap);DeleteDC(dc);ReleaseDC(0,screen);}
    }
    internal nint ControlHandle(string key)=>controls.TryGetValue(key,out var c)?c.H:0; internal bool ClickTest(string key){var h=ControlHandle(key);if(h==0)return false;SendMessageW(h,0xF5,0,0);Refresh();return true;} internal bool EditTest(string key,string value){var h=ControlHandle(key);return h!=0&&SetWindowTextW(h,value);} internal bool MaskedTest(string key)=>ControlHandle(key)!=0&&(GetWindowLongPtrW(ControlHandle(key),-16).ToInt64()&0x20)!=0; internal void CloseTest()=>SendMessageW(Handle,0x10,0,0); internal void TraySelectTest()=>SendMessageW(Handle,NativeTray.Callback,0,0x203); internal void ResetScroll(){scroll=0;Schedule();}
    [StructLayout(LayoutKind.Sequential)]struct Startup{public uint Version;public nint Callback;public int SuppressThread,SuppressCodecs;}
    [StructLayout(LayoutKind.Sequential)]struct WndClass{public uint Size,Style;public nint Proc;public int ClsExtra,WndExtra;public nint Instance,Icon,Cursor,Background,Menu,Name,SmallIcon;}
    [StructLayout(LayoutKind.Sequential)]struct Rect{public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)]struct Pt{public int X,Y;}
    [StructLayout(LayoutKind.Sequential)]struct MinMax{public Pt Reserved,MaxSize,MaxPosition,MinTrack,MaxTrack;}
    [StructLayout(LayoutKind.Sequential)]struct Msg{public nint Hwnd;public uint Message;public nint WParam,LParam;public uint Time;public Pt Point;public uint Private;}
    [StructLayout(LayoutKind.Sequential)]struct ScrollInfo{public uint Size,Mask;public int Min,Max;public uint Page;public int Pos,TrackPos;}
    [StructLayout(LayoutKind.Sequential)]struct DrawItem{public uint Type,Id,ItemId,Action,State;public nint Hwnd,Dc;public Rect Rect;public nint Data;}
    [StructLayout(LayoutKind.Sequential)]struct Bitmap{public int Type,Width,Height,WidthBytes;public ushort Planes,Bits;public nint Data;}
    [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern nint GetModuleHandleW(string? s);
    [DllImport("comctl32.dll")]static extern void InitCommonControls();
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern uint ExtractIconExW(string file,int index,out nint large,out nint small,uint count);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern ushort RegisterClassExW(ref WndClass c);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern nint CreateWindowExW(uint ex,string cls,string title,uint style,int x,int y,int w,int h,nint parent,nint menu,nint inst,nint param);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern nint DefWindowProcW(nint h,uint m,nint w,nint l);
    [DllImport("user32.dll")]static extern bool DestroyWindow(nint h);
    [DllImport("user32.dll")]static extern bool ShowWindow(nint h,int c);
    [DllImport("user32.dll")]static extern bool IsWindowVisible(nint h);
    [DllImport("user32.dll")]static extern bool IsWindowEnabled(nint h);
    [DllImport("user32.dll")]static extern bool EnableWindow(nint h,bool enable);
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(nint h);
    [DllImport("user32.dll")]static extern bool GetClientRect(nint h,out Rect r);
    [DllImport("user32.dll")]static extern bool GetWindowRect(nint h,out Rect r);
    [DllImport("user32.dll")]static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")]static extern uint GetDpiForSystem();
    [DllImport("user32.dll")]static extern uint GetDpiForWindow(nint h);
    [DllImport("user32.dll")]static extern nint GetAncestor(nint h,uint flags);
    [DllImport("user32.dll")]static extern bool SetWindowPos(nint h,nint after,int x,int y,int w,int ht,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern nint LoadCursorW(nint h,nint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool PostMessageW(nint h,uint m,nint w,nint l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern nint SendMessageW(nint h,uint m,nint w,nint l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetMessageW(out Msg msg,nint h,uint min,uint max);
    [DllImport("user32.dll")]static extern bool TranslateMessage(ref Msg m);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern nint DispatchMessageW(ref Msg m);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool IsDialogMessageW(nint h,ref Msg m);
    [DllImport("user32.dll")]static extern void PostQuitMessage(int code);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool SetWindowTextW(nint h,string text);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowTextLengthW(nint h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowTextW(nint h,StringBuilder b,int n);
    [DllImport("user32.dll")]static extern bool UpdateWindow(nint h);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint GetWindowLongPtrW(nint h,int index);
    [DllImport("user32.dll")]static extern bool InvalidateRect(nint h,nint r,bool erase);
    [DllImport("user32.dll")]static extern int SetScrollInfo(nint h,int bar,ref ScrollInfo info,bool redraw);
    [DllImport("user32.dll")]static extern bool GetScrollInfo(nint h,int bar,ref ScrollInfo info);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int DrawTextW(nint dc,string text,int n,ref Rect r,uint format);
    [DllImport("user32.dll")]static extern bool DrawFocusRect(nint dc,ref Rect r);
    [DllImport("user32.dll")]static extern bool PrintWindow(nint h,nint dc,uint flags);
    [DllImport("user32.dll")]static extern nint GetDC(nint h);
    [DllImport("user32.dll")]static extern int ReleaseDC(nint h,nint dc);
    [DllImport("gdi32.dll")]static extern nint CreateSolidBrush(uint c);
    [DllImport("gdi32.dll")]static extern nint CreatePen(int style,int width,uint color);
    [DllImport("gdi32.dll")]static extern bool DeleteObject(nint o);
    [DllImport("gdi32.dll")]static extern nint SelectObject(nint dc,nint o);
    [DllImport("gdi32.dll",CharSet=CharSet.Unicode)]static extern nint CreateFontW(int h,int w,int esc,int ori,int weight,uint italic,uint underline,uint strike,uint charset,uint outprec,uint clip,uint qual,uint pitch,string face);
    [DllImport("gdi32.dll")]static extern bool RoundRect(nint dc,int l,int t,int r,int b,int x,int y);
    [DllImport("gdi32.dll")]static extern int SetBkMode(nint dc,int mode);
    [DllImport("gdi32.dll")]static extern uint SetBkColor(nint dc,uint c);
    [DllImport("gdi32.dll")]static extern uint SetTextColor(nint dc,uint c);
    [DllImport("gdi32.dll")]static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")]static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll")]static extern nint CreateCompatibleBitmap(nint dc,int w,int h);
    [DllImport("gdi32.dll")]static extern int SetStretchBltMode(nint dc,int mode);
    [DllImport("gdi32.dll")]static extern bool StretchBlt(nint dc,int x,int y,int w,int h,nint src,int sx,int sy,int sw,int sh,uint rop);
    [DllImport("gdi32.dll",CharSet=CharSet.Unicode)]static extern int GetObjectW(nint obj,int size,out Bitmap b);
    [DllImport("shlwapi.dll")]static extern nint SHCreateMemStream(byte* b,uint n);
    [DllImport("gdiplus.dll")]static extern int GdiplusStartup(out nuint token,ref Startup s,nint output);
    [DllImport("gdiplus.dll")]static extern int GdipLoadImageFromStream(nint stream,out nint image);
    [DllImport("gdiplus.dll")]static extern int GdipCreateHBITMAPFromBitmap(nint image,out nint bitmap,uint bg);
    [DllImport("gdiplus.dll")]static extern int GdipCreateBitmapFromHBITMAP(nint bitmap,nint palette,out nint image);
    [DllImport("gdiplus.dll")]static extern int GdipDisposeImage(nint image);
    [DllImport("gdiplus.dll",CharSet=CharSet.Unicode)]static extern int GdipSaveImageToFile(nint image,string path,ref Guid encoder,nint parameters);
}