using System.Runtime.InteropServices;
using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Interop;
using System.Windows.Media;

namespace QBank.Lecture;

/// <summary>A Windows display in the desktop coordinate space. No desktop content is captured.</summary>
internal sealed record LectureDisplay(string Device, Rect Bounds, bool Primary)
{
    public override string ToString() => $"{Device.Replace(@"\\.\","")}  ·  {Bounds.Width:0}×{Bounds.Height:0}"+(Primary?"  ·  主屏":"");
}

internal static class LectureDisplays
{
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left,Top,Right,Bottom; }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    private struct MonitorInfo
    {
        public int Size;public NativeRect Monitor,Work;public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)]public string Device;
    }
    private delegate bool EnumMonitor(IntPtr monitor,IntPtr dc,ref NativeRect rect,IntPtr data);
    [DllImport("user32.dll")]private static extern bool EnumDisplayMonitors(IntPtr dc,IntPtr clip,EnumMonitor callback,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]private static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
    [DllImport("user32.dll")]private static extern IntPtr MonitorFromWindow(IntPtr hwnd,uint flags);
    [DllImport("user32.dll")]private static extern bool GetWindowRect(IntPtr hwnd,out NativeRect rect);
    [DllImport("user32.dll",SetLastError=true)]private static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int cx,int cy,uint flags);
    private static LectureDisplay? Read(IntPtr monitor)
    {
        var info=new MonitorInfo{Size=Marshal.SizeOf<MonitorInfo>(),Device=""};
        if(monitor==IntPtr.Zero||!GetMonitorInfo(monitor,ref info))return null;
        var r=info.Monitor;if(r.Right<=r.Left||r.Bottom<=r.Top)return null;
        return new(info.Device,new Rect(r.Left,r.Top,r.Right-r.Left,r.Bottom-r.Top),(info.Flags&1)!=0);
    }
    public static LectureDisplay[] List()
    {
        var displays=new List<LectureDisplay>();
        EnumMonitor callback=(IntPtr monitor,IntPtr dc,ref NativeRect rect,IntPtr data)=>{
            if(Read(monitor) is { } d)displays.Add(d);return true;};
        if(!EnumDisplayMonitors(IntPtr.Zero,IntPtr.Zero,callback,IntPtr.Zero))return [];
        return displays.OrderByDescending(d=>d.Primary).ThenBy(d=>d.Bounds.Left).ThenBy(d=>d.Bounds.Top).ToArray();
    }
    public static string? Current(Window window)
    {
        var handle=new WindowInteropHelper(window).Handle;
        return handle==IntPtr.Zero?List().FirstOrDefault(d=>d.Primary)?.Device:Read(MonitorFromWindow(handle,2))?.Device;
    }
    public static LectureDisplay[] Other(Window owner) => Others(List(),Current(owner));
    internal static LectureDisplay[] Others(IEnumerable<LectureDisplay> displays,string? current)
        => string.IsNullOrWhiteSpace(current)?[]:displays.Where(d=>!string.Equals(d.Device,current,StringComparison.OrdinalIgnoreCase)).ToArray();
    public static bool Place(Window window,LectureDisplay target)
    {
        if(List().FirstOrDefault(d=>string.Equals(d.Device,target.Device,StringComparison.OrdinalIgnoreCase)) is not { } live)return false;
        var handle=new WindowInteropHelper(window).Handle;
        if(handle==IntPtr.Zero)return false;
        var r=live.Bounds;
        // A DPI transition can resize the HWND during the first move. Keep output empty
        // until its native rectangle is confirmed on the selected display.
        for(int attempt=0;attempt<2;attempt++)
        {
            if(!SetWindowPos(handle,IntPtr.Zero,(int)r.Left,(int)r.Top,(int)r.Width,(int)r.Height,0x0010|0x0004))return false;
            if(Matches(window,live))return true;
        }
        return false;
    }
    internal static bool Matches(Window window,LectureDisplay target)
    {
        var handle=new WindowInteropHelper(window).Handle;
        if(handle==IntPtr.Zero||!GetWindowRect(handle,out var actual)||actual.Right<=actual.Left||actual.Bottom<=actual.Top)return false;
        return new Rect(actual.Left,actual.Top,actual.Right-actual.Left,actual.Bottom-actual.Top)==target.Bounds
            &&string.Equals(Current(window),target.Device,StringComparison.OrdinalIgnoreCase);
    }
}

/// <summary>Only an explicitly selected lecture visual and optional safe classroom overlay are projected.</summary>
internal sealed record ProjectionFrame(FrameworkElement Source,Rect Crop,FrameworkElement? Overlay=null,Rect OverlayCrop=default,string? TimerCaption=null);

