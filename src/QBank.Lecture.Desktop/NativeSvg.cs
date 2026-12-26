using System.Globalization;
using System.Windows;
using System.Windows.Media;
using System.Xml.Linq;
using System.Text.RegularExpressions;
using QBank.Rendering;
namespace QBank.Lecture;

// Only the safe geometric subset. Unsupported SVG constructs fail closed, allowing an explicit TeX/alt fallback.
public static class NativeSvg
{
    public static ImageSource? Parse(string source)
    {
        if(!SvgSafety.IsSafe(source))return null;
        try
        {
            var root=XDocument.Parse(source,LoadOptions.None).Root!;
            if(root.Descendants().Count()>4000)return null;
            var group=Build(root,Brushes.Black,null,1);
            var bounds=group.Bounds;
            var vb=Numbers(root.Attribute("viewBox")?.Value??"");
            if(vb.Length==4&&vb[2]>0&&vb[3]>0)
            {
                var viewport=new Rect(vb[0],vb[1],vb[2],vb[3]);
                var outer=new DrawingGroup{ClipGeometry=new RectangleGeometry(viewport)};
                outer.Children.Add(new GeometryDrawing(Brushes.Transparent,null,new RectangleGeometry(viewport)));
                outer.Children.Add(group);group=outer;
            }
            else if(bounds.IsEmpty||bounds.Width<=0||bounds.Height<=0)return null;
            var image=new DrawingImage(group);image.Freeze();return image;
        }
        catch{return null;}
    }
    private static DrawingGroup Build(XElement el,Brush? inheritedFill,Brush? inheritedStroke,double inheritedWidth)
    {
        foreach(var a in el.Attributes())
            if(a.Name.LocalName is "clip-path" or "mask" or "filter" or "style" or "stroke-dasharray" or "fill-rule" or "fill-opacity" or "stroke-opacity" or "display" or "visibility")throw new InvalidDataException("Unsupported SVG geometry");
        string name=el.Name.LocalName;
        Brush? fill=el.Attribute("fill") is { } f?Brush(f.Value):inheritedFill;
        Brush? stroke=el.Attribute("stroke") is { } s?Brush(s.Value):inheritedStroke;
        double width=el.Attribute("stroke-width") is { } sw?Number(sw.Value):inheritedWidth;
        var group=new DrawingGroup();
        if(el.Attribute("transform") is { } t)group.Transform=Transform(t.Value);
        if(el.Attribute("opacity") is { } o)group.Opacity=Math.Clamp(Number(o.Value),0,1);
        if(name is "svg" or "g"){foreach(var child in el.Elements())group.Children.Add(Build(child,fill,stroke,width));return group;}
        double N(string s,double d=0)=>el.Attribute(s) is { } a?Number(a.Value):d;
        Geometry geometry=name switch
        {
            "path"=>Geometry.Parse(el.Attribute("d")?.Value??throw new InvalidDataException()),
            "rect"=>new RectangleGeometry(new Rect(N("x"),N("y"),N("width"),N("height"))),
            "line"=>new LineGeometry(new(N("x1"),N("y1")),new(N("x2"),N("y2"))),
            "circle"=>new EllipseGeometry(new Point(N("cx"),N("cy")),N("r"),N("r")),
            "ellipse"=>new EllipseGeometry(new Point(N("cx"),N("cy")),N("rx"),N("ry")),
            "polyline" or "polygon"=>Poly(el.Attribute("points")?.Value??"",name=="polygon"),
            _=>throw new InvalidDataException("Unsupported SVG geometry")
        };
        var pen=stroke is not null&&width>0?new Pen(stroke,width):null;
        group.Children.Add(new GeometryDrawing(name=="line"?null:fill,pen,geometry));return group;
    }
    private static StreamGeometry Poly(string values,bool closed)
    {
        var a=Numbers(values);if(a.Length<4||a.Length%2!=0)throw new InvalidDataException();
        var geo=new StreamGeometry();using(var c=geo.Open()){c.BeginFigure(new Point(a[0],a[1]),closed,closed);c.PolyLineTo(Enumerable.Range(1,a.Length/2-1).Select(i=>new Point(a[i*2],a[i*2+1])).ToArray(),true,false);}return geo;
    }
    private static double Number(string s)
    {if(!double.TryParse(s.Trim(),NumberStyles.Float,CultureInfo.InvariantCulture,out var n)||!double.IsFinite(n)||Math.Abs(n)>1e7)throw new InvalidDataException();return n;}
    private static double[] Numbers(string s)=>Regex.Split(s.Trim(),@"[\s,]+").Where(x=>x.Length>0).Select(Number).ToArray();
    private static Brush? Brush(string value)
    {
        if(value=="none")return null;if(value=="currentColor")return Brushes.Black;
        if(value.StartsWith("rgb(",StringComparison.Ordinal)&&value.EndsWith(')'))
        {
            var a=Numbers(value[4..^1]);if(a.Length!=3||a.Any(n=>n<0||n>255))throw new InvalidDataException();
            return new SolidColorBrush(Color.FromRgb((byte)a[0],(byte)a[1],(byte)a[2]));
        }
        return new SolidColorBrush((Color)ColorConverter.ConvertFromString(value));
    }
    private static Transform Transform(string value)
    {
        var group=new TransformGroup();var matches=Regex.Matches(value,@"([a-zA-Z]+)\s*\(([^)]*)\)");
        if(Regex.Replace(value,@"([a-zA-Z]+)\s*\(([^)]*)\)","").Trim().Trim(',').Length!=0)throw new InvalidDataException();
        foreach(Match m in matches.Cast<Match>().Reverse())
        {
            var a=Numbers(m.Groups[2].Value);
            Transform x=m.Groups[1].Value switch
            {
                "matrix" when a.Length==6 => new MatrixTransform(a[0],a[1],a[2],a[3],a[4],a[5]),
                "translate" when a.Length is 1 or 2 =>new TranslateTransform(a[0],a.Length==2?a[1]:0),
                "scale" when a.Length is 1 or 2 =>new ScaleTransform(a[0],a.Length==2?a[1]:a[0]),
                "rotate" when a.Length==1=>new RotateTransform(a[0]),
                "rotate" when a.Length==3=>new RotateTransform(a[0],a[1],a[2]),
                _=>throw new InvalidDataException()
            };
            group.Children.Add(x);
        }
        return group;
    }
}
