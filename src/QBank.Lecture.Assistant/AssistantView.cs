namespace QBank.Lecture.Assistant;

internal static class AssistantView
{
    sealed class Layout
    {
        readonly NativeWindow window;readonly int margin;int y;internal Layout(NativeWindow window,int margin=14){this.window=window;this.margin=margin;y=margin;} int W=>window.Width-2*margin;
        internal void Text(string key,string text,string kind="muted",int h=24){window.Add(new(key,kind,text,margin,y,W,h));y+=h+4;}
        internal void Field(string key,State<string> value,bool secret=false){window.Add(new(key,secret?"password":"edit",value.Value,margin,y,W,32,Changed:v=>value.Value=v));y+=38;}
        internal record Button(string Key,string Text,Action Click,bool Selected=false,bool Enabled=true,byte[]? Image=null);
        internal void Row(params Button[] buttons)
        {
            if(buttons.Length==0)return;int w=(W-6*(buttons.Length-1))/buttons.Length;
            for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,"button",b.Text,margin+i*(w+6),y,w,34,b.Click,Selected:b.Selected,Enabled:b.Enabled,Image:b.Image));}y+=40;
        }
        internal void Grid(int columns,int height,params Button[] buttons)
        {
            if(buttons.Length==0)return;int w=(W-(columns-1)*6)/columns;
            for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,"button",b.Text,margin+(i%columns)*(w+6),y+(i/columns)*(height+6),w,height,b.Click,Selected:b.Selected,Enabled:b.Enabled,Image:b.Image));}
            y+=((buttons.Length+columns-1)/columns)*(height+6);
        }
        internal void Gap()=>y+=8;
    }
    static Layout.Button B(string key,string text,Action a,bool selected=false,bool enable=true)=>new(key,text,a,selected,enable);
    static Layout.Button[] Pens(AssistantState s)=>[
        B("browse","浏览",()=>s.Mode(InkMode.Browse),s.Tool.Value is "Browse" or "浏览"),B("red","红笔",()=>s.Mode(InkMode.Pen,0xffdc2626)),B("blue","蓝笔",()=>s.Mode(InkMode.Pen,0xff2563eb)),B("purple","紫笔",()=>s.Mode(InkMode.Pen,0xff7664a0)),
        B("highlight","荧光笔",()=>s.Mode(InkMode.Highlighter,0xffffd54f),s.Tool.Value=="Highlighter",s.HasOverlay.Value),B("eraser","橡皮",()=>s.Mode(InkMode.Eraser),s.Tool.Value=="Eraser"),B("undo","撤销",s.Undo,false,s.HasOverlay.Value),B("redo","重做",s.Redo,false,s.HasOverlay.Value),
        B("spot","聚光",()=>s.Mode(InkMode.Spotlight),s.Tool.Value=="Spotlight",s.HasOverlay.Value),B("laser","激光",()=>s.Mode(InkMode.Laser),s.Tool.Value=="Laser",s.HasOverlay.Value),B("curtain","遮幕",()=>s.Mode(InkMode.Curtain),s.Tool.Value=="Curtain",s.HasOverlay.Value),B("zoom","框选放大",s.Zoom,false,s.HasOverlay.Value&&!s.BoardVisible.Value),B("clear","清屏",s.Clear),B("black","黑屏 / 恢复",()=>s.Blank()),B("white","白屏 / 恢复",()=>s.Blank(true))];
    static void Nav(AssistantState s,Layout l,int cols)
    {
        l.Text("pos",s.PageText.Value,"title",29);l.Grid(cols,34,B("prev","上一页",()=>s.Navigate(-1)),B("next","下一页",()=>s.Navigate(1)),B("overview","缩略图目录",s.Overview),B("board",s.BoardVisible.Value?"返回幻灯片":"白板",s.ToggleBoard,s.BoardVisible.Value,s.HasOverlay.Value));
        if(s.BoardVisible.Value){l.Text("boardpos",$"白板 {s.BoardPage.Value}/12");l.Row(B("prevboard","上一板",()=>s.BoardTurn(-1)),B("nextboard","下一板",()=>s.BoardTurn(1)));}
        l.Row(B("capture","截图 PNG",s.Screenshot));l.Text("clock",s.Clock.Value,"title",30);l.Field("minutes",s.Minutes);l.Grid(cols,34,B("timerreset","设置计时",s.TimerReset),B("timertoggle","开始 / 暂停",s.TimerToggle),B("end","结束放映",s.End),B("detach","关闭工具",s.Detach));
    }
    internal static void ControlPanel(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w);l.Text("title","Fenbi · PPT 放映助手","title",32);l.Text("desc","Windows 原生控制 · 独立墨迹 · 按需导出");
        if(s.Connected.Value){l.Grid(3,34,Pens(s));Nav(s,l,2);l.Text("notice",s.Notice.Value,"muted",60);return;}
        l.Row(B("local","本地课件",()=>{s.Tab.Value=0;w.ResetScroll();},s.Tab.Value==0),B("center","题库导出",()=>{s.Tab.Value=1;w.ResetScroll();},s.Tab.Value==1));l.Gap();
        l.Text("hostlabel","演示软件");l.Row(s.Hosts.Select(h=>B(h,h=="KWPP.Application"?"WPS 演示":"PowerPoint 兼容接口",()=>s.Host.Value=h,s.Host.Value==h,!s.Busy.Value)).ToArray());
        if(s.Hosts.Length==0)l.Text("nohost","未检测到 PowerPoint / WPS");
        l.Gap();
        if(s.Tab.Value==0)
        {
            l.Text("pathlabel","已保存 PPTX");l.Field("path",s.PathField);
            l.Row(B("file","浏览文件",s.BrowseFile),B("open","打开并放映",()=>s.Connect(true),true,!s.Busy.Value),B("attach","连接",()=>s.Connect(false),false,!s.Busy.Value));
            l.Row(B("shows","列出正在放映的课件",s.ListShows));
            foreach(var name in s.RunningShows.Value)l.Row(B("show:"+name,Path.GetFileName(name),()=>{s.PathField.Value=name;s.Connect(false);}));
        }
        else
        {
            l.Text("originlabel","中心地址（远程 HTTPS）");l.Field("origin",s.Origin);l.Text("userlabel","账号");l.Field("user",s.User);l.Text("passwordlabel","密码（不保存）");l.Field("password",s.Password,true);l.Row(B("login","登录 / 兑换网页定位",s.Login,true,!s.Busy.Value));
            if(s.Papers.Value.Length>0)
            {
                var rows=s.Papers.Value.Where(p=>p.Name.Contains(s.Query.Value,StringComparison.OrdinalIgnoreCase)).ToArray();int group=Math.Min(s.PaperPage.Value,Math.Max(0,(rows.Length-1)/8));
                l.Text("paperlabel","已发布试卷 · 搜索");l.Field("query",s.Query);
                foreach(var p in rows.Skip(group*8).Take(8))l.Row(B("paper:"+p.Gid,(s.Selected.Value==p.Gid?"✓ ":"")+p.Name,()=>s.SelectPaper(p.Gid),s.Selected.Value==p.Gid));
                l.Row(B("pgprev","上一组",()=>s.PaperPage.Value=Math.Max(0,group-1)),B("pgnext",$"下一组 · {group+1}/{Math.Max(1,(rows.Length+7)/8)}",()=>s.PaperPage.Value=Math.Min(group+1,Math.Max(0,(rows.Length-1)/8))));
                if(s.Location?.Paper==s.Selected.Value&&s.Location.Question.Length>0)l.Row(B("target",(s.OnlyTarget.Value?"✓ ":"")+"仅导出定位题",()=>s.OnlyTarget.Value=!s.OnlyTarget.Value,s.OnlyTarget.Value));
                l.Row(B("answers",(s.Answers.Value?"✓ ":"")+"教师版：包含参考答案解析",()=>s.Answers.Value=!s.Answers.Value,s.Answers.Value));
                l.Row(B("steps",(s.Steps.Value?"✓ ":"")+"按可见讲稿步骤生成",()=>s.Steps.Value=!s.Steps.Value,s.Steps.Value));
                l.Row(B("export","导出 PPTX",()=>s.Export(false),true,!s.Busy.Value),B("exportplay","导出并放映",()=>s.Export(true),false,!s.Busy.Value),B("cancel","取消导出",s.Cancel,false,s.Busy.Value));
            }
        }
        l.Gap();l.Text("notice",s.Notice.Value,"muted",60);
    }
    internal static void Rail(AssistantState s,NativeWindow w,bool left)
    {
        var l=new Layout(w,6);l.Text("railtitle",left?"批注工具":"放映控制","title",30);
        if(left){l.Grid(1,32,Pens(s));}else Nav(s,l,1);
        l.Text("railnotice",s.Notice.Value,"muted",96);
    }
    internal static void Overview(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w);l.Text("title",$"幻灯片总览 · 第 {s.OverviewPage.Value+1} 组","title",32);l.Row(B("back","上一组",()=>s.ThumbTurn(-1)),B("forward","下一组",()=>s.ThumbTurn(1)));l.Field("jump",s.JumpText);l.Row(B("go","跳转至页码",()=>{if(int.TryParse(s.JumpText.Value,out int page))s.Jump(page);}));
        l.Grid(w.Width>=620?3:2,120,s.Thumbs.Value.Select(t=>new Layout.Button("thumb:"+t.Page,"幻灯片 "+t.Page,()=>s.Jump(t.Page),Image:t.Image)).ToArray());
    }
}