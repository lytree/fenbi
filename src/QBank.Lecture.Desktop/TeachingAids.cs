using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace QBank.Lecture;

public enum TeachingAidMode { None, Spotlight, Laser, Magnifier, Curtain, RegionCapture }

/// <summary>Ephemeral, native classroom presentation layer. No annotation document is read or written.</summary>
public sealed class TeachingAidLayer : FrameworkElement
{
    private readonly FrameworkElement source;
    private readonly DispatcherTimer fade = new() { Interval = TimeSpan.FromMilliseconds(40) };
    private readonly List<(Point Point, long At, int Gesture)> trail = [];
    private Point pointer;
    private bool visible, dragging;
    private int? touch;
    private int gesture;
    private double radius = 140, factor = 2, reveal = .4;
    private TeachingAidMode mode;
    private Point? regionStart;
    private Rect captureBounds=Rect.Empty;
    internal Rect SelectedRegion => regionStart is Point start ? RegionGeometry(captureBounds,start,pointer) : Rect.Empty;
    public event Action<Rect>? RegionReady;
    public void SetCaptureBounds(Rect bounds){captureBounds=bounds;regionStart=null;InvalidateVisual();}
    internal static Rect RegionGeometry(Rect bounds,Point a,Point b)
    {
        if(bounds.IsEmpty)return Rect.Empty;
        return new Rect(new Point(Math.Clamp(a.X,bounds.Left,bounds.Right),Math.Clamp(a.Y,bounds.Top,bounds.Bottom)),new Point(Math.Clamp(b.X,bounds.Left,bounds.Right),Math.Clamp(b.Y,bounds.Top,bounds.Bottom)));
    }
    internal void BeginRegion(Point p){if(mode!=TeachingAidMode.RegionCapture||captureBounds.IsEmpty)return;regionStart=p;MovePointer(p,true);}
    internal void CompleteRegion(Point p){if(mode!=TeachingAidMode.RegionCapture||regionStart is null)return;MovePointer(p,true);var r=SelectedRegion;regionStart=null;InvalidateVisual();if(!r.IsEmpty&&r.Width>=8&&r.Height>=8)RegionReady?.Invoke(r);}
    private void CancelRegion(){if(mode==TeachingAidMode.RegionCapture){regionStart=null;InvalidateVisual();}}

    public TeachingAidLayer(FrameworkElement content)
    {
        source = content;
        ClipToBounds = true;
        IsHitTestVisible = false;
        Focusable = false;
        fade.Tick += (_, _) => { PruneTrail(); InvalidateVisual(); if (trail.Count == 0) fade.Stop(); };
        Unloaded += (_, _) => Close();
    }
    public TeachingAidMode Mode => mode;
    public double Radius { get => radius; set { radius = Math.Clamp(value, 60, 300); InvalidateVisual(); } }
    public double Magnification { get => factor; set { factor = Math.Clamp(value, 1.5, 3); InvalidateVisual(); } }
    public double Reveal { get => reveal; set { var next=Math.Clamp(value,0,1); if(Math.Abs(next-reveal)<1e-8)return; reveal=next; InvalidateVisual(); RevealChanged?.Invoke(reveal); } }
    public event Action<double>? RevealChanged;
    internal int TrailCount => trail.Count;

    public void Open(TeachingAidMode value)
    {
        Close();
        mode = value;
        IsHitTestVisible = value != TeachingAidMode.None;
        Cursor = value == TeachingAidMode.Curtain ? Cursors.SizeNS : Cursors.Cross;
        pointer = new(Math.Max(0, ActualWidth / 2), Math.Max(0, ActualHeight / 2));
        visible = value == TeachingAidMode.Spotlight;
        InvalidateVisual();
    }

    public void Close()
    {
        mode = TeachingAidMode.None;
        IsHitTestVisible = false;
        visible = dragging = false; regionStart=null; captureBounds=Rect.Empty;
        fade.Stop();
        trail.Clear();
        if (IsMouseCaptured) ReleaseMouseCapture();
        if (IsStylusCaptured) ReleaseStylusCapture();
        if (touch is not null) ReleaseAllTouchCaptures();
        touch = null;
        InvalidateVisual();
    }

