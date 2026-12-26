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
    static void PenClick(AssistantState s,NativeWindow w,InkMode mode,string key)
    {
        if(s.Tool.Value==mode.ToString())w.TogglePenPanel(s,mode,key);
        else {w.DismissPenPanel(false);s.SelectPen(mode);}
    }
    static void PenOptions(AssistantState s,NativeWindow? w,InkMode mode)
    {
        if(w==null)return;
        w.TogglePenPanel(s,mode,"more");
    }
    static void ChooseColor(AssistantState s,uint color)
    {
        s.SetPenColor(color);s.SelectPen(InkMode.Pen);
    }
    internal static NativeToolMenu.Entry[] More(AssistantState s,NativeWindow? w=null)
    {
        w??=s.ToolbarWindow;
        bool ink=s.HasOverlay.Value,board=s.BoardVisible.Value;
        return [
            new("放映",Children:[
                new(board?"上一板":"上一页",()=>Previous(s)),new(board?"下一板":"下一页",()=>Next(s)),
                new("缩略图目录",s.Overview),new(board?"返回幻灯片":"白板",s.ToggleBoard,ink,board),new("截图 PNG",s.Screenshot),new("结束放映",s.End)]),
            new("画笔与批注",Children:[
                new("浏览",()=>s.Mode(InkMode.Browse),true,s.Tool.Value is "Browse" or "浏览"),
                new("红笔",()=>ChooseColor(s,0xffdc2626),ink,s.Tool.Value=="Pen"&&s.PenColor.Value==0xffdc2626),
                new("蓝笔",()=>ChooseColor(s,0xff2563eb),ink,s.Tool.Value=="Pen"&&s.PenColor.Value==0xff2563eb),
                new("紫笔",()=>ChooseColor(s,0xff7664a0),ink,s.Tool.Value=="Pen"&&s.PenColor.Value==0xff7664a0),
                new("画笔选项…",()=>PenOptions(s,w,InkMode.Pen),ink),
                new("荧光笔",()=>s.SelectPen(InkMode.Highlighter),ink,s.Tool.Value=="Highlighter"),
                new("荧光笔选项…",()=>PenOptions(s,w,InkMode.Highlighter),ink),
                new("橡皮",()=>s.Mode(InkMode.Eraser),ink,s.Tool.Value=="Eraser"),
                new("撤销",s.Undo,s.CanUndo),new("重做",s.Redo,s.CanRedo),new("清屏",s.Clear,ink)]),
            new("辅助工具",Children:[
                new("聚光",()=>s.Mode(InkMode.Spotlight),ink,s.Tool.Value=="Spotlight"),
                new("激光",()=>s.Mode(InkMode.Laser),ink,s.Tool.Value=="Laser"),
                new("遮幕",()=>s.Mode(InkMode.Curtain),ink,s.Tool.Value=="Curtain"),
                new("框选放大",s.Zoom,ink&&!board),new("黑屏 / 恢复",()=>s.Blank()),new("白屏 / 恢复",()=>s.Blank(true))]),
            new("倒计时 "+s.Clock.Value+(s.ClockEnded.Value?" · 已到时":""),Children:[new(s.TimerRunning?"暂停计时":"开始计时",s.TimerToggle),new("重置计时",s.TimerReset),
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
        // First click activates writing; a second click on the selected tool opens
        // independent color/thickness controls without another permanent row.
        var pen=B("pen",PenName(current),()=>PenClick(s,w,InkMode.Pen,"pen"),s.Tool.Value=="Pen",ink);
        var eraser=B("eraser","橡皮",()=>s.Mode(InkMode.Eraser),s.Tool.Value=="Eraser",ink);
        var undo=B("undo","撤销",s.Undo,false,s.CanUndo);
        var whiteboard=B("board",board?"返回幻灯片":"白板",s.ToggleBoard,board,ink);
        var more=B("more","更多工具",()=>NativeToolMenu.Show(w.Handle,w.ControlHandle("more"),More(s,w)));
        var close=B("detach","关闭工具",()=>s.Detach());
        int width=w.Width;
        if(width>=470)tools.AddRange([prev,new("pos",board?$"{s.BoardPage.Value}/12":s.PageText.Value,()=>{},Kind:"counter"),next,browse,pen,
            B("highlight","荧光笔",()=>PenClick(s,w,InkMode.Highlighter,"highlight"),s.Tool.Value=="Highlighter",ink),eraser,undo,B("redo","重做",s.Redo,false,s.CanRedo),whiteboard,more,close]);
        else if(width>=326)tools.AddRange([prev,next,browse,pen,eraser,undo,whiteboard,more,close]);
        else if(width>=220)tools.AddRange([prev,next,browse,pen,more,close]);
        else if(width>=140)tools.AddRange([browse,pen,more,close]);
        else if(width>=100)tools.AddRange([pen,more,close]);
        else tools.AddRange([more,close]);
        // Four semantic groups: page, browse/write, history/whiteboard,
        // more/close. No separator strokes: their gaps have true zero alpha.
        static int Group(string key)=>key switch
        {
            "prev" or "pos" or "next"=>0,
            "browse" or "pen" or "highlight" or "eraser"=>1,
            "undo" or "redo" or "board"=>2,
            _=>3
        };
        int margin=Math.Min(6,Math.Max(0,(width-tools.Count)/2)),inner=Math.Min(4,Math.Max(0,(width-tools.Count-2*margin)/(tools.Count+1)));
        int groupGap=Math.Min(width>=470?12:8,Math.Max(inner,(width-tools.Count-2*margin)/(tools.Count+1)));
        const int y=8,h=36;
        int[] gaps=[..Enumerable.Range(1,tools.Count-1).Select(i=>Group(tools[i-1].Key)==Group(tools[i].Key)?inner:groupGap)];
        int gapSum=gaps.Sum(),fixedWidth=tools.Any(b=>b.Key=="pos")?58:0,buttons=tools.Count-(fixedWidth==0?0:1);
        int slot=Math.Clamp((width-2*margin-gapSum-fixedWidth)/buttons,1,38);
        int total=buttons*slot+fixedWidth+gapSum,x=Math.Max(0,(width-total)/2);
        for(int i=0;i<tools.Count;i++)
        {
            var b=tools[i];int cw=b.Key=="pos"?fixedWidth:slot;
            if(b.Key=="pos")w.Add(new(b.Key,"counter",b.Text,x,y+9,cw,22));
            else w.Add(new(b.Key,b.Kind,b.Text,x,y,cw,h,b.Click,Selected:b.Selected,Enabled:b.Enabled,IconOnly:true,
                SampleColor:b.Key=="pen"?current:b.Key=="highlight"?0xffffd54fu:null));
            x+=cw+(i<gaps.Length?gaps[i]:0);
        }
    }
    // Two independently selected rows; selection changes next stroke only.
    internal static void PenPanel(AssistantState s,NativeWindow w,InkMode mode)
    {
        int margin=10,gap=5,cell=Math.Max(1,(w.Width-2*margin-2*gap)/3);
        bool ordinary=mode==InkMode.Pen;
        w.Add(new("color-label","section","颜色",margin,4,w.Width-2*margin,20));
        if(ordinary)
        {
            var colors=new[]{("red","红色",0xffdc2626u),("blue","蓝色",0xff2563ebu),("purple","紫色",0xff7664a0u)};
            for(int i=0;i<colors.Length;i++)
            {
                var c=colors[i];bool selected=s.PenColor.Value==c.Item3;
                w.Add(new("color:"+c.Item1,"choice",c.Item2,margin+i*(cell+gap),25,cell,34,()=>s.SetPenColor(c.Item3),Selected:selected,SampleColor:c.Item3));
            }
        }
        else w.Add(new("color:yellow","choice","黄色",margin,25,cell,34,()=>{},Selected:true,SampleColor:0xffffd54fu));
        w.Add(new("thickness-label","section","粗细",margin,63,w.Width-2*margin,20));
        int thickness=(ordinary?s.PenThickness:s.HighlighterThickness).Value;
        var labels=new[]{"细","中","粗"};
        for(int i=0;i<labels.Length;i++)
        {
            int level=i;
            w.Add(new("width:"+i,"choice",labels[i],margin+i*(cell+gap),85,cell,34,()=>s.SetPenThickness(mode,level),
                Selected:thickness==i,SampleWidth:2+i*2));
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
