namespace QBank.Lecture.Assistant;

internal static class AssistantView
{
    sealed class Layout
    {
        readonly NativeWindow window;readonly int margin;int y;internal Layout(NativeWindow window,int margin=24){this.window=window;this.margin=margin;y=margin;} int W=>window.Width-2*margin;
        internal void Text(string key,string text,string kind="muted",int h=24){window.Add(new(key,kind,text,margin,y,W,h));y+=h+4;}
        internal void Field(string key,State<string> value,bool secret=false){window.Add(new(key+":frame","fieldframe","",margin,y,W,34,()=>window.FocusField(key)));window.Add(new(key,secret?"password":"edit",value.Value,margin+8,y+7,W-16,21,Changed:v=>value.Value=v));y+=40;}
        internal record Button(string Key,string Text,Action Click,bool Selected=false,bool Enabled=true,byte[]? Image=null,string Kind="button",bool IconOnly=false);
        internal void Row(params Button[] buttons)
        {
            if(buttons.Length==0)return;int w=(W-6*(buttons.Length-1))/buttons.Length;
            for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,b.Kind,b.Text,margin+i*(w+6),y,w,34,b.Click,Selected:b.Selected,Enabled:b.Enabled,Image:b.Image,IconOnly:b.IconOnly));}y+=40;
        }
        internal void Grid(int columns,int height,params Button[] buttons)
        {
            if(buttons.Length==0)return;int w=(W-(columns-1)*6)/columns;
            for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,b.Kind,b.Text,margin+(i%columns)*(w+6),y+(i/columns)*(height+6),w,height,b.Click,Selected:b.Selected,Enabled:b.Enabled,Image:b.Image,IconOnly:b.IconOnly));}
            y+=((buttons.Length+columns-1)/columns)*(height+6);
        }
        internal void Icons(int columns,int height,params Button[] buttons)=>Grid(columns,height,buttons.Select(b=>b with{IconOnly=true}).ToArray());
        internal void Pivot(params Button[] buttons){int width=Math.Min(132,(W-6*(buttons.Length-1))/buttons.Length);for(int i=0;i<buttons.Length;i++){var b=buttons[i];window.Add(new(b.Key,"pivot",b.Text,margin+i*(width+6),y,width,34,b.Click,Selected:b.Selected,Enabled:b.Enabled));}y+=40;} internal void Gap()=>y+=8;
    }
    static Layout.Button B(string key,string text,Action a,bool selected=false,bool enable=true,string kind="button")=>new(key,text,a,selected,enable,Kind:kind=="button"&&selected?"choice":kind);
    static Layout.Button[] Pens(AssistantState s)=>[
        B("browse","浏览",()=>s.Mode(InkMode.Browse),s.Tool.Value is "Browse" or "浏览"),B("red","红笔",()=>s.Mode(InkMode.Pen,0xffdc2626),s.Tool.Value=="Pen"&&s.PenColor.Value==0xffdc2626),B("blue","蓝笔",()=>s.Mode(InkMode.Pen,0xff2563eb),s.Tool.Value=="Pen"&&s.PenColor.Value==0xff2563eb),B("purple","紫笔",()=>s.Mode(InkMode.Pen,0xff7664a0),s.Tool.Value=="Pen"&&s.PenColor.Value==0xff7664a0),
        B("highlight","荧光笔",()=>s.Mode(InkMode.Highlighter,0xffffd54f),s.Tool.Value=="Highlighter",s.HasOverlay.Value),B("eraser","橡皮",()=>s.Mode(InkMode.Eraser),s.Tool.Value=="Eraser"),B("undo","撤销",s.Undo,false,s.HasOverlay.Value),B("redo","重做",s.Redo,false,s.HasOverlay.Value),
        B("spot","聚光",()=>s.Mode(InkMode.Spotlight),s.Tool.Value=="Spotlight",s.HasOverlay.Value),B("laser","激光",()=>s.Mode(InkMode.Laser),s.Tool.Value=="Laser",s.HasOverlay.Value),B("curtain","遮幕",()=>s.Mode(InkMode.Curtain),s.Tool.Value=="Curtain",s.HasOverlay.Value),B("zoom","框选放大",s.Zoom,false,s.HasOverlay.Value&&!s.BoardVisible.Value),B("clear","清屏",s.Clear,kind:"danger"),B("black","黑屏 / 恢复",()=>s.Blank()),B("white","白屏 / 恢复",()=>s.Blank(true))];
    static void Nav(AssistantState s,Layout l,int cols)
    {
        l.Text("pos",s.PageText.Value,"counter",23);l.Icons(cols,38,B("prev","上一页",()=>s.Navigate(-1)),B("next","下一页",()=>s.Navigate(1)),B("overview","缩略图目录",s.Overview),B("board",s.BoardVisible.Value?"返回幻灯片":"白板",s.ToggleBoard,s.BoardVisible.Value,s.HasOverlay.Value));
        if(s.BoardVisible.Value){l.Text("boardpos",$"{s.BoardPage.Value}/12","counter",23);l.Icons(2,38,B("prevboard","上一板",()=>s.BoardTurn(-1)),B("nextboard","下一板",()=>s.BoardTurn(1)));}
        l.Icons(cols,38,B("capture","截图 PNG",s.Screenshot));l.Text("clock",s.Clock.Value,"clock",30);l.Icons(cols,38,B("timerreset","重置计时",s.TimerReset),B("timertoggle",s.TimerRunning?"暂停计时":"开始计时",s.TimerToggle,s.TimerRunning),B("end","结束放映",s.End,kind:"danger"),B("detach","关闭工具",()=>s.Detach()));
    }
    // Only shown when the Windows shell cannot register a tray icon.
    internal static void ControlPanel(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w,18);l.Text("title","PPT 批注助手","title",34);
        l.Text("notice",s.Notice.Value,"muted",50);
        l.Row(B("fallbacksettings","设置",s.OpenSettings),B("resume","恢复检测",s.ResumeWatching),B("exit","退出",s.Exit,kind:"danger"));
    }
    internal static void SettingsPanel(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w,24);l.Text("title","设置","title",34);
        l.Text("desc","仅在托盘管理偏好，不改变当前课件。");l.Gap();
        l.Text("hostlabel","自动识别 WPS / PowerPoint（优先接口）","section",23);
        l.Row(s.Hosts.Select(h=>B("settinghost:"+h,h=="KWPP.Application"?"WPS 演示":"PowerPoint",()=>s.SettingHost.Value=h,s.SettingHost.Value==h)).ToArray());
        if(s.Hosts.Length==0)l.Text("nohost","未检测到 PowerPoint / WPS");
        l.Gap();
        l.Text("timerlabel","默认倒计时（分钟，1–120）","section",23);l.Field("minutes",s.SettingMinutes);
        l.Gap();l.Row(B("cancelsettings","取消",w.Close),B("savesettings","保存设置",s.SaveSettings,true,kind:"accent"));
        if(s.SettingMessage.Value.Length>0)l.Text("settingmessage",s.SettingMessage.Value,"muted",44);
    }
    internal static void Rail(AssistantState s,NativeWindow w,bool left)
    {
        var l=new Layout(w,6);
        if(left){var pens=Pens(s);l.Icons(2,38,pens[..8]);l.Gap();l.Icons(2,38,pens[8..12]);l.Gap();l.Icons(2,38,pens[12..]);}else Nav(s,l,2);
    }
    internal static void Overview(AssistantState s,NativeWindow w)
    {
        var l=new Layout(w);l.Text("title",$"幻灯片总览 · 第 {s.OverviewPage.Value+1} 组","title",32);l.Row(B("back","上一组",()=>s.ThumbTurn(-1)),B("forward","下一组",()=>s.ThumbTurn(1)));l.Field("jump",s.JumpText);l.Row(B("go","跳转至页码",()=>{if(int.TryParse(s.JumpText.Value,out int page))s.Jump(page);}));
        l.Grid(w.Width>=620?3:2,120,s.Thumbs.Value.Select(t=>new Layout.Button("thumb:"+t.Page,"幻灯片 "+t.Page,()=>s.Jump(t.Page),Image:t.Image)).ToArray());
    }
}