    internal void MovePointer(Point p, bool pressed)
    {
        if (mode == TeachingAidMode.None || ActualWidth <= 0 || ActualHeight <= 0) return;
        pointer = new(Math.Clamp(p.X, 0, ActualWidth), Math.Clamp(p.Y, 0, ActualHeight));
        visible = true;
        if (mode == TeachingAidMode.Curtain && pressed) Reveal = pointer.Y / ActualHeight;
        if (mode == TeachingAidMode.Laser && pressed)
        {
            var now = Stopwatch.GetTimestamp();
            PruneTrail();
            if (trail.Count == 0 || trail[^1].Gesture!=gesture || (trail[^1].Point - pointer).Length > 1.5)
            {
                trail.Add((pointer, now, gesture));
                if (trail.Count > 100) trail.RemoveAt(0);
            }
            if (!fade.IsEnabled) fade.Start();
        }
        InvalidateVisual();
    }
    private void PruneTrail()
    {
        var now = Stopwatch.GetTimestamp();
        trail.RemoveAll(p => Stopwatch.GetElapsedTime(p.At, now).TotalMilliseconds >= 850);
    }

    protected override void OnRender(DrawingContext dc)
    {
        base.OnRender(dc);
        if (mode == TeachingAidMode.None || ActualWidth <= 0 || ActualHeight <= 0) return;
        var area = new Rect(0, 0, ActualWidth, ActualHeight);
        dc.DrawRectangle(Brushes.Transparent, null, area);
        double r = Math.Max(1, Math.Min(radius, Math.Min(ActualWidth, ActualHeight) / 2));
        var center = new Point(Math.Clamp(pointer.X, 0, ActualWidth), Math.Clamp(pointer.Y, 0, ActualHeight));
        if (mode == TeachingAidMode.RegionCapture)
        {
            var selected=SelectedRegion;
            var shade=new RectangleGeometry(area);
            if(selected.IsEmpty||selected.Width<=0||selected.Height<=0)dc.DrawGeometry(new SolidColorBrush(Color.FromArgb(105,0,0,0)),null,shade);
            else dc.DrawGeometry(new SolidColorBrush(Color.FromArgb(145,0,0,0)),null,new CombinedGeometry(GeometryCombineMode.Exclude,shade,new RectangleGeometry(selected)));
            if(!captureBounds.IsEmpty)dc.DrawRectangle(null,new Pen(Brushes.Gainsboro,1),captureBounds);
            if(!selected.IsEmpty&&selected.Width>0&&selected.Height>0)dc.DrawRectangle(null,new Pen(Brushes.White,2),selected);
        }
        else if (mode == TeachingAidMode.Spotlight)
        {
            if (!visible) center = new(ActualWidth / 2, ActualHeight / 2);
            var hole = new EllipseGeometry(center, r, r);
            dc.DrawGeometry(new SolidColorBrush(Color.FromArgb(205, 0, 0, 0)), null,
                new CombinedGeometry(GeometryCombineMode.Exclude, new RectangleGeometry(area), hole));
            dc.DrawGeometry(null, new Pen(Brushes.White, 2), hole);
        }
        else if (mode == TeachingAidMode.Curtain)
        {
            var y = Math.Clamp(ActualHeight * reveal, 0, ActualHeight);
            if (y < ActualHeight)
            {
                dc.DrawRectangle(new SolidColorBrush(Color.FromRgb(34, 35, 43)), null, new Rect(0, y, ActualWidth, ActualHeight - y));
                dc.DrawLine(new Pen(Brushes.Gainsboro, 3), new(0, y), new(ActualWidth, y));
            }
            var handleY = Math.Clamp(y, 9, Math.Max(9, ActualHeight - 9));
            dc.DrawRoundedRectangle(Brushes.Gainsboro, null, new Rect(Math.Max(0, area.Width / 2 - 35), handleY - 5, Math.Min(70, area.Width), 10), 5, 5);
        }
        else if (mode == TeachingAidMode.Laser)
        {
            var now = Stopwatch.GetTimestamp();
            for (int i = 1; i < trail.Count; i++)
            {
                var a = trail[i - 1]; var b = trail[i];
                var age = Stopwatch.GetElapsedTime(a.At, now).TotalMilliseconds;
                if (age >= 850 || a.Gesture!=b.Gesture) continue;
                var glow = new SolidColorBrush(Color.FromArgb((byte)(190 * (1 - age / 850)), 255, 55, 60));
                dc.DrawLine(new Pen(glow, 5) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round }, a.Point, b.Point);
            }
            if (visible)
            {
                dc.DrawEllipse(new SolidColorBrush(Color.FromArgb(80, 255, 35, 40)), null, center, 14, 14);
                dc.DrawEllipse(Brushes.Red, new Pen(Brushes.White, 1), center, 5, 5);
            }
        }
        else if (mode == TeachingAidMode.Magnifier && visible && source.ActualWidth > 0 && source.ActualHeight > 0)
        {
            var lens = LensGeometry(area.Size, center, r, factor);
            var brush = new VisualBrush(source)
            {
                ViewboxUnits = BrushMappingMode.Absolute, Viewbox = lens.Sample,
                ViewportUnits = BrushMappingMode.Absolute, Viewport = new Rect(0, 0, lens.Lens.Width, lens.Lens.Height),
                Stretch = Stretch.Fill, TileMode = TileMode.None
            };
            var ellipse = new EllipseGeometry(lens.Lens);
            dc.PushClip(ellipse);
            dc.DrawRectangle(Brushes.White, null, lens.Lens);
            dc.DrawRectangle(brush, null, lens.Lens);
            dc.Pop();
            dc.DrawGeometry(null, new Pen(Brushes.White, 4), ellipse);
            dc.DrawGeometry(null, new Pen(Brushes.DimGray, 1), ellipse);
        }
    }

    internal static (Rect Lens, Rect Sample) LensGeometry(Size area, Point position, double radius, double factor)
    {
        var d = Math.Max(1, Math.Min(radius * 2, Math.Min(area.Width, area.Height)));
        var lens = new Rect(Math.Clamp(position.X - d / 2, 0, Math.Max(0, area.Width - d)),
            Math.Clamp(position.Y - d / 2, 0, Math.Max(0, area.Height - d)), d, d);
        var sample = d / Math.Clamp(factor, 1.5, 3);
        return (lens, new Rect(Math.Clamp(position.X - sample / 2, 0, Math.Max(0, area.Width - sample)),
            Math.Clamp(position.Y - sample / 2, 0, Math.Max(0, area.Height - sample)), sample, sample));
    }

    protected override void OnMouseDown(MouseButtonEventArgs e)
    {
        if (e.StylusDevice is not null || e.ChangedButton != MouseButton.Left) return;
        dragging = true; gesture++; if(mode==TeachingAidMode.RegionCapture)BeginRegion(e.GetPosition(this));else MovePointer(e.GetPosition(this), true); CaptureMouse(); e.Handled = true;
    }
    protected override void OnMouseMove(MouseEventArgs e)
    { if (e.StylusDevice is null) { MovePointer(e.GetPosition(this), dragging); e.Handled = true; } }
    protected override void OnMouseUp(MouseButtonEventArgs e)
    {
        if (e.StylusDevice is not null || !dragging) return;
        var p=e.GetPosition(this); MovePointer(p,true); dragging=false; if(mode==TeachingAidMode.RegionCapture)CompleteRegion(p); ReleaseMouseCapture(); e.Handled=true;
    }
    protected override void OnMouseLeave(MouseEventArgs e)
    { if (mode == TeachingAidMode.Laser && !dragging) { visible = false; InvalidateVisual(); } }
    protected override void OnLostMouseCapture(MouseEventArgs e) {dragging=false;CancelRegion();}
    protected override void OnStylusDown(StylusDownEventArgs e)
    {
        if (e.StylusDevice.TabletDevice.Type != TabletDeviceType.Stylus) return;
        dragging = true; gesture++; if(mode==TeachingAidMode.RegionCapture)BeginRegion(e.GetPosition(this));else MovePointer(e.GetPosition(this), true); CaptureStylus(); e.Handled = true;
    }
    protected override void OnStylusMove(StylusEventArgs e)
    {
        if (e.StylusDevice.TabletDevice.Type != TabletDeviceType.Stylus) return;
        MovePointer(e.GetPosition(this), dragging); e.Handled = true;
    }
    protected override void OnStylusUp(StylusEventArgs e)
    {
        if (!dragging || e.StylusDevice.TabletDevice.Type != TabletDeviceType.Stylus) return;
        var p=e.GetPosition(this);MovePointer(p,true);dragging=false;if(mode==TeachingAidMode.RegionCapture)CompleteRegion(p);ReleaseStylusCapture();e.Handled=true;
    }
    protected override void OnLostStylusCapture(StylusEventArgs e) {dragging=false;CancelRegion();}
    protected override void OnTouchDown(TouchEventArgs e)
    {
        if (touch is not null) { e.Handled = true; return; }
        touch = e.TouchDevice.Id; gesture++; if(mode==TeachingAidMode.RegionCapture)BeginRegion(e.GetTouchPoint(this).Position);else MovePointer(e.GetTouchPoint(this).Position, true); CaptureTouch(e.TouchDevice); e.Handled = true;
    }
    protected override void OnTouchMove(TouchEventArgs e)
    { if (touch == e.TouchDevice.Id) { MovePointer(e.GetTouchPoint(this).Position, true); e.Handled = true; } }
    protected override void OnTouchUp(TouchEventArgs e)
    {
        if (touch != e.TouchDevice.Id) return;
        var p=e.GetTouchPoint(this).Position;MovePointer(p,true);touch=null;if(mode==TeachingAidMode.RegionCapture)CompleteRegion(p);ReleaseTouchCapture(e.TouchDevice);e.Handled=true;
        if (mode == TeachingAidMode.Laser) { visible = false; InvalidateVisual(); }
    }
    protected override void OnLostTouchCapture(TouchEventArgs e) { if (touch == e.TouchDevice.Id) {touch=null;CancelRegion();} }
    protected override void OnMouseWheel(MouseWheelEventArgs e) { e.Handled = true; }
}