internal sealed class LectureProjectionSurface : FrameworkElement
{
    private ProjectionFrame? frame;
    internal ProjectionFrame? Frame=>frame;
    public LectureProjectionSurface(){Focusable=false;IsHitTestVisible=false;ClipToBounds=true;AutomationProperties.SetName(this,"只读授课演示画面");}
    public void Present(ProjectionFrame? value)
    {
        if(Equals(frame,value))return;
        frame=value;InvalidateVisual();
    }
    internal static Rect Fit(Size available,Size content)
    {
        if(available.Width<=0||available.Height<=0||content.Width<=0||content.Height<=0)return Rect.Empty;
        var scale=Math.Min(available.Width/content.Width,available.Height/content.Height);
        var w=content.Width*scale;var h=content.Height*scale;
        return new Rect((available.Width-w)/2,(available.Height-h)/2,w,h);
    }
    protected override void OnRender(DrawingContext dc)
    {
        base.OnRender(dc);
        if(ActualWidth<=0||ActualHeight<=0)return;
        dc.DrawRectangle(Brushes.Black,null,new Rect(0,0,ActualWidth,ActualHeight));
        if(frame is not { } f||f.Crop.IsEmpty||f.Crop.Width<=0||f.Crop.Height<=0||f.Source.ActualWidth<=0||f.Source.ActualHeight<=0)return;
        var target=Fit(new Size(ActualWidth,ActualHeight),f.Crop.Size);if(target.IsEmpty)return;
        dc.PushClip(new RectangleGeometry(target));
        dc.DrawRectangle(Brushes.White,null,target);
        DrawVisual(dc,f.Source,f.Crop,target);
        if(f.Overlay!=null&&!f.OverlayCrop.IsEmpty&&f.OverlayCrop.Width>0&&f.OverlayCrop.Height>0)
            DrawVisual(dc,f.Overlay,f.OverlayCrop,target);
        dc.Pop();
        if(!string.IsNullOrEmpty(f.TimerCaption))
        {
            var text=new FormattedText(f.TimerCaption,CultureInfo.InvariantCulture,FlowDirection.LeftToRight,
                new Typeface("Microsoft YaHei UI"),Math.Clamp(ActualWidth/45,18,42),Brushes.White,VisualTreeHelper.GetDpi(this).PixelsPerDip);
            var pad=12d;var x=Math.Max(0,ActualWidth-text.Width-pad*3);
            var badge=new Rect(x,pad,text.Width+pad*2,text.Height+pad);
            dc.DrawRoundedRectangle(new SolidColorBrush(Color.FromArgb(225,0,0,0)),null,badge,6,6);
            dc.DrawText(text,new Point(x+pad,pad+pad/2));
        }
    }
    private static void DrawVisual(DrawingContext dc,FrameworkElement source,Rect crop,Rect target)
    {
        var brush=new VisualBrush(source){ViewboxUnits=BrushMappingMode.Absolute,Viewbox=crop,
            ViewportUnits=BrushMappingMode.RelativeToBoundingBox,Viewport=new Rect(0,0,1,1),Stretch=Stretch.Fill,TileMode=TileMode.None};
        dc.DrawRectangle(brush,null,target);
    }
}

internal sealed class LectureProjectionWindow : Window
{
    public LectureProjectionSurface Surface { get; }=new();
    public LectureDisplay? Target {get;}
    public bool Preview=>Target is null;
    private HwndSource? hwndSource;
    private bool placed,displayClosing;
    internal bool DisplayClosing=>displayClosing;
    public LectureProjectionWindow(LectureDisplay? target)
    {
        Target=target;Title=target is null?"Fenbi · 副屏窗口预览":"Fenbi · 副屏授课";
        WindowStyle=target is null?WindowStyle.ToolWindow:WindowStyle.None;
        ResizeMode=target is null?ResizeMode.CanResize:ResizeMode.NoResize;
        WindowStartupLocation=target is null?WindowStartupLocation.CenterOwner:WindowStartupLocation.Manual;
        ShowInTaskbar=false;ShowActivated=false;Background=Brushes.Black;Content=Surface;
        Width=900;Height=550;MinWidth=200;MinHeight=120;
        if(target is not null){Left=target.Bounds.Left;Top=target.Bounds.Top;Width=target.Bounds.Width;Height=target.Bounds.Height;}
        PreviewKeyDown+=(_,e)=>{if(e.Key==System.Windows.Input.Key.Escape){e.Handled=true;Close();}};
        SourceInitialized+=(_,_)=>{
            if(Target is not null){hwndSource=HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);hwndSource?.AddHook(DisplayMessage);}
        };
        LocationChanged+=(_,_)=>ValidatePlacement();
        SizeChanged+=(_,_)=>ValidatePlacement();
        Closed+=(_,_)=>{Surface.Present(null);hwndSource?.RemoveHook(DisplayMessage);hwndSource=null;};
    }
    private void ValidatePlacement()
    {
        if(placed&&Target is not null&&!LectureDisplays.Matches(this,Target))InvalidateDisplay();
    }
    private IntPtr DisplayMessage(IntPtr hwnd,int msg,IntPtr wParam,IntPtr lParam,ref bool handled)
    {
        if(placed&&(msg==0x007E||msg==0x02E0)){InvalidateDisplay();} // WM_DISPLAYCHANGE / WM_DPICHANGED: do not reroute output.
        return IntPtr.Zero;
    }
    internal void InvalidateDisplay()
    {
        if(displayClosing)return;
        displayClosing=true;Surface.Present(null);
        _=Dispatcher.InvokeAsync(()=>{if(IsVisible)Close();});

    }
    public bool Open(Window owner)
    {
        if(Target is not null&&(LectureDisplays.Other(owner).All(x=>!string.Equals(x.Device,Target.Device,StringComparison.OrdinalIgnoreCase)||x.Bounds!=Target.Bounds)))return false;
        if(Preview)Owner=owner; // Fullscreen projection stays black rather than minimizing with the teacher window.
        Show();
        if(Target is not null&&!LectureDisplays.Place(this,Target)){Close();return false;}
        placed=true;return true;
    }
}
