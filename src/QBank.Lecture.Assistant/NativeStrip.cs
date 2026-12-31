using System.Runtime.InteropServices;

namespace QBank.Lecture.Assistant;

// The native BUTTON children retain input, keyboard, accessible names and ToolTips.
// The popup's displayed pixels come from a cached 32-bit layered surface, independent
// of its children's paint DCs. A one-alpha hit area is visually imperceptible, while
// real zero-alpha gaps pass through to the presenter or ink layer.
internal sealed unsafe partial class NativeWindow
{
    const uint GapKey=0x00FF00FF,HitKey=0x0000FF00;
    // The transparent strip uses a slide-independent contrast pair, even in dark OS mode.
    static readonly uint StripTint=QBank.Desktop.DesktopPalette.Bgr(QBank.Desktop.DesktopPalette.Light.SelectedBackground), StripPressed=QBank.Desktop.DesktopPalette.Bgr(0xD8E7FA),
        StripAccent=QBank.Desktop.DesktopPalette.Bgr(QBank.Desktop.DesktopPalette.Light.AccentPressed), StripInk=QBank.Desktop.DesktopPalette.Bgr(QBank.Desktop.DesktopPalette.Light.Text),
        StripDisabled=QBank.Desktop.DesktopPalette.Bgr(0x707075);
    static readonly nint gapBrush=CreateSolidBrush(GapKey),hitBrush=CreateSolidBrush(HitKey);
    nint stripDC,stripDib,stripPrevious,stripBits,stripTextFont;
    int stripWidth,stripHeight,stripFontDpi;
    bool stripPresented,paintingStrip;

    void ReleaseStrip()
    {
        if(stripDC!=0&&stripPrevious!=0)SelectObject(stripDC,stripPrevious);
        if(stripDib!=0)DeleteObject(stripDib);
        if(stripDC!=0)DeleteDC(stripDC);
        if(stripTextFont!=0)DeleteObject(stripTextFont);
        stripDC=stripDib=stripPrevious=stripBits=stripTextFont=0;
        stripWidth=stripHeight=stripFontDpi=0;stripPresented=false;
    }

    void PrepareStrip(int w,int h)
    {
        if(stripWidth!=w||stripHeight!=h||stripBits==0)
        {
            ReleaseStrip();
            stripDC=CreateCompatibleDC(0);
            var info=DibInfo.TopDown(w,h);
            stripDib=CreateDIBSection(stripDC,ref info,0,out stripBits,0,0);
            if(stripDC==0||stripBits==0||stripDib==0){ReleaseStrip();throw new InvalidOperationException("无法创建透明工具栏画布");}
            stripPrevious=SelectObject(stripDC,stripDib);stripWidth=w;stripHeight=h;
        }
        if(stripTextFont==0||stripFontDpi!=dpi)
        {
            if(stripTextFont!=0)DeleteObject(stripTextFont);
            // Disable ClearType subpixel background blending on transparent surfaces.
            stripTextFont=CreateFontW(-Scale(14),0,0,0,500,0,0,0,1,0,0,3,0,"Segoe UI Variable Text");stripFontDpi=dpi;
        }
    }