/// <summary>Presentation-only countdown based on elapsed monotonic time (not UI timer tick count).</summary>
public sealed class TeachingCountdown(Func<TimeSpan>? clock = null)
{
    private readonly Func<TimeSpan> now = clock ?? (() => TimeSpan.FromSeconds(Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency));
    private TimeSpan end, remaining = TimeSpan.FromMinutes(5);
    public TimeSpan Duration { get; private set; } = TimeSpan.FromMinutes(5);
    public bool Running { get; private set; }
    public TimeSpan Remaining
    {
        get
        {
            if (!Running) return remaining;
            var left = end - now();
            if (left > TimeSpan.Zero) return left;
            Running = false; remaining = TimeSpan.Zero; return remaining;
        }
    }
    public string Display
    {
        get { var seconds = (int)Math.Ceiling(Remaining.TotalSeconds); return string.Format(CultureInfo.InvariantCulture, "{0:00}:{1:00}", seconds / 60, seconds % 60); }
    }
    public void Reset(int seconds)
    {
        Duration = TimeSpan.FromSeconds(Math.Clamp(seconds, 1, 7200));
        remaining = Duration; Running = false;
    }
    public void Reset() => Reset((int)Duration.TotalSeconds);
    public void Toggle()
    {
        var left = Remaining;
        if (Running) { remaining = left; Running = false; }
        else { remaining = left > TimeSpan.Zero ? left : Duration; end = now() + remaining; Running = true; }
    }
    public void Pause()
    { if (Running) { remaining = Remaining; Running = false; } }
}

