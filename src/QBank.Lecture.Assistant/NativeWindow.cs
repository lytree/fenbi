using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using QBank.Desktop;

namespace QBank.Lecture.Assistant;

internal sealed class State<T>(T initial)
{
    T value=initial;
    internal T Value {get=>value;set{if(EqualityComparer<T>.Default.Equals(this.value,value))return;this.value=value;NativeWindow.RefreshAll();}}
}

internal sealed unsafe partial class NativeWindow : IDisposable
{
    const uint WM_APP=0x8000, WS_CHILD=0x40000000, WS_VISIBLE=0x10000000;
    // Per-pixel composition for the floating strip lives in NativeStrip.cs.
    // Explicit QA-only theme capture; normal launches always follow Windows.
    static readonly DesktopPalette Palette=Program.SmokeArgs?.FirstOrDefault()=="--smoke-office-evidence-light"?DesktopPalette.Light:DesktopPalette.Current;
    static readonly uint ButtonPrimary=DesktopPalette.Bgr(Palette.ButtonPrimary), ButtonHover=DesktopPalette.Bgr(Palette.ButtonHover), ButtonPressed=DesktopPalette.Bgr(Palette.ButtonPressed), ButtonForeground=DesktopPalette.Bgr(Palette.ButtonForeground), ButtonOutline=DesktopPalette.Bgr(Palette.ButtonOutline);
    static readonly uint Bg=DesktopPalette.Bgr(Palette.Canvas), Surface=DesktopPalette.Bgr(Palette.Surface),
        Ink=DesktopPalette.Bgr(Palette.Text), Accent=DesktopPalette.Bgr(Palette.Accent), Border=DesktopPalette.Bgr(Palette.Border),
        Muted=DesktopPalette.Bgr(Palette.Muted), Tint=DesktopPalette.Bgr(Palette.SelectedBackground),
        Hover=DesktopPalette.Bgr(Palette.Hover), Pressed=DesktopPalette.Bgr(Palette.Pressed),
        Disabled=DesktopPalette.Bgr(Palette.Disabled), DisabledInk=DesktopPalette.Bgr(Palette.DisabledText),
        AccentHover=DesktopPalette.Bgr(Palette.AccentHover), AccentPressed=DesktopPalette.Bgr(Palette.AccentPressed),
        OnAccent=DesktopPalette.Bgr(Palette.OnAccent), Danger=DesktopPalette.Bgr(Palette.Danger);
    const uint White=0x00FFFFFF;
    static readonly Dictionary<nint,NativeWindow> windows=[];
    static readonly uint uiThread=GetCurrentThreadId();
    static readonly nint instance=GetModuleHandleW(null);
    static readonly nint bgBrush=CreateSolidBrush(Bg),whiteBrush=CreateSolidBrush(White),surfaceBrush=CreateSolidBrush(Surface);
    static bool registered;
    readonly ConcurrentQueue<Action> queue=new();
    readonly Dictionary<string,Control> controls=[];
    readonly Dictionary<nint,Control> handles=[];
    readonly bool rail,strip,popupPanel;
    bool transparentStrip;
    nint font,titleFont,sectionFont,tooltip;
    int dpi=96,scroll,contentHeight,viewHeight,viewWidth;
    bool rendering,queued,closed;
    internal nint Handle {get;private set;}
    internal bool IsClosed=>closed;
    internal bool IsVisible=>Handle!=0&&IsWindowVisible(Handle);
    internal Action? Build;
    internal event Action? Closed;
    internal Func<uint,nint,nint,bool>? MessageHook;
    internal Func<bool>? CloseRequested;
    internal int Width=>Math.Max(strip?1:100,viewWidth*96/dpi);
    internal int Scale(int v)=>v*dpi/96;
    internal record Item(string Key,string Kind,string Text,int X,int Y,int W,int H,Action? Click=null,Action<string>? Changed=null,bool Selected=false,bool Enabled=true,byte[]? Image=null,bool IconOnly=false,string? IconVariant=null,uint? SampleColor=null,int SampleWidth=0);
    sealed class Control(nint handle,Item item){internal nint H=handle;internal Item Item=item;internal int X=int.MinValue,Y=int.MinValue,W,Ht;internal bool Hovered;internal nint Tip;internal string? TipText;internal byte[]? Image;internal nint Bitmap;internal void Release(){if(Bitmap!=0){DeleteObject(Bitmap);Bitmap=0;}Image=null;}}
    readonly List<Item> items=[];
    int end;
    internal NativeWindow(string title,int width,int height,bool rail=false,nint owner=0,bool strip=false,bool popupPanel=false)
    {
        this.rail=rail;this.strip=strip;this.popupPanel=popupPanel;
        if(!registered)
        {
            InitCommonControls();
            ExtractIconExW(Environment.ProcessPath!,0,out var icon,out var smallIcon,1);
            WndClass c=new(){Size=(uint)sizeof(WndClass),Proc=(nint)(delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nint>)&WndProc,Instance=instance,Icon=icon,SmallIcon=smallIcon,Cursor=LoadCursorW(0,(nint)32512),Background=bgBrush};
            fixed(char* name="Fenbi.Native.Control"){c.Name=(nint)name;if(RegisterClassExW(ref c)==0)throw new InvalidOperationException("无法注册 Win32 控件窗口");}
            registered=true;
        }
        dpi=(int)GetDpiForSystem();if(dpi<=0)dpi=96;
        uint style=rail?0x80000000u|(strip?0x02000000u:popupPanel?0x00800000u:0x00A00000u):0x00CF0000u|0x00200000u;
        uint ex=rail?0x00000080u|(strip?0x00080000u:0u):0x00040000u;
        Handle=CreateWindowExW(ex,"Fenbi.Native.Control",title,style, unchecked((int)0x80000000),unchecked((int)0x80000000),Scale(width),Scale(height),owner,0,instance,0);
        if(Handle==0)throw new InvalidOperationException("无法创建 Win32 控制窗口");
        windows.Add(Handle,this);
        transparentStrip=strip;
        dpi=(int)GetDpiForWindow(Handle);if(dpi<=0)dpi=96;Fonts();
        // DWM owns the native caption and Windows 11 rounded corners.
        int corner=strip?1:rail?3:2;DwmSetWindowAttribute(Handle,33,ref corner,4);
        int dark=Palette.Dark?1:0;DwmSetWindowAttribute(Handle,20,ref dark,4);
        int caption=unchecked((int)Bg);DwmSetWindowAttribute(Handle,35,ref caption,4);
        int captionText=unchecked((int)Ink);DwmSetWindowAttribute(Handle,36,ref captionText,4);
        if(!rail){GetWindowRect(Handle,out var r);int w=r.R-r.L,h=r.B-r.T;SetWindowPos(Handle,0,Math.Max(0,(GetSystemMetrics(0)-w)/2),Math.Max(0,(GetSystemMetrics(1)-h)/2),0,0,0x15);}
    }
    void Fonts(){if(font!=0)DeleteObject(font);if(titleFont!=0)DeleteObject(titleFont);if(sectionFont!=0)DeleteObject(sectionFont);font=MakeFont(14,400);titleFont=MakeFont(24,600);sectionFont=MakeFont(14,600);}
    nint MakeFont(int size,int weight)=>CreateFontW(-Scale(size),0,0,0,weight,0,0,0,1,0,0,5,0,"Segoe UI Variable Text");
    internal static void RefreshAll(){if(GetCurrentThreadId()!=uiThread)return;foreach(var w in windows.Values.ToArray())w.Schedule();}
    void Schedule(){if(closed||queued)return;queued=true;PostMessageW(Handle,WM_APP+2,0,0);}
    internal void Post(Action a){if(closed)return;if(GetCurrentThreadId()==uiThread){a();return;}Enqueue(a);} internal void Enqueue(Action a){if(closed)return;queue.Enqueue(a);PostMessageW(Handle,WM_APP+1,0,0);}
    internal void Show(){if(closed)return;Refresh();ShowWindow(Handle,rail?4:5);if(transparentStrip)RenderStrip();}
    internal void Hide(){DismissPenPanel(false);if(!closed)ShowWindow(Handle,0);}
    internal void Activate(){if(!closed){Show();ShowWindow(Handle,9);SetForegroundWindow(Handle);}}
    internal void Close(){DismissPenPanel(false);if(!closed)DestroyWindow(Handle);}
    public void Dispose()=>Close();
    internal static void Quit()=>PostQuitMessage(0);
    internal static int Run(){while(GetMessageW(out var m,0,0,0)>0){var root=GetAncestor(m.Hwnd,2);if(root!=0&&windows.TryGetValue(root,out var a)){if(a.KeyHook?.Invoke(m.Message,m.WParam)==true)continue;if(IsDialogMessageW(root,ref m))continue;}TranslateMessage(ref m);DispatchMessageW(ref m);}return 0;}
    internal void Add(Item item){items.Add(item);end=Math.Max(end,item.Y+item.H+12);}
    internal void Refresh()
    {
        if(closed||rendering||Build==null)return;
        rendering=true;
        try
        {
            GetClientRect(Handle,out var r);viewWidth=r.R;viewHeight=r.B;
            items.Clear();end=0;Build();
            contentHeight=Scale(end);scroll=strip||popupPanel?0:Math.Clamp(scroll,0,Math.Max(0,contentHeight-viewHeight));
            ScrollInfo si=new(){Size=(uint)sizeof(ScrollInfo),Mask=7,Min=0,Max=Math.Max(0,contentHeight-1),Page=(uint)Math.Max(0,viewHeight),Pos=scroll};if(!strip&&!popupPanel)SetScrollInfo(Handle,1,ref si,true);
            var active=items.Select(i=>i.Key).ToHashSet();
            foreach(var key in controls.Keys.Where(k=>!active.Contains(k)).ToArray()){var c=controls[key];RemoveTip(c);handles.Remove(c.H);controls.Remove(key);DestroyWindow(c.H);c.Release();}
            foreach(var item in items)
            {
                bool isEdit=item.Kind is "edit" or "password";bool button=item.Kind is "button" or "accent" or "pivot" or "choice" or "danger";
                if(!controls.TryGetValue(item.Key,out var c))
                {
                    bool frame=item.Kind=="fieldframe";bool counter=strip&&item.Kind=="counter";uint style=WS_CHILD|WS_VISIBLE|(button?0x10000u|0x0Bu:isEdit?0x10000u|0x80u|(item.Kind=="password"?0x20u:0):frame?0x0400010Du:counter?0x0Du:item.Kind is "counter" or "clock"?1u:0u);
                    var h=CreateWindowExW(0,button?"BUTTON":isEdit?"EDIT":"STATIC",item.Text,style,0,0,1,1,Handle,0,instance,0);
                    if(h==0)throw new InvalidOperationException("Win32 子控件创建失败");c=new Control(h,item);controls[item.Key]=c;handles[h]=c;
                    if(isEdit){SendMessageW(h,0x00C5,item.Kind=="password"?256:4096,0);SetWindowTheme(h,"Explorer",null);}
                    if(button||isEdit)SetWindowSubclass(h,(nint)(delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nuint,nuint,nint>)&ControlProc,1,0);
                }
                var old=c.Item; c.Item=item;UpdateTip(c,item);
                if(old.Text!=item.Text&&(!isEdit||TextOf(c.H)!=item.Text))SetWindowTextW(c.H,item.Text);
                if(old.Image!=item.Image||c.Image!=item.Image){c.Release();c.Image=item.Image;if(item.Image!=null)c.Bitmap=LoadBitmap(item.Image);}
                if(old.Selected!=item.Selected||old.Enabled!=item.Enabled||old.Text!=item.Text||old.Image!=item.Image||old.IconOnly!=item.IconOnly||old.IconVariant!=item.IconVariant||old.SampleColor!=item.SampleColor||old.SampleWidth!=item.SampleWidth)InvalidateRect(c.H,0,true);
                if(IsWindowEnabled(c.H)!=item.Enabled)EnableWindow(c.H,item.Enabled);
                var desiredFont=item.Kind is "title" or "clock"?titleFont:item.Kind is "section" or "counter"?sectionFont:font;if(SendMessageW(c.H,0x31,0,0)!=desiredFont)SendMessageW(c.H,0x30,desiredFont,1);
                if(isEdit)SendMessageW(c.H,0x00D3,3,0);int y=Scale(item.Y)-scroll;
                int x=Scale(item.X),cw=Math.Max(1,Scale(item.W)),ch=Math.Max(1,Scale(item.H));if(c.X!=x||c.Y!=y||c.W!=cw||c.Ht!=ch){SetWindowPos(c.H,item.Kind=="fieldframe"?1:0,x,y,cw,ch,item.Kind=="fieldframe"?0x10u:0x14u);c.X=x;c.Y=y;c.W=cw;c.Ht=ch;}
                bool visible=y+Scale(item.H)>0&&y<viewHeight;bool hasVisible=(GetWindowLongPtrW(c.H,-16).ToInt64()&WS_VISIBLE)!=0;if(visible!=hasVisible)ShowWindow(c.H,visible?4:0);
            }
        }
        finally{rendering=false;if(transparentStrip)RenderStrip();}
    }
    static string TextOf(nint h){int n=GetWindowTextLengthW(h);var b=new StringBuilder(Math.Max(n+1,1));GetWindowTextW(h,b,b.Capacity);return b.ToString();}
    void ScrollTo(int y){int next=Math.Clamp(y,0,Math.Max(0,contentHeight-viewHeight));if(strip||popupPanel||next==scroll)return;scroll=next;Refresh();}
    void Draw(ref DrawItem d)
    {
        if(!handles.TryGetValue(d.Hwnd,out var c))return;var i=c.Item;bool disabled=(d.State&4)!=0, pressed=(d.State&1)!=0;
        if(i.Kind=="fieldframe"){DrawField(ref d,i);return;}
        bool pivot=i.Kind=="pivot",choice=i.Kind=="choice",accent=i.Kind=="accent",danger=i.Kind=="danger";
        bool selected=i.Selected&&!accent;
        uint fill=disabled?(accent?Disabled:Bg):accent?(pressed?ButtonPressed:c.Hovered?ButtonHover:ButtonPrimary):pivot?(pressed?Pressed:c.Hovered?Hover:Bg):selected?(pressed?Pressed:Tint):pressed?Pressed:c.Hovered?Hover:Surface;
        uint outline=accent?(disabled?fill:ButtonOutline):pivot?fill:selected?Accent:Border;
        FillRect(d.Dc,ref d.Rect,bgBrush);
        nint brush=CreateSolidBrush(fill),pen=CreatePen(0,1,outline);
        var oldB=SelectObject(d.Dc,brush);var oldP=SelectObject(d.Dc,pen);
        RoundRect(d.Dc,d.Rect.L,d.Rect.T,d.Rect.R,d.Rect.B,Scale(8),Scale(8));SelectObject(d.Dc,oldB);SelectObject(d.Dc,oldP);DeleteObject(brush);DeleteObject(pen);
        SetBkMode(d.Dc,1);SetTextColor(d.Dc,disabled?DisabledInk:accent?ButtonForeground:danger?Danger:selected?Accent:Ink);var oldF=SelectObject(d.Dc,accent||selected?sectionFont:font);
        var rect=d.Rect;rect.L+=Scale(6);rect.R-=Scale(6);
        if(c.Bitmap!=0){nint dc=CreateCompatibleDC(d.Dc);var old=SelectObject(dc,c.Bitmap);GetObjectW(c.Bitmap,sizeof(Bitmap),out var b);int maxW=rect.R-rect.L,maxH=rect.B-rect.T-Scale(24);if(b.Width>0&&b.Height>0&&maxH>0){double f=Math.Min((double)maxW/b.Width,(double)maxH/b.Height);int w=(int)(b.Width*f),h=(int)(b.Height*f);SetStretchBltMode(d.Dc,4);StretchBlt(d.Dc,rect.L+(maxW-w)/2,rect.T+Scale(3),w,h,dc,0,0,b.Width,b.Height,0x00CC0020);}SelectObject(dc,old);DeleteDC(dc);rect.T=rect.B-Scale(22);}
        if(i.IconOnly){int size=Math.Max(1,Math.Min(Scale(22),Math.Min(d.Rect.R-d.Rect.L,d.Rect.B-d.Rect.T)-Scale(10)));NativeToolIcons.Draw(d.Dc,i.IconVariant??i.Key,i.Text,selected,disabled,disabled?DisabledInk:accent?ButtonForeground:danger?Danger:selected?Accent:Ink,(d.Rect.L+d.Rect.R-size)/2,(d.Rect.T+d.Rect.B-size)/2,size);}else
        {
            if(i.SampleColor.HasValue||i.SampleWidth>0)
            {
                int mid=(d.Rect.T+d.Rect.B)/2,cx=d.Rect.L+Scale(19);
                var sample=CreateSolidBrush(i.SampleColor is uint sampleColor?Rgb(sampleColor):Ink);
                var oldBrush=SelectObject(d.Dc,sample);
                var samplePen=CreatePen(0,1,i.SampleColor is uint cc?Rgb(cc):Ink);
                var oldPen=SelectObject(d.Dc,samplePen);
                if(i.SampleWidth==0)Ellipse(d.Dc,cx-Scale(6),mid-Scale(6),cx+Scale(6),mid+Scale(6));
                else RoundRect(d.Dc,cx-Scale(10),mid-Math.Max(1,Scale(i.SampleWidth)/2),cx+Scale(10),mid+Math.Max(1,(Scale(i.SampleWidth)+1)/2),Scale(3),Scale(3));
                SelectObject(d.Dc,oldPen);SelectObject(d.Dc,oldBrush);DeleteObject(samplePen);DeleteObject(sample);
                rect.L=d.Rect.L+Scale(32);
            }
            DrawTextW(d.Dc,i.Text,-1,ref rect,0x00000001|0x00000004|0x20|0x8000|0x800);
        }SelectObject(d.Dc,oldF);
        if(pivot&&selected&&!disabled){var underline=d.Rect;int center=(underline.L+underline.R)/2;underline.L=center-Scale(15);underline.R=center+Scale(15);underline.T=underline.B-Scale(3);var indicator=CreateSolidBrush(Accent);FillRect(d.Dc,ref underline,indicator);DeleteObject(indicator);}
        if(choice&&selected&&!disabled){var stripe=d.Rect;stripe.L+=Scale(3);stripe.R=stripe.L+Scale(3);stripe.T+=Scale(8);stripe.B-=Scale(8);var indicator=CreateSolidBrush(Accent);FillRect(d.Dc,ref stripe,indicator);DeleteObject(indicator);}
        if((d.State&0x10)!=0){var focus=d.Rect;focus.L+=Scale(3);focus.T+=Scale(3);focus.R-=Scale(3);focus.B-=Scale(3);DrawFocusRect(d.Dc,ref focus);}
    }
    void UpdateTip(Control c,Item i)
    {
        if(!i.IconOnly){RemoveTip(c);return;}
        if(c.TipText==i.Text&&c.Tip!=0)return;
        RemoveTip(c);
        if(tooltip==0){tooltip=CreateWindowExW(0x08000008,"tooltips_class32","",0x80000003,0,0,0,0,Handle,0,instance,0);if(tooltip==0)return;SendMessageW(tooltip,0x0418,0,Scale(220));}
        c.Tip=Marshal.StringToHGlobalUni(i.Text);var tool=ToolInfoFor(c);
        if(SendMessageW(tooltip,0x0432,0,(nint)(&tool))==0){Marshal.FreeHGlobal(c.Tip);c.Tip=0;return;}
        c.TipText=i.Text;
    }
    ToolInfo ToolInfoFor(Control c)=>new(){Size=(uint)sizeof(ToolInfo),Flags=0x11,Owner=Handle,Id=(nuint)c.H,Text=c.Tip};
    void RemoveTip(Control c){if(c.Tip==0)return;if(tooltip!=0){var tool=ToolInfoFor(c);SendMessageW(tooltip,0x0433,0,(nint)(&tool));}Marshal.FreeHGlobal(c.Tip);c.Tip=0;c.TipText=null;}
    internal bool IconTest(string key,string name)=>controls.TryGetValue(key,out var c)&&c.Item.IconOnly&&NativeToolIcons.Supports(key)&&TextOf(c.H)==name&&c.TipText==name&&c.Tip!=0;
    internal int TipCountTest()=>tooltip==0?0:(int)SendMessageW(tooltip,0x040D,0,0);
    internal bool TransparentStripTest()=>transparentStrip&&stripPresented&&(GetWindowLongPtrW(Handle,-20).ToInt64()&0x80000)!=0;
    internal bool SingleRowTest(int iconCount)=>strip&&controls.Values.Count(c=>c.Item.IconOnly)==iconCount&&controls.Values.Where(c=>c.Item.IconOnly).Select(c=>c.Y).Distinct().Count()==1&&controls.Values.All(c=>c.X>=0&&c.Y>=0&&c.X+c.W<=viewWidth&&c.Y+c.Ht<=viewHeight)&&scroll==0&&(GetWindowLongPtrW(Handle,-16).ToInt64()&0x00200000)==0;
    internal void ResizeStripTest(int width){GetWindowRect(Handle,out var r);SetWindowPos(Handle,0,r.L,r.T,Scale(width),r.B-r.T,0x14);Refresh();}
    [StructLayout(LayoutKind.Sequential)] struct ToolInfo{public uint Size,Flags;public nint Owner;public nuint Id;public Rect Rect;public nint Instance,Text,Param,Reserved;}
    void DrawField(ref DrawItem d,Item item)
    {
        string key=item.Key[..^6];bool focus=GetFocus()==ControlHandle(key);
        int dcState=SaveDC(d.Dc);
        // PrintWindow may print overlapping siblings in an implementation-defined order.
        // Never paint over the actual native edit's text/caret rectangle.
        if(dcState!=0&&controls.TryGetValue(key,out var edit)&&controls.TryGetValue(item.Key,out var frame))
            ExcludeClipRect(d.Dc,edit.X-frame.X,edit.Y-frame.Y,edit.X-frame.X+edit.W,edit.Y-frame.Y+edit.Ht);
        FillRect(d.Dc,ref d.Rect,bgBrush);
        var brush=CreateSolidBrush(Surface);var pen=CreatePen(0,1,focus?Accent:Border);
        var oldB=SelectObject(d.Dc,brush);var oldP=SelectObject(d.Dc,pen);
        RoundRect(d.Dc,d.Rect.L,d.Rect.T,d.Rect.R,d.Rect.B,Scale(8),Scale(8));
        SelectObject(d.Dc,oldB);SelectObject(d.Dc,oldP);DeleteObject(brush);DeleteObject(pen);
        var bottom=d.Rect;bottom.L+=Scale(4);bottom.R-=Scale(4);bottom.T=bottom.B-Scale(focus?2:1);
        brush=CreateSolidBrush(focus?Accent:Border);FillRect(d.Dc,ref bottom,brush);DeleteObject(brush);if(dcState!=0)RestoreDC(d.Dc,dcState);
    }
    internal void FocusField(string key){var h=ControlHandle(key);if(h!=0)SetFocus(h);}
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvStdcall)])]
    static nint ControlProc(nint h,uint m,nint w,nint l,nuint id,nuint data)
    {
        try
        {
            if(windows.TryGetValue(GetParent(h),out var win)&&win.handles.TryGetValue(h,out var c))
            {
                // BM_CLICK ordinarily synthesizes mouse down/up, stealing capture from
                // an owned property panel. Keep native accessible invocation but execute
                // its action directly while the panel is tracking the dismissal click.
                if(m==0x00F5&&win.KeyHook!=null&&GetCapture()==win.Handle&&c.Item.Click!=null)
                {if(c.Item.Enabled)c.Item.Click();return 0;}
                if(m is 0x0007 or 0x0008){var frame=win.ControlHandle(c.Item.Key+":frame");if(frame!=0)InvalidateRect(frame,0,false);}
                if(m==0x0200&&!c.Hovered&&c.Item.Kind is not ("edit" or "password"))
                {
                    MouseTracking track=new(){Size=(uint)sizeof(MouseTracking),Flags=2,Hwnd=h};
                    if(TrackMouseEvent(ref track)){c.Hovered=true;InvalidateRect(h,0,false);}
                }
                else if(m is 0x02A3 or 0x000A){c.Hovered=false;InvalidateRect(h,0,false);}
            }
            if(m==0x0082)RemoveWindowSubclass(h,(nint)(delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nuint,nuint,nint>)&ControlProc,id);
        }
        catch(Exception ex){System.Diagnostics.Debug.WriteLine(ex);}
        var result=DefSubclassProc(h,m,w,l);
        // Read the native BUTTON state after its own press/release processing.
        try
        {
            if(m is 0x0201 or 0x0202 or 0x0007 or 0x0008 or 0x0100 or 0x0101 or 0x0215 or 0x00F3 || m==0x0200&&GetCapture()==h)
                if(windows.TryGetValue(GetParent(h),out var active)&&active.transparentStrip&&!active.rendering)active.RenderStrip();
        }
        catch(Exception ex){System.Diagnostics.Debug.WriteLine(ex);}
        return result;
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
                case 0x0014:if(a.transparentStrip)return 1;break;
                case 0x02E0: a.dpi=(int)(w&0xffff);var r=*(Rect*)l;SetWindowPos(h,0,r.L,r.T,r.R-r.L,r.B-r.T,0x14);a.Fonts();a.Refresh();return 0;
                case 0x0024:if(!a.rail){var p=(MinMax*)l;p->MinTrack.X=a.Scale(480);p->MinTrack.Y=a.Scale(400);}return 0;
                case 0x0010:if(a.CloseRequested?.Invoke()!=true)a.Close();return 0;
                case 0x0002:a.DismissPenPanel(false);a.closed=true;a.ReleaseStrip();windows.Remove(h);foreach(var c in a.controls.Values){a.RemoveTip(c);c.Release();}if(a.tooltip!=0){DestroyWindow(a.tooltip);a.tooltip=0;}a.Handle=0;a.controls.Clear();a.handles.Clear();if(a.font!=0)DeleteObject(a.font);if(a.titleFont!=0)DeleteObject(a.titleFont);if(a.sectionFont!=0)DeleteObject(a.sectionFont);a.Closed?.Invoke();return 0;
                case 0x0111:
                    if(!a.rendering&&a.handles.TryGetValue(l,out var ctl))
                    {int code=(int)((w.ToInt64()>>16)&0xffff);if(code==0)ctl.Item.Click?.Invoke();else if(code==0x300)ctl.Item.Changed?.Invoke(TextOf(ctl.H));}
                    return 0;
                case 0x002B:if(!a.transparentStrip)a.Draw(ref *(DrawItem*)l);return 1;
                case 0x0133:SetTextColor(w,Ink);SetBkColor(w,Surface);return surfaceBrush;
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
        if(transparentStrip){CaptureStrip(output);return;}
        if(!GdiReady())return;GetWindowRect(Handle,out var r);int w=r.R-r.L,h=r.B-r.T;
        var screen=GetDC(0);var dc=CreateCompatibleDC(screen);var bitmap=CreateCompatibleBitmap(screen,w,h);var old=SelectObject(dc,bitmap);
        try{ShowWindow(Handle,4);UpdateWindow(Handle);PrintWindow(Handle,dc,0);SendMessageW(Handle,0x0317,dc,0x1e);if(GdipCreateBitmapFromHBITMAP(bitmap,0,out var image)==0){try{var png=new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e");GdipSaveImageToFile(image,output,ref png,0);}finally{GdipDisposeImage(image);}}}
        finally{SelectObject(dc,old);DeleteObject(bitmap);DeleteDC(dc);ReleaseDC(0,screen);}
    }
    // Capture the real synthetic fullscreen composite only when every probe is
    // owned by the confirmed presentation or this QA process, never the desktop.
    internal static bool CaptureShowForTest(nint show,string output)
    {
        if(show==0||!QBank.Lecture.PptWindows.IsLikelyShowWindow(show)||!NativeUi.Relevant(show)||!GetWindowRect(show,out var r)||!GdiReady())return false;
        uint presentation=NativeUi.ProcessOf(show),self=(uint)Environment.ProcessId;
        bool Safe()
        {
            if(!NativeUi.Relevant(show))return false;
            for(int y=r.T+4;y<r.B;y+=96)for(int x=r.L+4;x<r.R;x+=96){uint pid=NativeUi.ProcessOf(ScreenWindowFromPoint(new Pt{X=x,Y=y}));if(pid!=presentation&&pid!=self)return false;}
            return true;
        }
        int w=r.R-r.L,h=r.B-r.T;if(w<100||h<100||w>7680||h>4320||!Safe())return false;
        var screen=GetDC(0);var dc=CreateCompatibleDC(screen);var bitmap=CreateCompatibleBitmap(screen,w,h);var old=SelectObject(dc,bitmap);
        try{
            if(!BitBltScreen(dc,0,0,w,h,screen,r.L,r.T,0x40CC0020)||!Safe())return false;
            if(GdipCreateBitmapFromHBITMAP(bitmap,0,out var image)!=0)return false;
            try{var png=new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e");return GdipSaveImageToFile(image,output,ref png,0)==0;}
            finally{GdipDisposeImage(image);}
        }finally{SelectObject(dc,old);DeleteObject(bitmap);DeleteDC(dc);ReleaseDC(0,screen);}
    }
    [DllImport("user32.dll",EntryPoint="WindowFromPoint")]static extern nint ScreenWindowFromPoint(Pt point);
    [DllImport("gdi32.dll",EntryPoint="BitBlt")]static extern bool BitBltScreen(nint dest,int x,int y,int w,int h,nint source,int sx,int sy,uint op);
    // Capture only an explicitly identified, visible popup created by this QA process.
    internal static bool CapturePopupForTest(nint popup,string output)
    {
        if(popup==0||NativeUi.ProcessOf(popup)!=(uint)Environment.ProcessId||!IsWindowVisible(popup)||!GdiReady()||!GetWindowRect(popup,out var r))return false;
        int w=r.R-r.L,h=r.B-r.T;if(w<10||h<10||w>1600||h>1600)return false;
        var screen=GetDC(0);var dc=CreateCompatibleDC(screen);var bitmap=CreateCompatibleBitmap(screen,w,h);var old=SelectObject(dc,bitmap);
        try{
            if(!PrintWindow(popup,dc,0))return false;
            if(GdipCreateBitmapFromHBITMAP(bitmap,0,out var image)!=0)return false;
            try{var png=new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e");return GdipSaveImageToFile(image,output,ref png,0)==0;}
            finally{GdipDisposeImage(image);}
        }finally{SelectObject(dc,old);DeleteObject(bitmap);DeleteDC(dc);ReleaseDC(0,screen);}
    }
    internal nint ControlHandle(string key)=>controls.TryGetValue(key,out var c)?c.H:0; internal bool ClickTest(string key){var h=ControlHandle(key);if(h==0)return false;SendMessageW(h,0xF5,0,0);Refresh();return true;} internal bool EditTest(string key,string value){var h=ControlHandle(key);return h!=0&&SetWindowTextW(h,value);} internal bool MaskedTest(string key)=>ControlHandle(key)!=0&&(GetWindowLongPtrW(ControlHandle(key),-16).ToInt64()&0x20)!=0; internal bool HoverTest(string key){var h=ControlHandle(key);if(h==0||!handles.TryGetValue(h,out var c))return false;SendMessageW(h,0x0200,0,0);bool entered=c.Hovered;SendMessageW(h,0x02A3,0,0);return entered&&!c.Hovered;} internal string KindTest(string key)=>controls.TryGetValue(key,out var c)?c.Item.Kind:""; internal void CloseTest()=>SendMessageW(Handle,0x10,0,0); internal void TraySelectTest()=>SendMessageW(Handle,NativeTray.Callback,0,0x203); internal void ResetScroll(){scroll=0;Schedule();}
    [StructLayout(LayoutKind.Sequential)]struct MouseTracking{public uint Size,Flags;public nint Hwnd;public uint HoverTime;}
    [DllImport("dwmapi.dll")]static extern int DwmSetWindowAttribute(nint hwnd,int attribute,ref int value,int size);
    [DllImport("uxtheme.dll",CharSet=CharSet.Unicode)]static extern int SetWindowTheme(nint hwnd,string? app,string? id);
    [DllImport("comctl32.dll")]static extern bool SetWindowSubclass(nint hwnd,nint proc,nuint id,nuint data);
    [DllImport("comctl32.dll")]static extern bool RemoveWindowSubclass(nint hwnd,nint proc,nuint id);
    [DllImport("comctl32.dll")]static extern nint DefSubclassProc(nint hwnd,uint message,nint w,nint l);
    [DllImport("user32.dll")]static extern nint GetParent(nint hwnd);
    [DllImport("user32.dll")]static extern nint GetFocus();
    [DllImport("user32.dll")]static extern nint GetCapture();
    [DllImport("user32.dll")]static extern nint SetFocus(nint hwnd);
    [DllImport("user32.dll")]static extern bool TrackMouseEvent(ref MouseTracking tracking);
    [DllImport("user32.dll")]static extern int FillRect(nint dc,ref Rect rect,nint brush);
    [StructLayout(LayoutKind.Sequential)]struct Startup{public uint Version;public nint Callback;public int SuppressThread,SuppressCodecs;}
    [StructLayout(LayoutKind.Sequential)]struct WndClass{public uint Size,Style;public nint Proc;public int ClsExtra,WndExtra;public nint Instance,Icon,Cursor,Background,Menu,Name,SmallIcon;}
    [StructLayout(LayoutKind.Sequential)]struct Rect{public int L,T,R,B;}
    [StructLayout(LayoutKind.Sequential)]struct Pt{public int X,Y;}
    [StructLayout(LayoutKind.Sequential)]struct MinMax{public Pt Reserved,MaxSize,MaxPosition,MinTrack,MaxTrack;}
    [StructLayout(LayoutKind.Sequential)]struct Msg{public nint Hwnd;public uint Message;public nint WParam,LParam;public uint Time;public Pt Point;public uint Private;}
    [StructLayout(LayoutKind.Sequential)]struct ScrollInfo{public uint Size,Mask;public int Min,Max;public uint Page;public int Pos,TrackPos;}
    [StructLayout(LayoutKind.Sequential)]struct DrawItem{public uint Type,Id,ItemId,Action,State;public nint Hwnd,Dc;public Rect Rect;public nint Data;}
    [StructLayout(LayoutKind.Sequential)]struct DibInfo
    {
        public uint Size;public int Width,Height;public ushort Planes,BitCount;public uint Compression,SizeImage;public int XPels,YPels;public uint ColorsUsed,ImportantColors;
        internal static DibInfo TopDown(int w,int h)=>new(){Size=(uint)sizeof(DibInfo),Width=w,Height=-h,Planes=1,BitCount=32};
    }
    [DllImport("gdi32.dll")]static extern nint CreateDIBSection(nint dc,ref DibInfo info,uint usage,out nint bits,nint section,uint offset);
    [DllImport("gdi32.dll")]static extern bool GdiFlush();
    [DllImport("gdiplus.dll")]static extern int GdipCreateBitmapFromScan0(int width,int height,int stride,int format,nint scan,out nint image);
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
    [DllImport("gdi32.dll")]static extern int SaveDC(nint dc);
    [DllImport("gdi32.dll")]static extern bool RestoreDC(nint dc,int pos);
    [DllImport("gdi32.dll")]static extern int ExcludeClipRect(nint dc,int l,int t,int r,int b);
    [DllImport("gdi32.dll")]static extern nint CreateSolidBrush(uint c);
    [DllImport("gdi32.dll")]static extern nint CreatePen(int style,int width,uint color);
    [DllImport("gdi32.dll")]static extern bool DeleteObject(nint o);
    [DllImport("gdi32.dll")]static extern nint SelectObject(nint dc,nint o);
    [DllImport("gdi32.dll",CharSet=CharSet.Unicode)]static extern nint CreateFontW(int h,int w,int esc,int ori,int weight,uint italic,uint underline,uint strike,uint charset,uint outprec,uint clip,uint qual,uint pitch,string face);
    [DllImport("gdi32.dll")]static extern bool Ellipse(nint dc,int l,int t,int r,int b);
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