    void RenderStrip()
    {
        if(closed||paintingStrip||!transparentStrip||rendering||viewWidth<1||viewHeight<1||controls.Count==0)return;
        paintingStrip=true;
        try
        {
            PrepareStrip(viewWidth,viewHeight);
            var full=new Rect{R=stripWidth,B=stripHeight};FillRect(stripDC,ref full,gapBrush);
            foreach(var c in controls.Values)
            {
                if(c.X<0||c.Y<0||c.X+c.W>stripWidth||c.Y+c.Ht>stripHeight)continue;
                var i=c.Item;var r=new Rect{L=c.X,T=c.Y,R=c.X+c.W,B=c.Y+c.Ht};
                var native=SendMessageW(c.H,0x00F2,0,0).ToInt64(); // BM_GETSTATE
                bool pressed=i.IconOnly&&(native&4)!=0;
                bool active=i.IconOnly&&i.Enabled&&(i.Selected||pressed);
                if(i.IconOnly)
                {
                    FillRect(stripDC,ref r,hitBrush);
                    if(active)
                    {
                        var color=pressed?StripPressed:StripTint;
                        var b=CreateSolidBrush(color);var p=CreatePen(0,1,StripAccent);
                        var oldB=SelectObject(stripDC,b);var oldP=SelectObject(stripDC,p);
                        RoundRect(stripDC,r.L,r.T,r.R,r.B,Scale(8),Scale(8));
                        SelectObject(stripDC,oldB);SelectObject(stripDC,oldP);DeleteObject(b);DeleteObject(p);
                    }
                    int size=Math.Max(1,Math.Min(Scale(22),Math.Min(c.W,c.Ht)-Scale(10)));
                    int x=(r.L+r.R-size)/2,y=(r.T+r.B-size)/2;
                    var key=i.IconVariant??i.Key;
                    // A thin light halo keeps the glyph readable on both dark and light slides.
                    if(!active)NativeToolIcons.Draw(stripDC,key,i.Text,false,!i.Enabled,White,x,y,size,halo:true);
                    NativeToolIcons.Draw(stripDC,key,i.Text,i.Selected,!i.Enabled,!i.Enabled?StripDisabled:i.Selected?StripAccent:StripInk,x,y,size);
                    if(i.SampleColor is uint sample&&i.Enabled)
                    {
                        // Current ink color is independent from the glyph/highlight and is visible
                        // against either dark or light slides; no alpha is added to group gaps.
                        int center=(r.L+r.R)/2,length=Math.Max(2,Math.Min(Scale(14),c.W-Scale(8)));
                        int bottom=r.B-Scale(3),thick=Math.Max(2,Scale(3));
                        var box=new Rect{L=center-length/2-1,T=bottom-thick-1,R=center+(length+1)/2+1,B=bottom+1};
                        if(box.L>=r.L&&box.R<=r.R&&box.T>=r.T)
                        {
                            FillRect(stripDC,ref box,whiteBrush);
                            box.L++;box.R--;box.T++;box.B--;
                            var sampleBrush=CreateSolidBrush(Rgb(sample));FillRect(stripDC,ref box,sampleBrush);DeleteObject(sampleBrush);
                        }
                    }
                    bool keyboardFocus=GetFocus()==c.H&&(SendMessageW(c.H,0x0129,0,0).ToInt64()&1)==0;
                    if(keyboardFocus)
                    {
                        int inset=Math.Max(1,Scale(2));var p=CreatePen(0,1,StripAccent);var oldP=SelectObject(stripDC,p);
                        var oldB=SelectObject(stripDC,GetStockObject(5));RoundRect(stripDC,r.L+inset,r.T+inset,r.R-inset,r.B-inset,Scale(8),Scale(8));
                        SelectObject(stripDC,oldB);SelectObject(stripDC,oldP);DeleteObject(p);
                    }
                }
                else if(i.Kind=="counter")
                {
                    var old=SelectObject(stripDC,stripTextFont);SetBkMode(stripDC,1);
                    const uint flags=0x1|0x4|0x20|0x800;
                    SetTextColor(stripDC,White);
                    int halo=Math.Max(1,Scale(1));
                    foreach(var offset in new[]{(-halo,0),(halo,0),(0,-halo),(0,halo)})
                    {
                        var t=r;t.L+=offset.Item1;t.R+=offset.Item1;t.T+=offset.Item2;t.B+=offset.Item2;
                        DrawTextW(stripDC,i.Text,-1,ref t,flags);
                    }
                    SetTextColor(stripDC,StripInk);DrawTextW(stripDC,i.Text,-1,ref r,flags);SelectObject(stripDC,old);
                }
            }
            GdiFlush();
            var pixels=new Span<uint>((void*)stripBits,stripWidth*stripHeight);
            // GDI COLORREF is BGR; DIB uint is RGB. Convert active fill to premultiplied alpha,
            // leave glyphs opaque, and preserve only 1 alpha in the resting button hit area.
            for(int n=0;n<pixels.Length;n++)
            {
                uint rgb=pixels[n]&0x00FFFFFFu;
                if(rgb==GapKey)pixels[n]=0;
                else if(rgb==HitKey)pixels[n]=0x01000000;
                else if(rgb==Rgb(StripTint)||rgb==Rgb(StripPressed))pixels[n]=Premultiply(rgb,220);
                else pixels[n]=rgb|0xff000000u;
            }
            GetWindowRect(Handle,out var rect);
            var dst=new Pt{X=rect.L,Y=rect.T};var src=new Pt();var size2=new Pt{X=stripWidth,Y=stripHeight};
            var blend=new StripBlend{Alpha=255,Format=1};
            stripPresented=UpdateLayeredWindow(Handle,0,ref dst,ref size2,stripDC,ref src,0,ref blend,2);
            if(!stripPresented)throw new InvalidOperationException("透明工具栏更新失败");
        }
        finally{paintingStrip=false;}
    }
    static uint Rgb(uint bgr)=>((bgr&0xff)<<16)|(bgr&0xff00)|((bgr>>16)&0xff);
    static uint Premultiply(uint rgb,uint a)=>(a<<24)|((((rgb>>16)&255)*a/255)<<16)|((((rgb>>8)&255)*a/255)<<8)|((rgb&255)*a/255);
    internal int StripAlphaTest(string key,int offset=4)
    {
        if(!controls.TryGetValue(key,out var c)||stripBits==0)return -1;
        int x=c.X+offset,y=c.Y+c.Ht/2;
        if(x<0||x>=stripWidth||y<0||y>=stripHeight)return -1;
        return (int)(((uint*)stripBits)[y*stripWidth+x]>>24);
    }
    internal bool PressTest(string key,bool pressed)
    {
        if(!controls.TryGetValue(key,out var c))return false;
        SendMessageW(c.H,0x00F3,pressed?1:0,0);RenderStrip();return true;
    }
    void CaptureStrip(string output)
    {
        if(!GdiReady())return;RenderStrip();
        if(stripBits==0)return;
        if(GdipCreateBitmapFromScan0(stripWidth,stripHeight,stripWidth*4,0x000E200B,stripBits,out var image)==0)
        {
            try{var png=new Guid("557cf406-1a04-11d3-9a73-0000f81ef32e");GdipSaveImageToFile(image,output,ref png,0);}
            finally{GdipDisposeImage(image);}
        }
    }
    [StructLayout(LayoutKind.Sequential,Pack=1)]struct StripBlend{public byte Op,Flags,Alpha,Format;}
    [DllImport("user32.dll")]static extern bool UpdateLayeredWindow(nint h,nint screen,ref Pt dest,ref Pt size,nint source,ref Pt origin,uint key,ref StripBlend blend,uint flags);
    [DllImport("gdi32.dll")]static extern nint GetStockObject(int i);
}