public static class NativePngExport
{
    public static BitmapSource Render(FrameworkElement source, double width, double height)
    {
        if (!double.IsFinite(width) || !double.IsFinite(height) || width <= 0 || height <= 0
            || source.ActualWidth <= 0 || source.ActualHeight <= 0)
            throw new InvalidOperationException("当前内容尚未完成布局");
        // Limit allocations while preserving aspect ratio for exceptionally long material pages.
        var scale = Math.Min(1, Math.Min(8192 / Math.Max(width, height), Math.Sqrt(12_000_000 / (width * height))));
        int w = Math.Max(1, (int)Math.Round(width * scale)), h = Math.Max(1, (int)Math.Round(height * scale));
        var layers = Inks(source).Where(i=>!i.SuppressSelection).ToArray();
        try
        {
            foreach(var ink in layers){ink.SuppressSelection=true;ink.InvalidateVisual();}
            source.UpdateLayout();
            var drawing = new DrawingVisual();
            using (var dc = drawing.RenderOpen())
            {
                dc.DrawRectangle(Brushes.White, null, new Rect(0, 0, w, h));
                dc.DrawRectangle(new VisualBrush(source) { Stretch = Stretch.Fill }, null, new Rect(0, 0, w, h));
            }
            var bitmap = new RenderTargetBitmap(w, h, 96, 96, PixelFormats.Pbgra32);
            bitmap.Render(drawing); bitmap.Freeze(); return bitmap;
        }
        finally
        {
            foreach(var ink in layers){ink.SuppressSelection=false;ink.InvalidateVisual();}
        }
    }
    public static BitmapSource RenderRegion(FrameworkElement source, Rect region)
    {
        if(region.IsEmpty || !double.IsFinite(region.X) || !double.IsFinite(region.Y) ||
            !double.IsFinite(region.Width) || !double.IsFinite(region.Height))
            throw new ArgumentException("无效选区");
        region.Intersect(new Rect(0,0,source.ActualWidth,source.ActualHeight));
        if(region.IsEmpty || region.Width<1 || region.Height<1)throw new ArgumentException("选区不在当前内容中");
        var scale=Math.Min(1,Math.Min(8192/Math.Max(region.Width,region.Height),Math.Sqrt(12_000_000/(region.Width*region.Height))));
        int w=Math.Max(1,(int)Math.Round(region.Width*scale)),h=Math.Max(1,(int)Math.Round(region.Height*scale));
        var layers=Inks(source).Where(i=>!i.SuppressSelection).ToArray();
        try
        {
            foreach(var ink in layers){ink.SuppressSelection=true;ink.InvalidateVisual();}
            source.UpdateLayout();
            var drawing=new DrawingVisual();
            using(var dc=drawing.RenderOpen())
            {
                var dst=new Rect(0,0,w,h);
                dc.DrawRectangle(Brushes.White,null,dst);
                dc.DrawRectangle(new VisualBrush(source){ViewboxUnits=BrushMappingMode.Absolute,Viewbox=region,
                    ViewportUnits=BrushMappingMode.Absolute,Viewport=dst,Stretch=Stretch.Fill,TileMode=TileMode.None},null,dst);
            }
            var bitmap=new RenderTargetBitmap(w,h,96,96,PixelFormats.Pbgra32);
            bitmap.Render(drawing);bitmap.Freeze();return bitmap;
        }
        finally{foreach(var ink in layers){ink.SuppressSelection=false;ink.InvalidateVisual();}}
    }
    public static void SaveBitmap(BitmapSource bitmap,string file)
    {
        var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream=File.Create(file);encoder.Save(stream);
    }
    private static IEnumerable<InkSurface> Inks(DependencyObject visual)
    {
        if(visual is InkSurface ink)yield return ink;
        for(int i=0;i<VisualTreeHelper.GetChildrenCount(visual);i++)
            foreach(var nested in Inks(VisualTreeHelper.GetChild(visual,i)))yield return nested;
    }    public static void Save(FrameworkElement source, double width, double height, string file)
    {
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(Render(source, width, height)));
        using var stream = File.Create(file); encoder.Save(stream);
    }
}