using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using QBank.Rendering;
namespace QBank.Lecture;

public record NativePage(FrameworkElement Content,double Height,string Geometry)
{
    public bool HasMissingResources {get;init;}
}
public sealed class NativeQuestionRenderer(CenterClient center)
{
    private readonly Dictionary<string,ImageSource?> media=new();
    private readonly Dictionary<string,ImageSource?> formulas=new();
    private static readonly Regex ImageToken=new(@"!\[([^\]]*)\]\(([^)]+)\)",RegexOptions.CultureInvariant);
    public async Task<NativePage> Build(Question q,string view,int number,CancellationToken ct=default,LessonStep? step=null)
    {
        var sections=new List<(string Label,string Text,QTextParser.Profile Profile)>();
        void Add(string label,string? text)=>sections.Add((label,text??"",QTextParser.Profile.Block));
        if(q.History is {Verified:false})
        {
            Add("历史题面不可验证",q.Stem);
        }
        else if(step is not null)
        {
            if(step.ShowMaterial&&!string.IsNullOrWhiteSpace(q.Material))Add("材料",q.Material);
            string title=string.IsNullOrWhiteSpace(step.Title)?step.Type:step.Title;
            if(step.IsKeyPoint)title="重点 · "+title;
            switch(step.Type)
            {
                case "STEM":
                    Add(title,string.IsNullOrWhiteSpace(step.Text)?q.Stem:step.Text);break;
                case "OPTION":
                    var chosen=q.Choices().FirstOrDefault(x=>x.Key==step.OptionKey);
                    Add(title,string.IsNullOrEmpty(chosen.Key)?"选项不可用":chosen.Text);
                    if(!string.IsNullOrWhiteSpace(step.Text)&&step.Text!=chosen.Text)Add("讲解内容",step.Text);
                    break;
                case "ANSWER":
                    Add(title,step.ShowAnswer?(string.IsNullOrWhiteSpace(step.Text)?q.Answer:step.Text):"本步骤设置为隐藏答案");
                    break;
                case "ANALYSIS":
                    Add(title,string.IsNullOrWhiteSpace(step.Text)?(step.ShowAnswer?q.Analysis:"本步骤未提供解析内容"):step.Text);
                    break;
                default:
                    Add(title,step.Text);break;
            }
            if(step.ShowAnswer&&step.Type!="ANSWER"&&!string.IsNullOrWhiteSpace(q.Answer))Add("参考答案",q.Answer);
            if(!string.IsNullOrWhiteSpace(step.Script))Add("讲稿",step.Script);
        }
        else
        {
            if(view=="question"||view=="material"){if(!string.IsNullOrWhiteSpace(q.Material))Add("材料",q.Material);}
            if(view=="question")
            {
                Add("题干",q.Stem);
                foreach(var o in q.Choices())Add(o.Key+".",o.Text);
            }
            if(view=="answer")Add("参考答案",q.Answer);
            if(view=="analysis")Add("解析",q.Analysis);
            if(view=="material"&&sections.Count==0)Add("材料","本题没有独立材料");
        }
        if(q.History is { } review && (!review.Verified||view is "answer" or "analysis"||step?.ShowAnswer==true))
        {
            Add("历史作答",string.IsNullOrWhiteSpace(review.UserAnswer)?"未作答":review.UserAnswer);
            Add("历史成绩",review.ScoreText);
        }        var docs=sections.Select(s=>(s.Label,Doc:QTextParser.Parse(s.Text,s.Profile))).ToArray();
        var formulaSpans=sections.SelectMany(s=>LatexSegmenter.Extract(s.Text)).DistinctBy(s=>FormulaContract.Key(s.Tex,s.Display)).ToArray();
        var pending=formulaSpans.Where(f=>!formulas.ContainsKey(FormulaContract.Key(f.Tex,f.Display))).ToArray();
        foreach(var batch in pending.Chunk(32))
        {
            try
            {
                var result=await center.Formulas(batch.Select(x=>new FormulaRequest(x.Tex,x.Display)),ct);
                foreach(var item in result.Items)
                {
                    if(!Regex.IsMatch(item.Key,"^[a-fA-F0-9]{64}$")||item.Status!="ready")continue;
                    try {formulas[item.Key]=NativeSvg.Parse(await center.FormulaSvg(item.Key,ct));}catch(OperationCanceledException){throw;}catch{formulas[item.Key]=null;}
                }
            }
            catch(OperationCanceledException){throw;}catch{/* render explicit formula source instead */}
        }
        foreach(var f in pending)formulas.TryAdd(FormulaContract.Key(f.Tex,f.Display),null);
        var imageSources=new HashSet<string>();
        foreach(var d in docs)foreach(var b in d.Doc.Blocks) Collect(b,imageSources);
        foreach(var src in imageSources)
        {
            if(media.ContainsKey(src))continue;
            try
            {
                var bytes=await center.Media(src,ct);
                var svg=bytes.Length>3&&Encoding.UTF8.GetString(bytes.AsSpan(0,Math.Min(120,bytes.Length))).Contains("<svg",StringComparison.Ordinal);
                if(svg)media[src]=NativeSvg.Parse(Encoding.UTF8.GetString(bytes));
                else
                {
                    using var ms=new MemoryStream(bytes);
                    var bitmap=new BitmapImage();bitmap.BeginInit();bitmap.CacheOption=BitmapCacheOption.OnLoad;bitmap.DecodePixelWidth=1600;bitmap.StreamSource=ms;bitmap.EndInit();bitmap.Freeze();
                    media[src]=bitmap;
                }
            }
            catch(OperationCanceledException){throw;}catch{media[src]=null;}
        }
        var panel=new StackPanel{Width=Contract.Width,Background=Brushes.White};
        TextOptions.SetTextFormattingMode(panel,TextFormattingMode.Ideal);
        panel.Children.Add(Heading($"第 {number} 题 · {(q.History is {Verified:false}?"历史快照不可验证":QuestionType(q.Type))}",24));
        if(q.History is not null)panel.Children.Add(Heading(q.History.Verified?(q.History.ServerFrozenLegacy?"历史作答回看 · 服务端冻结原文（旧格式）":"历史作答回看 · 已校验冻结快照"):"历史作答回看 · 仅显示记录原有作答与分数",16));
        foreach(var d in docs)
        {
            if(Regex.IsMatch(d.Label,@"^[A-Za-z0-9]+\.$") && view=="question")panel.Children.Add(RenderChoice(d.Label,d.Doc.Blocks));
            else
            {
                panel.Children.Add(Heading(d.Label,18));
                foreach(var b in d.Doc.Blocks)panel.Children.Add(RenderBlock(b));
            }
        }
        panel.Measure(new Size(Contract.Width,double.PositiveInfinity));
        var height=Math.Max(563,Math.Ceiling(panel.DesiredSize.Height+16));
        panel.MinHeight=height;
        panel.Measure(new Size(Contract.Width,double.PositiveInfinity));
        panel.Arrange(new Rect(0,0,Contract.Width,height));
        // Native layout key includes actual geometry and resource availability/dimensions.
        var stamp="choice-row-v2|"+string.Join("|",panel.Children.Cast<UIElement>().Select(x=>Math.Ceiling(x.DesiredSize.Height).ToString(CultureInfo.InvariantCulture)))+
            "|"+string.Join("|",imageSources.Order().Select(x=>x+":"+Dim(media.GetValueOrDefault(x))))+
            "|"+string.Join("|",formulaSpans.Select(x=>FormulaContract.Key(x.Tex,x.Display)+":"+Dim(formulas.GetValueOrDefault(FormulaContract.Key(x.Tex,x.Display)))))+
            "|"+height.ToString(CultureInfo.InvariantCulture);
        string hash=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(stamp)))[..20];
        return new NativePage(panel,height,hash){HasMissingResources=imageSources.Any(src=>media.GetValueOrDefault(src) is null)||formulaSpans.Any(f=>formulas.GetValueOrDefault(FormulaContract.Key(f.Tex,f.Display)) is null)};
    }
    private static string Dim(ImageSource? i)=>i is null?"missing":Math.Round(i.Width,3).ToString(CultureInfo.InvariantCulture)+"x"+Math.Round(i.Height,3).ToString(CultureInfo.InvariantCulture);
    public static string QuestionType(string type)=>type switch {"single"=>"单选","multiple" or "multi"=>"多选","uncertain"=>"不定项","judge" or "truefalse"=>"判断","fill"=>"填空","subjective"=>"主观题","matching"=>"配对","ordering"=>"排序",_=>type};
    private static void Collect(QTextParser.Block block,HashSet<string> images)
    {
        void Raw(string text){foreach(Match m in ImageToken.Matches(text))images.Add(m.Groups[2].Value);}
        switch(block)
        {
            case QTextParser.Block.Image i:images.Add(i.Value.Src);break;
            case QTextParser.Block.Paragraph p:Raw(p.Raw);break;
            case QTextParser.Block.Heading p:Raw(p.Raw);break;
            case QTextParser.Block.Quote p:Raw(p.Raw);break;
            case QTextParser.Block.ListBlock l:foreach(var item in l.Items)Raw(item);break;
            case QTextParser.Block.Table t:foreach(var r in t.Value.Rows)foreach(var c in r)Raw(c);break;
        }
    }
    private static TextBlock Text(string value,double size=22) =>new(){Text=value??"",FontFamily=new FontFamily("Microsoft YaHei UI"),FontSize=size,Foreground=Brushes.Black,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,3,0,5),LineHeight=size*1.5};
    private static FrameworkElement Heading(string value,double size)
    {var t=Text(value,size);t.FontWeight=FontWeights.SemiBold;t.Foreground=new SolidColorBrush(Color.FromRgb(65,57,91));t.Margin=new Thickness(48,18,48,4);return t;}
    private FrameworkElement RenderBlock(QTextParser.Block block)
    {
        FrameworkElement content=block switch
        {
            QTextParser.Block.Paragraph p=>Rich(p.Raw),
            QTextParser.Block.Heading p=>Rich(p.Raw,Math.Max(22,29-p.Level*2),true),
            QTextParser.Block.Quote p=>Rich("▏ "+p.Raw),
            QTextParser.Block.Image i=>ImageFor(i.Value.Src,i.Value.Alt,880,430),
            QTextParser.Block.ListBlock l=>ListFor(l),
            QTextParser.Block.Table table=>TableFor(table.Value),
            QTextParser.Block.Code code=>Text(code.Value,18),
            QTextParser.Block.Divider=>new Border{Height=1,Background=Brushes.LightGray,Margin=new Thickness(0,6,0,6)},
            _=>Text("（不支持的内容）")
        };
        content.Margin=new Thickness(48,4,48,5);return content;
    }
    private FrameworkElement RenderChoice(string label,IEnumerable<QTextParser.Block> blocks)
    {
        var row=new Grid{Margin=new Thickness(48,4,48,5)};
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto,MinWidth=38});
        row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        var tag=Text(label);tag.FontWeight=FontWeights.SemiBold;tag.VerticalAlignment=VerticalAlignment.Top;
        tag.Margin=new Thickness(0,4,8,5);
        row.Children.Add(tag);
        var content=new StackPanel();Grid.SetColumn(content,1);row.Children.Add(content);
        foreach(var block in blocks)
        {
            var element=RenderBlock(block); element.Margin=new Thickness(0,4,0,5);
            if(element is Image image){image.MaxWidth=Contract.Width-150;}
            content.Children.Add(element);
        }
        return row;
    }
    private FrameworkElement ListFor(QTextParser.Block.ListBlock l)
    {var panel=new StackPanel();int n=l.Start;foreach(var item in l.Items)panel.Children.Add(Rich((l.Ordered?(n++)+". ":"• ")+item));return panel;}
    private FrameworkElement TableFor(QTextParser.TableNode table)
    {
        int cols=table.Rows.Count==0?1:Math.Max(1,table.Rows.Max(r=>r.Count));
        var g=new Grid();
        for(int c=0;c<cols;c++)g.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        for(int r=0;r<table.Rows.Count;r++)
        {
            g.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
            for(int c=0;c<table.Rows[r].Count;c++)
            {
                var b=new Border{BorderBrush=Brushes.LightGray,BorderThickness=new Thickness(.5),Padding=new Thickness(5),Background=r==0?Brushes.WhiteSmoke:Brushes.White,Child=Rich(table.Rows[r][c],18,r==0)};
                Grid.SetRow(b,r);Grid.SetColumn(b,c);g.Children.Add(b);
            }
        }
        return g;
    }
    private FrameworkElement Rich(string raw,double size=22,bool bold=false)
    {
        var t=Text("",size); t.FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal;
        var tokens=new List<(int Start,int Length,string Kind,string Data,string Alt,bool Display)>();
        foreach(Match m in ImageToken.Matches(raw))tokens.Add((m.Index,m.Length,"img",m.Groups[2].Value,m.Groups[1].Value,false));
        foreach(var f in LatexSegmenter.Extract(raw))tokens.Add((f.Start,f.Raw.Length,"tex",FormulaContract.Key(f.Tex,f.Display),f.Raw,f.Display));
        int pos=0;
        foreach(var tok in tokens.OrderBy(x=>x.Start))
        {
            if(tok.Start<pos)continue;
            if(tok.Start>pos)AddText(t,raw[pos..tok.Start]);
            if(tok.Kind=="img")
            {
                var im=ImageFor(tok.Data,tok.Alt,850,420);
                t.Inlines.Add(new LineBreak());t.Inlines.Add(new InlineUIContainer(im));t.Inlines.Add(new LineBreak());
            }
            else if(formulas.GetValueOrDefault(tok.Data) is ImageSource img)
            {
                double ratio=img.Width/Math.Max(img.Height,.001);double h=tok.Display?Math.Clamp(size*1.8,30,65):size*1.15;
                var image=new Image{Source=img,Height=h,Width=Math.Min(850,h*ratio),Stretch=Stretch.Uniform,ToolTip=tok.Alt};
                if(tok.Display)t.Inlines.Add(new LineBreak());
                t.Inlines.Add(new InlineUIContainer(image){BaselineAlignment=BaselineAlignment.Center});
                if(tok.Display)t.Inlines.Add(new LineBreak());
            }
            else t.Inlines.Add(new Run("【公式原文 "+tok.Alt+"】"){Foreground=new SolidColorBrush(Color.FromRgb(104,70,40)),ToolTip="矢量公式未能生成或不受支持"});
            pos=tok.Start+tok.Length;
        }
        if(pos<raw.Length)AddText(t,raw[pos..]);return t;
    }
    private static void AddText(TextBlock t,string raw)
    {
        // Native inline formatting; unrecognised content remains literal text.
        var chunks=Regex.Split(raw,@"(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60|~~[^~\n]+~~)");
        foreach(var s in chunks)
        {
            if(s.Length==0)continue;
            if(s.StartsWith("**")&&s.EndsWith("**"))t.Inlines.Add(new Run(s[2..^2]){FontWeight=FontWeights.Bold});
            else if(s.StartsWith('‘')&&s.EndsWith('’'))t.Inlines.Add(new Run(s)); // punctuation remains intact
            else if(s[0]==(char)96&&s[^1]==(char)96)t.Inlines.Add(new Run(s[1..^1]){FontFamily=new FontFamily("Consolas")});
            else if(s.StartsWith("~~")&&s.EndsWith("~~"))t.Inlines.Add(new Run(s[2..^2]){TextDecorations=TextDecorations.Strikethrough});
            else t.Inlines.Add(new Run(s));
        }
    }
    private FrameworkElement ImageFor(string src,string alt,double maxW,double maxH)
    {
        if(media.GetValueOrDefault(src) is not ImageSource im)return Text("【图片未能加载："+(string.IsNullOrWhiteSpace(alt)?src:alt)+"】",18);
        double w=im.Width,h=im.Height;double scale=Math.Min(1,Math.Min(maxW/Math.Max(w,1),maxH/Math.Max(h,1)));
        return new Image{Source=im,Width=Math.Max(1,w*scale),Height=Math.Max(1,h*scale),Stretch=Stretch.Uniform,HorizontalAlignment=HorizontalAlignment.Left,ToolTip=alt};
    }
}
