namespace QBank.Lecture.Assistant;

internal static class AssistantView
{
    sealed class Layout
    {
        readonly NativeWindow window;readonly int margin;int y;
        internal Layout(NativeWindow window,int margin=24){this.window=window;this.margin=margin;y=margin;} int W=>window.Width-2*margin;
        internal void Text(string key,string text,string kind="muted",int h=24){window.Add(new(key,kind,text,margin,y,W,h));y+=h+4;}
        internal void Field(string key,State<string> value){window.Add(new(key+":frame","fieldframe","",margin,y,W,34,()=>window.FocusField(key)));window.Add(new(key,"edit",value.Value,margin+8,y+7,W-16,21,Changed:v=>value.Value=v));y+=40;}
        internal record Button(string Key,string Text,Action Click,bool Selected=false,bool Enabled=true,byte[]? Image=null,string Kind="button",bool IconOnly=false);
        internal void Row(params Button[] buttons)=>Grid(buttons.Length,34,buttons);
        internal void Grid(int columns,int height,params Button[] buttons)
        {
            if(buttons.Length==0)return;int w=(W-(columns-1)*6)/columns;
            for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,b.Kind,b.Text,margin+(i%columns)*(w+6),y+(i/columns)*(height+6),w,height,b.Click,Selected:b.Selected,Enabled:b.Enabled,Image:b.Image,IconOnly:b.IconOnly));}
            y+=((buttons.Length+columns-1)/columns)*(height+6);
        }
    }
    static Layout.Button B(string key,string text,Action a,bool selected=false,bool enable=true,string kind="button")=>new(key,text,a,selected,enable,Kind:kind=="button"&&selected?"choice":kind);
    static string PenName(uint color)=>color switch{0xff2563eb=>"蓝笔",0xff7664a0=>"紫笔",_=>"红笔"};
    static string PenKey(uint color)=>color switch{0xff2563eb=>"blue",0xff7664a0=>"purple",_=>"red"};
    static void Previous(AssistantState s){if(s.BoardVisible.Value)s.BoardTurn(-1);else s.Navigate(-1);}
    static void Next(AssistantState s){if(s.BoardVisible.Value)s.BoardTurn(1);else s.Navigate(1);}
    internal static NativeToolMenu.Entry[] More(AssistantState s)
    {
        bool ink=s.HasOverlay.Value,board=s.BoardVisible.Value;
        return [
            new("放映",Children:[
                new(board?"上一板":"上一页",()=>Previous(s)),new(board?"下一板":"下一页",()=>Next(s)),
                new("缩略图目录",s.Overview),new(board?"返回幻灯片":"白板",s.ToggleBoard,ink,board),new("截图 PNG",s.Screenshot),new("结束放映",s.End)]),
            new("画笔与批注",Children:[
                new("浏览",()=>s.Mode(InkMode.Browse),true,s.Tool.Value is "Browse" or "浏览"),
                new("红笔",()=>s.Mode(InkMode.Pen,0xffdc2626),true,s.Tool.Value=="Pen"&&s.PenColor.Value==0xffdc2626),
                new("蓝笔",()=>s.Mode(InkMode.Pen,0xff2563eb),true,s.Tool.Value=="Pen"&&s.PenColor.Value==0xff2563eb),
                new("紫笔",()=>s.Mode(InkMode.Pen,0xff7664a0),true,s.Tool.Value=="Pen"&&s.PenColor.Value==0xff7664a0),
                new("荧光笔",()=>s.Mode(InkMode.Highlighter,0xffffd54f),ink,s.Tool.Value=="Highlighter"),
                new("橡皮",()=>s.Mode(InkMode.Eraser),true,s.Tool.Value=="Eraser"),
                new("撤销",s.Undo,ink),new("重做",s.Redo,ink),new("清屏",s.Clear)]),
            new("辅助工具",Children:[
                new("聚光",()=>s.Mode(InkMode.Spotlight),ink,s.Tool.Value=="Spotlight"),
                new("激光",()=>s.Mode(InkMode.Laser),ink,s.Tool.Value=="Laser"),
                new("遮幕",()=>s.Mode(InkMode.Curtain),ink,s.Tool.Value=="Curtain"),
                new("框选放大",s.Zoom,ink&&!board),new("黑屏 / 恢复",()=>s.Blank()),new("白屏 / 恢复",()=>s.Blank(true))]),
            new("倒计时 "+s.Clock.Value,Children:[new(s.TimerRunning?"暂停计时":"开始计时",s.TimerToggle),new("重置计时",s.TimerReset),
                new("5 分钟",()=>s.TimerPreset(5)),new("10 分钟",()=>s.TimerPreset(10)),new("15 分钟",()=>s.TimerPreset(15)),new("25 分钟",()=>s.TimerPreset(25)),new("30 分钟",()=>s.TimerPreset(30))])
        ];
    }
    // Single fixed-height row; never wraps or scrolls. Smaller presentation windows
    // progressively move actions into the same native More menu.
    internal static void Toolbar(AssistantState s,NativeWindow w)
    {
        bool board=s.BoardVisible.Value,ink=s.HasOverlay.Value;var tools=new List<Layout.Button>();
        var prev=B("prev",board?"上一板":"上一页",()=>Previous(s));var next=B("next",board?"下一板":"下一页",()=>Next(s));
        var browse=B("browse","浏览",()=>s.Mode(InkMode.Browse),s.Tool.Value is "Browse" or "浏览");
        uint current=s.PenColor.Value;
        // The current pen is a single button with its actual color; alternate colors live in More.
        var pen=B("pen",PenName(current),()=>s.Mode(InkMode.Pen,current),s.Tool.Value=="Pen");
        var eraser=B("eraser","橡皮",()=>s.Mode(InkMode.Eraser),s.Tool.Value=="Eraser");
        var undo=B("undo","撤销",s.Undo,false,ink);
        var whiteboard=B("board",board?"返回幻灯片":"白板",s.ToggleBoard,board,ink);
        var more=B("more","更多工具",()=>NativeToolMenu.Show(w.Handle,w.ControlHandle("more"),More(s)));
        var close=B("detach","关闭工具",()=>s.Detach());
        int width=w.Width;
        if(width>=470)tools.AddRange([prev,new("pos",board?$"{s.BoardPage.Value}/12":s.PageText.Value,()=>{},Kind:"counter"),next,browse,pen,
            B("highlight","荧光笔",()=>s.Mode(InkMode.Highlighter,0xffffd54f),s.Tool.Value=="Highlighter",ink),eraser,undo,B("redo","重做",s.Redo,false,ink),whiteboard,more,close]);
        else if(width>=326)tools.AddRange([prev,next,browse,pen,eraser,undo,whiteboard,more,close]);
        else if(width>=220)tools.AddRange([prev,next,browse,pen,more,close]);
        else if(width>=140)tools.AddRange([browse,pen,more,close]);
        else if(width>=100)tools.AddRange([pen,more,close]);
        else tools.AddRange([more,close]);
        const int gap=4,margin=6,y=8,h=36;
        bool counter=tools.Any(b=>b.Key=="pos");int fixedWidth=counter?58:0,buttons=tools.Count-(counter?1:0);
        int slot=Math.Clamp((width-2*margin-gap*(tools.Count-1)-fixedWidth)/buttons,1,38);
        int total=buttons*slot+fixedWidth+gap*(tools.Count-1);int x=Math.Max(0,(width-total)/2);
        foreach(var b in tools)
        {
            int cw=b.Key=="pos"?fixedWidth:slot;
            // Native label kept only for current page; controls are all named icon buttons.
            if(b.Key=="pos")w.Add(new(b.Key,"counter",b.Text,x,y+9,cw,22));
            else w.Add(new(b.Key,b.Kind,b.Text,x,y,cw,h,b.Click,Selected:b.Selected,Enabled:b.Enabled,IconOnly:true,IconVariant:b.Key=="pen"?PenKey(current):null));
            x+=cw+gap;
        }
    }
    // Only shown when the Windows shell cannot register a tray icon; no settings or document page.
    internal static void ControlPanel(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w,18);l.Text("title","PPT 批注助手","title",34);l.Text("notice",s.Notice.Value,"muted",50);
        l.Row(B("resume","恢复检测",s.ResumeWatching),B("pause","暂停",s.PauseWatching),B("exit","退出",s.Exit,kind:"danger"));
    }
    internal static void Overview(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w);l.Text("title",$"幻灯片总览 · 第 {s.OverviewPage.Value+1} 组","title",32);l.Row(B("back","上一组",()=>s.ThumbTurn(-1)),B("forward","下一组",()=>s.ThumbTurn(1)));l.Field("jump",s.JumpText);l.Row(B("go","跳转至页码",()=>{if(int.TryParse(s.JumpText.Value,out int page))s.Jump(page);}));
        l.Grid(w.Width>=620?3:2,120,s.Thumbs.Value.Select(t=>new Layout.Button("thumb:"+t.Page,"幻灯片 "+t.Page,()=>s.Jump(t.Page),Image:t.Image)).ToArray());
    }
}
