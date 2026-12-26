using System.Runtime.InteropServices;
namespace QBank.Lecture.Assistant;

// Original 24-unit vector icons, drawn with OS GDI. No icon font or external assets.
internal static class NativeToolIcons
{
    internal static bool Supports(string key)=>key is "more" or "pen" or "browse" or "red" or "blue" or "purple" or "highlight" or "eraser" or "undo" or "redo" or "spot" or "laser" or "curtain" or "zoom" or "clear" or "black" or "white" or "prev" or "next" or "overview" or "board" or "prevboard" or "nextboard" or "capture" or "timerreset" or "timertoggle" or "end" or "detach" or "back" or "forward" or "go";
    internal static void Draw(nint dc,string key,string name,bool selected,bool disabled,uint color,int x,int y,int size,bool halo=false)
    {
        if(!disabled&&!halo)color=key switch{"red"=>0x002626DC,"blue"=>0x00EB6325,"purple"=>0x00A06476,"highlight"=>0x00009BB5,_=>color};
        int X(int v)=>x+(v*size+12)/24;int Y(int v)=>y+(v*size+12)/24;
        int width=Math.Max(1,(size+8)/12)+(halo?Math.Max(2,size/9):0);
        nint pen=CreatePen(0,width,color),oldPen=SelectObject(dc,pen),oldBrush=SelectObject(dc,GetStockObject(5));
        void L(params int[] points){MoveToEx(dc,X(points[0]),Y(points[1]),0);for(int i=2;i<points.Length;i+=2)LineTo(dc,X(points[i]),Y(points[i+1]));}
        void R(int l,int t,int r,int b)=>Rectangle(dc,X(l),Y(t),X(r),Y(b));
        void E(int l,int t,int r,int b)=>Ellipse(dc,X(l),Y(t),X(r),Y(b));
        void Fill(int l,int t,int r,int b,uint c){var brush=CreateSolidBrush(c);var prior=SelectObject(dc,brush);Rectangle(dc,X(l),Y(t),X(r),Y(b));SelectObject(dc,prior);DeleteObject(brush);}
        try
        {
            switch(key)
            {
                case "browse":L(5,3,5,20,10,15,14,22,17,20,13,13,20,13,5,3);break;
                case "pen":case "red":case "blue":case "purple":L(5,16,16,5,20,9,9,20,4,21,5,16,9,20);L(14,7,18,11);break;
                case "highlight":L(5,12,14,3,20,9,11,18,5,12);L(5,12,3,17,8,21,11,18);L(3,22,14,22);break;
                case "eraser":L(4,12,13,3,21,11,12,20,8,20,3,15,4,12);L(8,8,16,16);L(12,20,22,20);break;
                case "undo":L(10,5,4,11,10,17);L(4,11,14,11,18,12,20,15,18,19,14,20);break;
                case "redo":L(14,5,20,11,14,17);L(20,11,10,11,6,12,4,15,6,19,10,20);break;
                case "spot":R(3,3,21,21);E(7,7,17,17);break;
                case "laser":E(10,10,14,14);L(12,2,12,7);L(12,17,12,22);L(2,12,7,12);L(17,12,22,12);L(4,4,8,8);L(16,16,20,20);break;
                case "curtain":R(4,4,20,20);L(4,7,20,7);L(4,11,20,11);L(4,15,20,15);L(12,20,12,23);break;
                case "zoom":E(3,3,16,16);L(15,15,22,22);L(9,6,9,13);L(6,9,13,9);break;
                case "clear":L(4,6,20,6);L(9,6,9,3,15,3,15,6);L(6,6,7,21,17,21,18,6);L(10,10,10,17);L(14,10,14,17);break;
                case "black":case "white":if(key=="black")Fill(3,5,21,18,disabled?0x00C0C0C0u:0x002B2123u);else Fill(3,5,21,18,0x00FFFFFF);L(12,18,12,22);L(8,22,16,22);break;
                case "prev":case "back":L(15,5,8,12,15,19);break;
                case "next":case "forward":L(9,5,16,12,9,19);break;
                case "prevboard":L(14,5,7,12,14,19);L(4,5,4,19);break;
                case "nextboard":L(10,5,17,12,10,19);L(20,5,20,19);break;
                case "overview":R(3,3,10,10);R(14,3,21,10);R(3,14,10,21);R(14,14,21,21);break;
                case "board":if(selected){R(3,4,21,19);L(7,11,11,15,17,8);}else{R(3,4,21,19);L(12,19,12,22);L(8,22,16,22);L(6,15,9,12,13,14,17,8);}break;
                case "capture":L(3,7,8,7,10,4,14,4,16,7,21,7,21,20,3,20,3,7);E(8,9,16,17);break;
                case "timerreset":E(5,5,20,20);L(12,8,12,13,16,13);L(5,2,5,7,10,7);break;
                case "timertoggle":if(name=="暂停计时"){Fill(7,5,10,19,color);Fill(14,5,17,19,color);}else L(7,4,19,12,7,20,7,4);break;
                case "end":R(5,5,19,19);break;
                case "detach":L(5,5,19,19);L(5,19,19,5);break;
                case "more":Fill(4,10,7,13,color);Fill(11,10,14,13,color);Fill(18,10,21,13,color);break;
                case "go":L(3,12,20,12);L(14,6,20,12,14,18);break;
            }
        }
        finally{SelectObject(dc,oldBrush);SelectObject(dc,oldPen);DeleteObject(pen);}
    }
    [DllImport("gdi32.dll")]static extern nint CreatePen(int style,int width,uint color);
    [DllImport("gdi32.dll")]static extern nint CreateSolidBrush(uint color);
    [DllImport("gdi32.dll")]static extern nint SelectObject(nint dc,nint item);
    [DllImport("gdi32.dll")]static extern nint GetStockObject(int item);
    [DllImport("gdi32.dll")]static extern bool DeleteObject(nint item);
    [DllImport("gdi32.dll")]static extern bool MoveToEx(nint dc,int x,int y,nint previous);
    [DllImport("gdi32.dll")]static extern bool LineTo(nint dc,int x,int y);
    [DllImport("gdi32.dll")]static extern bool Rectangle(nint dc,int l,int t,int r,int b);
    [DllImport("gdi32.dll")]static extern bool Ellipse(nint dc,int l,int t,int r,int b);
}
