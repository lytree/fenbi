using System.Globalization;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
namespace QBank.Lecture;

public enum InkTool { Browse, Pen, Highlighter, Eraser, Text, Line, Arrow, Rectangle, Ellipse, Triangle, Diamond, Select }
public sealed class InkSurface:FrameworkElement
{
    public PageState State {get;private set;}
    public bool Board {get;}
    public InkTool Tool {get;private set;}
    public string InkColor {get;set;}="#7C3AED";
    public double InkWidth {get;set;}=3;
    public event Action? Edited;
    public Func<Point,string?>? TextRequested;
    private InkStroke? current;
    private string? device;
    private int touchId;
    private bool changed;
    private Point first;
    private string? selectedId;
    private List<double[]>? selectionStart;
    private InkStroke? Selected => State.Doc.Strokes.FirstOrDefault(s=>s.Id==selectedId);
    internal string? SelectedStrokeId=>Selected?.Id;
    internal bool SuppressSelection{get;set;}
    public InkSurface(PageState state,bool board)
    {
        State=state;Board=board;Width=Contract.Width;Height=state.Height;
        ClipToBounds=true;Focusable=true;IsHitTestVisible=false;
        SetTool(InkTool.Browse);
        LostMouseCapture+=(_,_)=>{if(device=="mouse")Finish();};
        LostStylusCapture+=(_,_)=>{if(device=="pen")Finish();};
        LostTouchCapture+=(_,e)=>{if(device=="touch"&&e.TouchDevice.Id==touchId)Finish();};
    }
    public void SetState(PageState p){if(device is not null)Finish();State=p;selectedId=null;selectionStart=null;InvalidateVisual();}
    public void SetTool(InkTool t)
    {
        if(device is not null)Finish();Tool=t;if(t!=InkTool.Select){selectedId=null;selectionStart=null;}
        IsHitTestVisible=t!=InkTool.Browse&&!State.Conflict;
        Cursor=t==InkTool.Text?Cursors.IBeam:t==InkTool.Browse?Cursors.Arrow:t==InkTool.Select?Cursors.SizeAll:Cursors.Cross;
        InvalidateVisual();
    }
    public void Refresh()=>InvalidateVisual();
    private static SolidColorBrush ColorOf(string color)
    {try{return new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));}catch{return Brushes.Black;}}
    protected override void OnRender(DrawingContext dc)
    {
        base.OnRender(dc);double w=ActualWidth,h=ActualHeight;
        if(w<=0||h<=0)return;
        dc.DrawRectangle(Board?Brushes.White:Brushes.Transparent,null,new Rect(0,0,w,h));
        if(Board)
        {
            var grid=new Pen(new SolidColorBrush(Color.FromRgb(224,228,235)),.8);
            switch(State.Doc.BoardBackground)
            {
              case "grid":case "lines":
                for(double y=24;y<h;y+=24)dc.DrawLine(grid,new(0,y),new(w,y));
                if(State.Doc.BoardBackground=="grid")for(double x=24;x<w;x+=24)dc.DrawLine(grid,new(x,0),new(x,h));
                break;
              case "dots":for(double x=24;x<w;x+=24)for(double y=24;y<h;y+=24)dc.DrawEllipse(grid.Brush,null,new(x,y),1,1);break;
            }
        }
        foreach(var s in State.Doc.Strokes)
        {
            if(s.Points.Count==0)continue;
            var brush=ColorOf(s.Color);var pen=new Pen(brush,s.Width*(s.Tool=="highlighter"?2.4:1)){StartLineCap=PenLineCap.Round,EndLineCap=PenLineCap.Round,LineJoin=PenLineJoin.Round};
            if(s.Tool=="highlighter")dc.PushOpacity(.32);
            Point Pt(double[] p)=>new(p[0]*w,p[1]*h);
            if(s.Points.Count==1)dc.DrawEllipse(brush,null,Pt(s.Points[0]),pen.Thickness/2,pen.Thickness/2);
            else
            {
                var geo=new StreamGeometry();
                using(var ctx=geo.Open()){ctx.BeginFigure(Pt(s.Points[0]),false,false);ctx.PolyLineTo(s.Points.Skip(1).Select(Pt).ToArray(),true,false);}
                dc.DrawGeometry(null,pen,geo);
            }
            if(s.Tool=="highlighter")dc.Pop();
        }
        if(!SuppressSelection&&Tool==InkTool.Select&&Selected is { } selected)
        {
            var b=Bounds(selected.Points);
            var pen=new Pen(Brushes.MediumPurple,2){DashStyle=DashStyles.Dash};
            dc.DrawRectangle(null,pen,new Rect(Math.Max(0,b.X*w-4),Math.Max(0,b.Y*h-4),Math.Max(5,b.Width*w+8),Math.Max(5,b.Height*h+8)));
        }
        foreach(var n in State.Doc.TextNotes)
        {
            var ft=new FormattedText(n.Text,CultureInfo.CurrentUICulture,FlowDirection.LeftToRight,new Typeface("Microsoft YaHei UI"),n.FontSize,ColorOf(n.Color),VisualTreeHelper.GetDpi(this).PixelsPerDip){MaxTextWidth=w*.46};
            dc.DrawRoundedRectangle(new SolidColorBrush(Color.FromArgb(220,255,251,223)),null,new Rect(n.X*w,Math.Max(0,n.Y*h-ft.Height),ft.Width+8,ft.Height+6),4,4);
            dc.DrawText(ft,new(n.X*w+4,Math.Max(0,n.Y*h-ft.Height)+3));
        }
    }
    private Point Normal(Point p)=>new(Math.Clamp(p.X/Math.Max(ActualWidth,1),0,1),Math.Clamp(p.Y/Math.Max(ActualHeight,1),0,1));
    private static double[] Arr(Point p)=>[p.X,p.Y];
    internal bool Begin(string input,Point p)
    {
        if(Tool==InkTool.Browse||State.Conflict||device is not null)return false;
        var point=Normal(p);
        if(Tool==InkTool.Select)
        {
            SelectAt(point);first=point;changed=false;
            if(Selected is { } selected){device=input;selectionStart=selected.Points.Select(z=>z.ToArray()).ToList();}
            return true;
        }
        if(Tool==InkTool.Text)
        {
            if(State.Doc.TextNotes.Count>=Contract.MaxNotes)return true;
            var text=TextRequested?.Invoke(point);
            if(!string.IsNullOrWhiteSpace(text)&&text.Length<=Contract.MaxNoteChars&&State.Doc.TextNotes.Sum(n=>n.Text.Length)+text.Length<=20000)
            {State.BeforeEdit();State.Doc.TextNotes.Add(new(){X=point.X,Y=point.Y,Text=text,Color=InkColor});State.Change();InvalidateVisual();Edited?.Invoke();}
            return true;
        }
        if(Tool!=InkTool.Eraser&&(State.Doc.Strokes.Count>=Contract.MaxStrokes||State.Doc.Strokes.Sum(s=>s.Points.Count)>=Contract.MaxPoints-70))return true;
        device=input;changed=false;first=point;
        State.BeforeEdit();
        if(Tool==InkTool.Eraser){Erase(point);return true;}
        current=new(){Tool=Tool==InkTool.Highlighter?"highlighter":"pen",Color=InkColor,Width=InkWidth,Points=[Arr(point)]};
        State.Doc.Strokes.Add(current);changed=true;InvalidateVisual();return true;
    }
    internal void Move(Point p)
    {
        if(device is null)return;var q=Normal(p);
        if(Tool==InkTool.Eraser){Erase(q);return;}
        if(Tool==InkTool.Select)
        {
            if(Selected is not { } selected || selectionStart is null)return;
            var moved=Translate(selectionStart,q.X-first.X,q.Y-first.Y);
            if(!changed && moved.Zip(selectionStart,(a,b)=>Math.Abs(a[0]-b[0])+Math.Abs(a[1]-b[1])).All(d=>d<.0005))return;
            if(!changed)State.BeforeEdit();
            selected.Points=moved;changed=true;InvalidateVisual();return;
        }
        if(current is null||current.Points.Count>=Contract.MaxPerStroke||State.Doc.Strokes.Sum(s=>s.Points.Count)>=Contract.MaxPoints)return;
        if(Tool==InkTool.Rectangle)
            current.Points=[Arr(first),[q.X,first.Y],Arr(q),[first.X,q.Y],Arr(first)];
        else if(Tool==InkTool.Triangle)
            current.Points=[[(first.X+q.X)/2,first.Y],Arr(q),[first.X,q.Y],[(first.X+q.X)/2,first.Y]];
        else if(Tool==InkTool.Diamond)
            current.Points=[[(first.X+q.X)/2,first.Y],[q.X,(first.Y+q.Y)/2],[(first.X+q.X)/2,q.Y],[first.X,(first.Y+q.Y)/2],[(first.X+q.X)/2,first.Y]];
        else if(Tool==InkTool.Ellipse)
            current.Points=Enumerable.Range(0,65).Select(i=>new double[]{(first.X+q.X)/2+(q.X-first.X)*Math.Cos(i*Math.PI/32)/2,(first.Y+q.Y)/2+(q.Y-first.Y)*Math.Sin(i*Math.PI/32)/2}).ToList();
        else if(Tool==InkTool.Arrow)
        {
            double a=Math.Atan2((q.Y-first.Y)*ActualHeight,(q.X-first.X)*ActualWidth), l=Math.Min(28,Math.Sqrt(Math.Pow((q.Y-first.Y)*ActualHeight,2)+Math.Pow((q.X-first.X)*ActualWidth,2))/2);
            double[] Wing(double a2)=>[Math.Clamp(q.X-l*Math.Cos(a2)/ActualWidth,0,1),Math.Clamp(q.Y-l*Math.Sin(a2)/ActualHeight,0,1)];
            current.Points=[Arr(first),Arr(q),Wing(a-.48),Arr(q),Wing(a+.48)];
        }
        else if(Tool==InkTool.Line)current.Points=[Arr(first),Arr(q)];
        else
        {
            var last=current.Points[^1];
            if(Math.Abs(last[0]-q.X)+Math.Abs(last[1]-q.Y)<.00015)return;
            current.Points.Add(Arr(q));
        }
        changed=true;InvalidateVisual();
    }
    private static Rect Bounds(IReadOnlyList<double[]> points)
    {
        double left=points.Min(p=>p[0]),right=points.Max(p=>p[0]),top=points.Min(p=>p[1]),bottom=points.Max(p=>p[1]);
        return new Rect(left,top,right-left,bottom-top);
    }
    internal static List<double[]> Translate(IReadOnlyList<double[]> points,double dx,double dy)
    {
        var bounds=Bounds(points);dx=Math.Clamp(dx,-bounds.Left,1-bounds.Right);dy=Math.Clamp(dy,-bounds.Top,1-bounds.Bottom);
        return points.Select(p=>new[]{Math.Clamp(p[0]+dx,0,1),Math.Clamp(p[1]+dy,0,1)}).ToList();
    }
    internal bool SelectAt(Point normalized)
    {
        if(State.Conflict||Tool!=InkTool.Select)return false;
        var target=new Point(normalized.X*Math.Max(ActualWidth,1),normalized.Y*Math.Max(ActualHeight,1));
        selectedId=State.Doc.Strokes.LastOrDefault(s=>StrokeNear(s,target,14))?.Id;
        InvalidateVisual();return selectedId is not null;
    }
    private bool StrokeNear(InkStroke s,Point target,double radius)
    {
        double r=radius+s.Width;var pts=s.Points.Select(z=>new Point(z[0]*Math.Max(ActualWidth,1),z[1]*Math.Max(ActualHeight,1))).ToArray();
        for(int i=0;i<pts.Length;i++)
        {
            var a=pts[i];var b=pts[Math.Min(i+1,pts.Length-1)];Vector line=b-a;
            var d=line.LengthSquared==0?0:Math.Clamp(Vector.Multiply(target-a,line)/line.LengthSquared,0,1);
            if((target-(a+line*d)).Length<=r)return true;
        }
        return false;
    }
    public bool CopySelection()
    {
        if(State.Conflict||Tool!=InkTool.Select||Selected is not { } selected||State.Doc.Strokes.Count>=Contract.MaxStrokes||
            State.Doc.Strokes.Sum(s=>s.Points.Count)+selected.Points.Count>Contract.MaxPoints)return false;
        Finish();State.BeforeEdit();var duplicate=Contract.Clone(selected);duplicate.Id=Guid.NewGuid().ToString("N");
        var b=Bounds(duplicate.Points);duplicate.Points=Translate(duplicate.Points,b.Right>.97?-.025:.025,b.Bottom>.97?-.035:.035);
        State.Doc.Strokes.Add(duplicate);selectedId=duplicate.Id;State.Change();InvalidateVisual();Edited?.Invoke();return true;
    }
    public bool DeleteSelection()
    {
        if(State.Conflict||Tool!=InkTool.Select||Selected is not { } selected)return false;
        Finish();State.BeforeEdit();State.Doc.Strokes.Remove(selected);selectedId=null;State.Change();InvalidateVisual();Edited?.Invoke();return true;
    }
    private void Erase(Point p)
    {
        var target=new Point(p.X*ActualWidth,p.Y*ActualHeight);
        bool Near(InkStroke s)
        {
            double r=18+s.Width;
            var pts=s.Points.Select(z=>new Point(z[0]*ActualWidth,z[1]*ActualHeight)).ToArray();
            for(int i=0;i<pts.Length;i++){
                var a=pts[i];var b=pts[Math.Min(i+1,pts.Length-1)];Vector line=b-a;
                var d=line.LengthSquared==0?0:Math.Clamp(Vector.Multiply(target-a,line)/line.LengthSquared,0,1);
                if((target-(a+line*d)).Length<=r)return true;
            }
            return false;
        }
        int n=State.Doc.Strokes.RemoveAll(s=>Near(s));
        n+=State.Doc.TextNotes.RemoveAll(note=>(new Point(note.X*ActualWidth,note.Y*ActualHeight)-target).Length<=25);
        if(n>0){changed=true;InvalidateVisual();}
    }
    public void Finish()
    {
        if(device is null)return;device=null;current=null;selectionStart=null;if(IsMouseCaptured)ReleaseMouseCapture();if(IsStylusCaptured)ReleaseStylusCapture();ReleaseAllTouchCaptures();
        if(changed){State.Change();Edited?.Invoke();}
        changed=false;
    }
    protected override void OnMouseDown(MouseButtonEventArgs e){if(e.StylusDevice!=null||e.ChangedButton!=MouseButton.Left)return;if(Begin("mouse",e.GetPosition(this))){e.Handled=true;if(device=="mouse")CaptureMouse();}}
    protected override void OnMouseMove(MouseEventArgs e){if(e.StylusDevice==null&&device=="mouse"){Move(e.GetPosition(this));e.Handled=true;}}
    protected override void OnMouseUp(MouseButtonEventArgs e){if(device=="mouse"){Move(e.GetPosition(this));Finish();ReleaseMouseCapture();e.Handled=true;}}
    protected override void OnStylusDown(StylusDownEventArgs e){if(e.StylusDevice.TabletDevice.Type!=TabletDeviceType.Stylus)return;if(Begin("pen",e.GetPosition(this))){e.Handled=true;if(device=="pen")CaptureStylus();}}
    protected override void OnStylusMove(StylusEventArgs e){if(device=="pen"){foreach(var p in e.GetStylusPoints(this))Move(new(p.X,p.Y));e.Handled=true;}}
    protected override void OnStylusUp(StylusEventArgs e){if(device=="pen"){Move(e.GetPosition(this));Finish();ReleaseStylusCapture();e.Handled=true;}}
    protected override void OnTouchDown(TouchEventArgs e){if(Begin("touch",e.GetTouchPoint(this).Position)){e.Handled=true;touchId=e.TouchDevice.Id;if(device=="touch")CaptureTouch(e.TouchDevice);}}
    protected override void OnTouchMove(TouchEventArgs e){if(device=="touch"&&e.TouchDevice.Id==touchId){Move(e.GetTouchPoint(this).Position);e.Handled=true;}}
    protected override void OnTouchUp(TouchEventArgs e){if(device=="touch"&&e.TouchDevice.Id==touchId){Move(e.GetTouchPoint(this).Position);Finish();ReleaseTouchCapture(e.TouchDevice);e.Handled=true;}}
}
