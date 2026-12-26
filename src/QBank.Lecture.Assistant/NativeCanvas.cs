using System.Runtime.InteropServices;
using System.Runtime.CompilerServices;
using QBank.Lecture;
namespace QBank.Lecture.Assistant;

internal enum InkMode { Browse,Pen,Highlighter,Eraser,Spotlight,Laser,Curtain,Region,Zoom }
internal readonly record struct CanvasRect(int X,int Y,int Width,int Height)
{
    internal static CanvasRect Fit(PptWindows.Box r,double aspect)
    {
        int w=r.Right-r.Left,h=r.Bottom-r.Top;
        if(w<=0||h<=0||!double.IsFinite(aspect)||aspect<.3||aspect>5)return default;
        if((double)w/h>aspect){int x=(int)Math.Round(h*aspect);return new(r.Left+(w-x)/2,r.Top,x,h);}
        int y=(int)Math.Round(w/aspect);return new(r.Left,r.Top+(h-y)/2,w,y);
    }
}
/// <summary>Layered Win32 popup, owned by the exact slideshow HWND. Browse is per-pixel click-through;
/// drawing uses alpha=1 background so transparent areas capture input without covering the slide.</summary>
internal unsafe sealed class NativeCanvas : IDisposable
{
    static readonly Dictionary<nint,NativeCanvas> instances=[];
    static ushort atom;
    static nuint gdiplus;
    static readonly Guid Png=new("557cf406-1a04-11d3-9a73-0000f81ef32e");
    const uint Layered=0x80000,Transparent=0x20,ToolWindow=0x80,NoActivate=0x08000000;
    readonly InkBook book;
    readonly nint owner;
    readonly bool board;
    readonly Action<string>? capacityNotice;
    readonly Action? changed;
    nint hwnd,dc,dib,previousBitmap,bits,bitmap,graphics,zoomImage;
    string? zoomFile;
    int width,height,slide;
    CanvasRect bounds;
    bool visible,disposed,drawing;
    float curtain=.4f;
    uint pointer;
    InkPoint cursor=new(.5f,.5f);
    InkPoint? regionStart,regionEnd;
    List<InkPoint>? stroke;
    float strokeWidth;
    uint strokeArgb;
    bool strokeOverflow,erased;
    int strokeLimit;
    readonly List<(InkPoint P,long At)> trail=[];
    uint color=0xffdc2626;
    float widthRatio=.006f;
    InkMode mode;
    internal nint Handle=>hwnd;
    internal InkMode Mode=>mode;
    internal bool CanUndo=>slide>0&&book.Page(slide).CanUndo;
    internal bool CanRedo=>slide>0&&book.Page(slide).CanRedo;
    internal float WidthRatio=>widthRatio;
    internal int CurrentPage=>slide;
    internal bool Visible=>visible;
    internal int StrokeCount=>slide>0?book.Page(slide).Strokes.Count:0;
    internal static void Init()
    {
        if(atom!=0)return;
        var startup=new Startup{Version=1};
        if(GdiplusStartup(out gdiplus,ref startup,0)!=0)throw new InvalidOperationException("GDI+ 初始化失败");
        var cls=new WndClass{Size=(uint)sizeof(WndClass),Proc=(nint)(delegate* unmanaged[Stdcall]<nint,uint,nint,nint,nint>)&WndProc,Instance=GetModuleHandleW(null)};
        fixed(char* name="Fenbi.NativeInk.v2"){cls.ClassName=(nint)name;atom=RegisterClassExW(ref cls);}
        if(atom==0)throw new InvalidOperationException("无法注册原生墨迹窗口");
    }
    internal NativeCanvas(nint target,InkBook book,bool board=false,Action<string>? capacityNotice=null,Action? changed=null)
    {
        Init();this.owner=target;this.book=book;this.board=board;this.capacityNotice=capacityNotice;this.changed=changed;
        if(target==0||!PptWindows.IsWindow(target))throw new InvalidOperationException("放映窗口已结束");
        hwnd=CreateWindowExW(Layered|ToolWindow|NoActivate|Transparent,(nint)atom,board?"Fenbi 原生白板":"Fenbi 原生墨迹",0x80000000,0,0,1,1,target,0,GetModuleHandleW(null),0);
        if(hwnd==0)throw new InvalidOperationException("无法创建原生墨迹层");
        instances[hwnd]=this;
    }
    internal void Refresh(int page,CanvasRect next,bool hide)
    {
        if(disposed)return;
        bool pageChanged=page!=slide;
        if(pageChanged)
        {
            if(slide>0)EndPointer();
            slide=page;ClearTransient();if(mode is InkMode.Region or InkMode.Zoom or InkMode.Laser or InkMode.Spotlight or InkMode.Curtain)mode=InkMode.Browse;
        }
        if(hide||page<=0||next.Width<1||next.Height<1||!PptWindows.IsWindow(owner)){Hide();if(pageChanged)NotifyChanged();return;}
        if((long)next.Width*next.Height>10_000_000){Hide();if(pageChanged)NotifyChanged();return;}
        bool redraw=next!=bounds||!visible||pageChanged;
        bounds=next;
        if(width!=next.Width||height!=next.Height){Resize(next.Width,next.Height);redraw=true;}
        ApplyMode();
        if(redraw){Draw();ShowWindow(hwnd,4);visible=true;}
        else if(mode==InkMode.Laser&&trail.Count>0){trail.RemoveAll(t=>Environment.TickCount64-t.At>900);Draw();}
        if(pageChanged)NotifyChanged();
    }
    internal void Hide(){if(!visible)return;EndPointer();ShowWindow(hwnd,0);visible=false;}
    void EndPointer(){Finish();pointer=0;if(GetCapture()==hwnd)ReleaseCapture();}
    internal void Switch(InkMode next,uint argb=0xffdc2626,float? widthRatio=null)
    {
        if(disposed)return;
        EndPointer();ClearTransient();
        if(next is InkMode.Pen or InkMode.Highlighter)SetPenStyle(argb,widthRatio??(next==InkMode.Highlighter?.025f:.006f));
        var old=mode;mode=next;ApplyMode();if(visible)Draw();
        if(old!=mode)NotifyChanged();
    }
    internal void SetPenStyle(uint argb,float widthRatio)
    {
        if(!float.IsFinite(widthRatio)||widthRatio<=0||widthRatio>.06f)throw new ArgumentOutOfRangeException(nameof(widthRatio));
        color=argb|0xff000000;
        this.widthRatio=widthRatio;
        // The in-flight stroke retains the style captured when the pointer went down.
    }
    void NotifyChanged(){if(!disposed)changed?.Invoke();}
    void ApplyMode()
    {
        long style=GetWindowLongPtrW(hwnd,-20).ToInt64();
        bool pass=mode==InkMode.Browse&&!board;
        long desired=pass?style|Transparent:style&~Transparent;
        if(style!=desired)SetWindowLongPtrW(hwnd,-20,(nint)desired);
    }
    void ClearTransient()
    {
        trail.Clear();regionStart=null;regionEnd=null;
        if(zoomImage!=0){GdipDisposeImage(zoomImage);zoomImage=0;}
        if(zoomFile!=null){try{File.Delete(zoomFile);}catch{}zoomFile=null;}
    }
    internal void Zoom(string exclusiveTemp)
    {
        Switch(InkMode.Region);
        if(GdipLoadImageFromFile(exclusiveTemp,out zoomImage)!=0){Switch(InkMode.Browse);throw new IOException("无法读取幻灯片图像");}
        zoomFile=exclusiveTemp;
    }
    internal void Clear(){if(slide>0){Finish();var page=book.Page(slide);if(page.Strokes.Count>0){page.Clear();Draw();NotifyChanged();}}}
    internal void Undo(){if(slide>0){Finish();var page=book.Page(slide);if(page.CanUndo){page.Undo();Draw();NotifyChanged();}}}
    internal void Redo(){if(slide>0){Finish();var page=book.Page(slide);if(page.CanRedo){page.Redo();Draw();NotifyChanged();}}}
    void Resize(int w,int h)
    {
        ReleaseBuffer();width=w;height=h;dc=CreateCompatibleDC(0);
        var info=new BitmapInfo{Size=40,Width=w,Height=-h,Planes=1,BitCount=32};
        dib=CreateDIBSection(dc,ref info,0,out bits,0,0);
        if(dib==0||bits==0||dc==0){ReleaseBuffer();throw new InvalidOperationException("原生墨迹画布分配失败");}
        previousBitmap=SelectObject(dc,dib);
        if(GdipCreateBitmapFromScan0(w,h,w*4,0x000E200B,bits,out bitmap)!=0||GdipGetImageGraphicsContext(bitmap,out graphics)!=0){ReleaseBuffer();throw new InvalidOperationException("原生墨迹图形初始化失败");}
        GdipSetSmoothingMode(graphics,4);
    }
    void ReleaseBuffer()
    {
        if(graphics!=0){GdipDeleteGraphics(graphics);graphics=0;}
        if(bitmap!=0){GdipDisposeImage(bitmap);bitmap=0;}
        if(dc!=0&&previousBitmap!=0){SelectObject(dc,previousBitmap);previousBitmap=0;}
        if(dib!=0){DeleteObject(dib);dib=0;}
        if(dc!=0){DeleteDC(dc);dc=0;}
        bits=0;
    }
    static void Fill(nint g,uint argb,float x,float y,float w,float h,bool ellipse=false)
    {
        if(w<=0||h<=0)return;
        if(GdipCreateSolidFill(argb,out var b)!=0)return;
        try{if(ellipse)GdipFillEllipse(g,b,x,y,w,h);else GdipFillRectangle(g,b,x,y,w,h);}finally{GdipDeleteBrush(b);}
    }
    static void Line(nint g,uint argb,float weight,float x,float y,float x2,float y2)
    {
        if(GdipCreatePen1(argb,Math.Max(1,weight),2,out var pen)!=0)return;
        try{GdipSetPenStartCap(pen,2);GdipSetPenEndCap(pen,2);GdipDrawLine(g,pen,x,y,x2,y2);}finally{GdipDeletePen(pen);}
    }
    static void RenderStroke(nint g,InkStroke s,int w,int h)
    {
        float px=s.Width*h;
        if(s.Points.Count==1){var p=s.Points[0];if((s.Argb>>24)==255)px*=.35f+.65f*p.Pressure;Fill(g,s.Argb,p.X*w-px/2,p.Y*h-px/2,px,px,true);return;}
        // Stroke alpha is composed once per polyline for an even highlighter, not compounded at every sample.
        if((s.Argb>>24)==255&&s.Points.Any(p=>p.Pressure<.99f)){for(int i=1;i<s.Points.Count;i++){var a=s.Points[i-1];var b=s.Points[i];float pressure=.35f+.65f*(a.Pressure+b.Pressure)/2;Line(g,s.Argb,px*pressure,a.X*w,a.Y*h,b.X*w,b.Y*h);}return;}
        var points=System.Buffers.ArrayPool<FPoint>.Shared.Rent(s.Points.Count);
        for(int i=0;i<s.Points.Count;i++)points[i]=new FPoint{X=s.Points[i].X*w,Y=s.Points[i].Y*h};
        if(GdipCreatePen1(s.Argb,Math.Max(1,px),2,out var pen)!=0){System.Buffers.ArrayPool<FPoint>.Shared.Return(points);return;}
        try{GdipSetPenStartCap(pen,2);GdipSetPenEndCap(pen,2);GdipSetPenLineJoin(pen,2);fixed(FPoint* p=points)GdipDrawLines(g,pen,p,s.Points.Count);}finally{GdipDeletePen(pen);System.Buffers.ArrayPool<FPoint>.Shared.Return(points);}
    }
    void Draw()
    {
        if(graphics==0||slide<=0)return;
        GdipGraphicsClear(graphics,board?0xffffffff:mode==InkMode.Browse?0u:0x01000000u);
        if(mode==InkMode.Zoom&&zoomImage!=0&&regionStart is InkPoint a&&regionEnd is InkPoint b)
        {
            GdipGetImageWidth(zoomImage,out uint iw);GdipGetImageHeight(zoomImage,out uint ih);
            int x=(int)(Math.Min(a.X,b.X)*iw),y=(int)(Math.Min(a.Y,b.Y)*ih);
            int sw=Math.Max(1,(int)(Math.Abs(a.X-b.X)*iw)),sh=Math.Max(1,(int)(Math.Abs(a.Y-b.Y)*ih));
            GdipGraphicsClear(graphics,0xffffffff);
            double scale=Math.Min((double)width/sw,(double)height/sh);int dw=(int)(sw*scale),dh=(int)(sh*scale);
            GdipDrawImageRectRectI(graphics,zoomImage,(width-dw)/2,(height-dh)/2,dw,dh,x,y,sw,sh,2,0,0,0);
        }
        else
        {
            foreach(var s in book.Page(slide).Strokes)RenderStroke(graphics,s,width,height);
            if(stroke is {Count:>0})RenderStroke(graphics,new(strokeArgb,strokeWidth,stroke),width,height);
            float cx=cursor.X*width,cy=cursor.Y*height;
            if(mode==InkMode.Spotlight)
            {
                // Circular spotlight clips a transparent hole; no capture of the slide.
                float r=height*.15f;
                if(GdipCreatePath(0,out var path)==0){try{GdipAddPathEllipse(path,cx-r,cy-r,r*2,r*2);GdipSetClipRect(graphics,0,0,width,height,0);GdipSetClipPath(graphics,path,4);Fill(graphics,0xcc000000,0,0,width,height);}finally{GdipResetClip(graphics);GdipDeletePath(path);}}
            }
            if(mode==InkMode.Curtain)Fill(graphics,0xff25232b,0,curtain*height,width,(1-curtain)*height);
            if(mode==InkMode.Laser)
            {
                for(int i=1;i<trail.Count;i++){var p=trail[i-1].P;var q=trail[i].P;byte alpha=(byte)Math.Clamp(200*(1-(Environment.TickCount64-trail[i].At)/900d),0,200);Line(graphics,((uint)alpha<<24)|0xff2222,5,p.X*width,p.Y*height,q.X*width,q.Y*height);}
                Fill(graphics,0xffff1010,cx-7,cy-7,14,14,true);
            }
            if(mode==InkMode.Region&&regionStart is InkPoint start&&regionEnd is InkPoint end)
            {
                float x=Math.Min(start.X,end.X)*width,y=Math.Min(start.Y,end.Y)*height,w=Math.Abs(start.X-end.X)*width,h=Math.Abs(start.Y-end.Y)*height;
                Fill(graphics,0x66000000,0,0,width,y);Fill(graphics,0x66000000,0,y+h,width,height-y-h);Fill(graphics,0x66000000,0,y,x,h);Fill(graphics,0x66000000,x+w,y,width-x-w,h);
                Line(graphics,0xff7664a0,2,x,y,x+w,y);Line(graphics,0xff7664a0,2,x+w,y,x+w,y+h);Line(graphics,0xff7664a0,2,x+w,y+h,x,y+h);Line(graphics,0xff7664a0,2,x,y+h,x,y);
            }
        }
        var dst=new NPoint{X=bounds.X,Y=bounds.Y};var src=new NPoint();var sz=new NSize{Cx=width,Cy=height};var blend=new Blend{Alpha=255,Format=1};
        GdipFlush(graphics,0);
        if(!UpdateLayeredWindow(hwnd,0,ref dst,ref sz,dc,ref src,0,ref blend,2))throw new InvalidOperationException("透明层更新失败");
    }
    internal void SavePng(string output,string? slideFile)
    {
        if(slide<=0)throw new InvalidOperationException("没有当前页");
        Finish();if(visible)Draw();
        nint img=0,bmp=0,g=0;
        int w=1600,h=Math.Max(1,(int)(1600d*height/Math.Max(1,width)));
        try
        {
            if(slideFile!=null){if(GdipLoadImageFromFile(slideFile,out img)!=0)throw new IOException("无法读取幻灯片");GdipGetImageWidth(img,out uint iw);GdipGetImageHeight(img,out uint ih);w=(int)iw;h=(int)ih;}
            if(w<=0||h<=0||(long)w*h>10_000_000)throw new InvalidDataException("截图过大");
            if(GdipCreateBitmapFromScan0(w,h,0,0x000E200B,0,out bmp)!=0||GdipGetImageGraphicsContext(bmp,out g)!=0)throw new IOException("无法生成图片");
            GdipSetSmoothingMode(g,4);GdipGraphicsClear(g,0xffffffff);if(img!=0)GdipDrawImageRectI(g,img,0,0,w,h);
            foreach(var s in book.Page(slide).Strokes)RenderStroke(g,s,w,h);
            var encoder=Png;GdipFlush(g,0);if(GdipSaveImageToFile(bmp,output,ref encoder,0)!=0)throw new IOException("PNG 保存失败");
        }
        finally{if(g!=0)GdipDeleteGraphics(g);if(bmp!=0)GdipDisposeImage(bmp);if(img!=0)GdipDisposeImage(img);}
    }
    InkPoint PointAt(int x,int y,float pressure=1)=>new(Math.Clamp(x/(float)Math.Max(1,width),0,1),Math.Clamp(y/(float)Math.Max(1,height),0,1),Math.Clamp(pressure,0,1));
    void Input(int kind,int x,int y,float pressure=1)
    {
        if(slide<=0||mode==InkMode.Browse)return;
        if(kind==1&&!drawing&&(mode is InkMode.Pen or InkMode.Highlighter or InkMode.Eraser))return;
        cursor=PointAt(x,y,pressure);
        if(kind==0)
        {
            if(drawing)Finish();
            drawing=true;
            if(mode is InkMode.Pen or InkMode.Highlighter)
            {
                stroke=[cursor];strokeArgb=mode==InkMode.Highlighter?(color&0xffffff)|0x65000000:color;strokeWidth=widthRatio;
                strokeLimit=InkBook.MaxPoints-book.Page(slide).PointCount;
                strokeOverflow=strokeLimit<1;
            }
            else if(mode==InkMode.Eraser){book.Page(slide).BeginErase();erased=false;}
            else if(mode==InkMode.Region)regionStart=regionEnd=cursor;
            else if(mode==InkMode.Zoom){Switch(InkMode.Browse);return;}
            else if(mode==InkMode.Laser)trail.Clear();
        }
        if(drawing)
        {
            if(stroke!=null&&(Math.Abs(stroke[^1].X-cursor.X)+Math.Abs(stroke[^1].Y-cursor.Y)>.0007))
            {
                if(stroke.Count<strokeLimit)stroke.Add(cursor);
                else strokeOverflow=true;
            }
            if(mode==InkMode.Eraser)erased|=book.Page(slide).Erase(cursor,width/(float)Math.Max(1,height));
            if(mode==InkMode.Curtain)curtain=cursor.Y;
            if(mode==InkMode.Region)regionEnd=cursor;
            if(mode==InkMode.Laser){trail.Add((cursor,Environment.TickCount64));if(trail.Count>100)trail.RemoveAt(0);}
        }
        if(kind==2)Finish();
        Draw();
    }
    void Finish()
    {
        if(!drawing&&stroke==null)return;
        drawing=false;
        bool notify=false;
        if(stroke is {Count:>0}&&slide>0)
        {
            notify=!strokeOverflow&&book.Page(slide).Add(new(strokeArgb,strokeWidth,stroke));
            if(!notify&&!disposed)capacityNotice?.Invoke("本页笔迹已达容量上限，该笔未记录。");
        }
        stroke=null;strokeOverflow=false;
        if(mode==InkMode.Eraser&&slide>0){book.Page(slide).EndErase();notify|=erased;erased=false;}
        if(mode==InkMode.Region&&regionStart is InkPoint a&&regionEnd is InkPoint b&&Math.Abs(a.X-b.X)>.02&&Math.Abs(a.Y-b.Y)>.02&&zoomImage!=0){mode=InkMode.Zoom;notify=true;}
        if(notify)NotifyChanged();
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvStdcall)])]
    static nint WndProc(nint h,uint msg,nint wp,nint lp)
    {
        if(!instances.TryGetValue(h,out var self))return DefWindowProcW(h,msg,wp,lp);
        try
        {
            if(msg==0x84&&self.mode==InkMode.Browse&&!self.board)return -1;
            if(msg==0x21)return 3;
            if(msg is 0x246 or 0x245 or 0x247)
            {
                uint id=(uint)wp&0xffff;
                if(msg==0x246&&self.pointer==0)self.pointer=id;
                if(id==self.pointer&&GetPointerInfo(id,out var info))
                {
                    var p=info.Pixel;ScreenToClient(h,ref p);
                    float pressure=1;if(info.Type==3&&GetPointerPenInfo(id,out var pen)&&(pen.Mask&1)!=0)pressure=Math.Clamp(pen.Pressure/1024f,.05f,1);
                    self.Input(msg==0x246?0:msg==0x247?2:1,p.X,p.Y,pressure);
                    if(msg==0x247)self.pointer=0;
                }
                return 0;
            }
            if(msg is 0x201 or 0x200 or 0x202)
            {
                if(self.pointer!=0||((ulong)GetMessageExtraInfo()&0xffffff00)==0xff515700)return 0;
                int x=unchecked((short)(long)lp),y=unchecked((short)((long)lp>>16));
                if(msg==0x201)SetCapture(h);
                self.Input(msg==0x201?0:msg==0x202?2:1,x,y);
                if(msg==0x202)ReleaseCapture();
                return 0;
            }
            if(msg is 0x215 or 0x24c or 0x1f){self.Finish();self.pointer=0;if(self.visible)self.Draw();return 0;}
        }catch{try{self.Hide();}catch{}}
        return DefWindowProcW(h,msg,wp,lp);
    }
    public void Dispose()
    {
        if(disposed)return;disposed=true;EndPointer();ClearTransient();instances.Remove(hwnd);
        if(hwnd!=0){DestroyWindow(hwnd);hwnd=0;}ReleaseBuffer();
    }
    [StructLayout(LayoutKind.Sequential)] struct WndClass{public uint Size,Style;public nint Proc;public int ClsExtra,WndExtra;public nint Instance,Icon,Cursor,Background,MenuName,ClassName,SmallIcon;}
    [StructLayout(LayoutKind.Sequential)] struct Startup{public uint Version;public nint Callback;public int SuppressThread,SuppressCodecs;}
    [StructLayout(LayoutKind.Sequential)] struct BitmapInfo{public uint Size;public int Width,Height;public ushort Planes,BitCount;public uint Compression,SizeImage;public int XPels,YPels;public uint Used,Important,Color;}
    [StructLayout(LayoutKind.Sequential)] struct NPoint{public int X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct FPoint{public float X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct NSize{public int Cx,Cy;}
    [StructLayout(LayoutKind.Sequential,Pack=1)] struct Blend{public byte Op,Flags,Alpha,Format;}
    [StructLayout(LayoutKind.Sequential)] struct PointerInfo{public uint Type,Id,Frame,Flags;public nint Device,Target;public NPoint Pixel,Himetric,PixelRaw,HimetricRaw;public uint Time,History;public int Input;public uint KeyStates;public ulong Counter;public uint Button;}
    [StructLayout(LayoutKind.Sequential)] struct PenInfo{public PointerInfo Info;public uint Flags,Mask,Pressure,Rotation;public int TiltX,TiltY;}
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern ushort RegisterClassExW(ref WndClass c);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern nint CreateWindowExW(uint ex,nint cls,string title,uint style,int x,int y,int w,int h,nint owner,nint menu,nint instance,nint data);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint DefWindowProcW(nint h,uint m,nint w,nint l);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern nint GetModuleHandleW(string? name);
    [DllImport("user32.dll")]static extern bool DestroyWindow(nint h);
    [DllImport("user32.dll")]static extern bool ShowWindow(nint h,int cmd);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint GetWindowLongPtrW(nint h,int i);
    [DllImport("user32.dll",ExactSpelling=true)]static extern nint SetWindowLongPtrW(nint h,int i,nint v);
    [DllImport("user32.dll")]static extern nint SetCapture(nint h);
    [DllImport("user32.dll")]static extern bool ReleaseCapture();
    [DllImport("user32.dll")]static extern nint GetCapture();
    [DllImport("user32.dll")]static extern nint GetMessageExtraInfo();
    [DllImport("user32.dll")]static extern bool ScreenToClient(nint h,ref NPoint p);
    [DllImport("user32.dll")]static extern bool GetPointerInfo(uint id,out PointerInfo p);
    [DllImport("user32.dll")]static extern bool GetPointerPenInfo(uint id,out PenInfo p);
    [DllImport("user32.dll")]static extern bool UpdateLayeredWindow(nint h,nint screen,ref NPoint dst,ref NSize size,nint src,ref NPoint source,uint key,ref Blend blend,uint flags);
    [DllImport("gdi32.dll")]static extern nint CreateCompatibleDC(nint h);
    [DllImport("gdi32.dll")]static extern nint CreateDIBSection(nint h,ref BitmapInfo b,uint usage,out nint bits,nint section,uint offset);
    [DllImport("gdi32.dll")]static extern nint SelectObject(nint dc,nint o);
    [DllImport("gdi32.dll")]static extern bool DeleteObject(nint o);
    [DllImport("gdi32.dll")]static extern bool DeleteDC(nint dc);
    [DllImport("gdiplus.dll")]static extern int GdiplusStartup(out nuint token,ref Startup startup,nint output);
    [DllImport("gdiplus.dll")]static extern int GdipCreateBitmapFromScan0(int w,int h,int stride,int pixel,nint data,out nint image);
    [DllImport("gdiplus.dll")]static extern int GdipGetImageGraphicsContext(nint img,out nint g);
    [DllImport("gdiplus.dll")]static extern int GdipSetSmoothingMode(nint g,int mode);
    [DllImport("gdiplus.dll")]static extern int GdipGraphicsClear(nint g,uint argb);
    [DllImport("gdiplus.dll")]static extern int GdipFlush(nint g,int intention);
    [DllImport("gdiplus.dll")]static extern int GdipDeleteGraphics(nint g);
    [DllImport("gdiplus.dll")]static extern int GdipDisposeImage(nint img);
    [DllImport("gdiplus.dll")]static extern int GdipCreatePath(int fill,out nint path);
    [DllImport("gdiplus.dll")]static extern int GdipAddPathEllipse(nint path,float x,float y,float w,float h);
    [DllImport("gdiplus.dll")]static extern int GdipSetClipRect(nint g,float x,float y,float w,float h,int mode);
    [DllImport("gdiplus.dll")]static extern int GdipSetClipPath(nint g,nint path,int mode);
    [DllImport("gdiplus.dll")]static extern int GdipResetClip(nint g);
    [DllImport("gdiplus.dll")]static extern int GdipDeletePath(nint path);
    [DllImport("gdiplus.dll")]static extern int GdipCreateSolidFill(uint argb,out nint brush);
    [DllImport("gdiplus.dll")]static extern int GdipDeleteBrush(nint brush);
    [DllImport("gdiplus.dll")]static extern int GdipFillEllipse(nint g,nint b,float x,float y,float w,float h);
    [DllImport("gdiplus.dll")]static extern int GdipFillRectangle(nint g,nint b,float x,float y,float w,float h);
    [DllImport("gdiplus.dll")]static extern int GdipCreatePen1(uint argb,float w,int unit,out nint pen);
    [DllImport("gdiplus.dll")]static extern int GdipSetPenStartCap(nint p,int cap);
    [DllImport("gdiplus.dll")]static extern int GdipSetPenEndCap(nint p,int cap);
    [DllImport("gdiplus.dll")]static extern int GdipSetPenLineJoin(nint p,int join);
    [DllImport("gdiplus.dll")]static extern int GdipDrawLine(nint g,nint p,float x,float y,float x2,float y2);
    [DllImport("gdiplus.dll")]static extern int GdipDrawLines(nint g,nint p,FPoint* points,int count);
    [DllImport("gdiplus.dll")]static extern int GdipDeletePen(nint pen);
    [DllImport("gdiplus.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern int GdipLoadImageFromFile(string file,out nint image);
    [DllImport("gdiplus.dll")]static extern int GdipGetImageWidth(nint image,out uint width);
    [DllImport("gdiplus.dll")]static extern int GdipGetImageHeight(nint image,out uint height);
    [DllImport("gdiplus.dll")]static extern int GdipDrawImageRectI(nint g,nint image,int x,int y,int w,int h);
    [DllImport("gdiplus.dll")]static extern int GdipDrawImageRectRectI(nint g,nint image,int x,int y,int w,int h,int sx,int sy,int sw,int sh,int unit,nint attrs,nint callback,nint data);
    [DllImport("gdiplus.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern int GdipSaveImageToFile(nint image,string file,ref Guid encoder,nint parameters);
}