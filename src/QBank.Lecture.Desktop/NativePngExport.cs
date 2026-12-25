using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
namespace QBank.Lecture;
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
    public static BitmapSource RenderRegion(FrameworkElement source, Rect region)
    {
        if(region.IsEmpty || !double.IsFinite(region.X) || !double.IsFinite(region.Y) ||
            !double.IsFinite(region.Width) || !double.IsFinite(region.Height))
            throw new ArgumentException("无效选区");
        region.Intersect(new Rect(0,0,source.ActualWidth,source.ActualHeight));
        if(region.IsEmpty || region.Width<1 || region.Height<1)throw new ArgumentException("选区不在当前内容中");
        var scale=Math.Min(1,Math.Min(8192/Math.Max(region.Width,region.Height),Math.Sqrt(12_000_000/(region.Width*region.Height))));
        int w=Math.Max(1,(int)Math.Round(region.Width*scale)),h=Math.Max(1,(int)Math.Round(region.Height*scale));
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
    public static void SaveBitmap(BitmapSource bitmap,string file)
    {
        var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream=File.Create(file);encoder.Save(stream);
    }
    public static void Save(FrameworkElement source, double width, double height, string file)
    {
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(Render(source, width, height)));
        using var stream = File.Create(file); encoder.Save(stream);
    }
}