using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QBank.Rendering;

StudyExportJobProbe.Run();
if (args is ["--jobs-only"]) return;
var qa = args[0];
var desktop = args[1];
var bin = Path.Combine(desktop, "bin");
var fonts = Path.Combine(desktop, "fonts");
Directory.CreateDirectory(Path.Combine(qa, "rendering", "templates"));
foreach (var file in Directory.GetFiles(Path.Combine(desktop, "templates")))
    File.Copy(file, Path.Combine(qa, "rendering", "templates", Path.GetFileName(file)), true);
Directory.SetCurrentDirectory(qa);
var options = new RenderingOptions
{
    CacheDirectory = Path.Combine(qa, "isolated-cache"),
    TypstPath = Path.Combine(bin, "typst.exe"),
    RatexSvgPath = Path.Combine(bin, "render-svg.exe"),
    FontsDirectory = fonts,
    UnicodeFontPath = Path.Combine(fonts, "NotoSansSC-Regular.otf"),
    TypstTimeoutSeconds = 120,
};
var process = new RendererProcess();
var formulas = new RatexFormulaRenderer(options, process, new FileFormulaCache(options));
var renderer = new TypstPaperRenderer(options, process, formulas, new PaperFingerprint(), new PaperRenderModelBuilder());
if (!renderer.IsAvailable) throw new Exception("Typst unavailable");

string Hash(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
void Save(string path, object data) => File.WriteAllText(path, JsonSerializer.Serialize(data, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
void Require(bool ok, string label) { if (!ok) throw new Exception(label); Console.WriteLine("PASS "+label); }
void Reject(Action operation, string label)
{
    try { operation(); } catch (ArgumentException) { Console.WriteLine("PASS "+label); return; }
    throw new Exception("Expected rejection: "+label);
}

var diagramContent = """<svg xmlns="http://www.w3.org/2000/svg" width="300" height="130"><rect x="10" y="10" width="280" height="110" fill="#f1ecfa" stroke="#7664a0"/><circle cx="55" cy="65" r="35" fill="#7664a0"/><rect x="110" y="45" width="150" height="30" fill="#4176aa"/></svg>""";
var diagram = Path.Combine(qa, "cross-diagram.svg");
File.WriteAllText(diagram, diagramContent, new UTF8Encoding(false));
const string mediaRef = "/v1/files/m6-synthetic-diagram";
var media = new Dictionary<string,string> { [mediaRef] = Hash(diagramContent) };
Task<string?> Resolve(string account, string reference, CancellationToken ct) =>
    Task.FromResult<string?>(account == "M6-synthetic" && reference == mediaRef ? diagram : null);

string table = "| 行号 | 指标 | 数量 |\n|---|---|---|\n" + string.Join("\n", Enumerable.Range(1,52).Select(i=>$"| ROW_A_{i:D2} | 测试指标{i} | {i*11} |"));
string material = $"MATERIAL_A 合成跨卷材料。\n\n{table}\n\n![合成图片]({mediaRef})\n\n公式：$$x^2+\\frac{{1}}{{3}}$$";
var a1 = new PaperSourceQuestion { Gid="same-question", Type="single", Material=material, Stem="PAPER_A_Q01 第一历史版本。",
    OptionsJson="""[{"text":"合成选择甲","correct":true,"note":"HIDDEN_OPTION_MARK"},{"text":"合成选择乙","correct":false}]""",
    Answer="SECRET_A1", Analysis="EXPLAIN_A1 合成解析", GradingJson="""{"points":[{"text":"HIDDEN_GRADING_MARK"}]}""", Score=1 };
var a2 = new PaperSourceQuestion { Gid="second-question", Type="order", Material=material, Stem="PAPER_A_Q02 与前题共用材料。",
    ResponseJson="""{"fragments":[{"text":"合成片段甲","correct":true,"hidden":"HIDDEN_FRAGMENT_MARK"},{"text":"合成片段乙"}],"correctOrder":["HIDDEN_ORDER_MARK"]}""",
    Answer="SECRET_A2", Analysis="EXPLAIN_A2 合成解析", Score=1 };
var b1 = new PaperSourceQuestion { Gid="same-question", Type="subjective", Material="MATERIAL_B 来源卷乙。",
    Stem="PAPER_B_Q01 第二历史版本。\n\n"+string.Join("\n\n", Enumerable.Range(1,13).Select(i=>$"ROW_B_{i:D2} 这是合成的历史快照文本，用来检查跨页、中文与题序。")),
    ResponseJson="""{"lines":5,"grading":"HIDDEN_RESPONSE_MARK"}""", Answer="SECRET_B1", Analysis="EXPLAIN_B1 合成解析", Score=4 };
StudyExportQuestion Item(string record,int position,int rev,PaperSourceQuestion q,IReadOnlyDictionary<string,string> resources) =>
    new(record,position,rev,Hash($"{record}:{position}:{rev}:{q.Gid}"),q,resources);
var items = new[] { Item("record-a",0,1,a1,media),Item("record-a",1,1,a2,media),
    Item("record-b",0,2,b1,new Dictionary<string,string>()) };
var redo = StudyExportProjection.CreatePaper(items,false);
var review = StudyExportProjection.CreatePaper(items,true);
var redoJson=JsonSerializer.Serialize(redo);
Save(Path.Combine(qa,"redo-projection.json"),redo);
Save(Path.Combine(qa,"review-projection.json"),review);
Require(!new[]{"SECRET_","EXPLAIN_","HIDDEN_"}.Any(redoJson.Contains),"重做卷输入模型无答案、解析、评分及隐藏标志");
Require(redo.Questions.Count==3 && redo.Questions[0].Material.StartsWith("材料 1\n") &&
        redo.Questions[1].Material=="材料 1（见前文）" && redo.Questions[2].Material.StartsWith("材料 2\n"),"共用材料一次显示且题次顺序稳定");
Require(redo.Gid==StudyExportProjection.CreatePaper(items,false).Gid &&
        redo.Gid!=StudyExportProjection.CreatePaper(items.Reverse().ToArray(),false).Gid &&
        redo.Gid!=review.Gid,"投影指纹覆盖选择顺序/可见字段");
Reject(()=>StudyExportProjection.CreatePaper([items[0] with { MediaSha256=new Dictionary<string,string>() }],false),"缺图预检拒绝");
Reject(()=>StudyExportProjection.CreatePaper([items[0] with { Question=a1 with { Material="![外部](https://invalid.example/x.png)" }, MediaSha256=new Dictionary<string,string>{{"https://invalid.example/x.png",Hash("invalid")}} }],false),"禁止任意远程图像 URL");
Reject(()=>StudyExportProjection.CreatePaper([items[0],items[1] with { MediaSha256=new Dictionary<string,string>{{mediaRef,Hash("changed historical bytes")}} }],false),"同一引用不同历史媒体哈希不静默混用");
Reject(()=>StudyExportProjection.CreatePaper([items[0],items[0]],false),"相同历史题次重复选择拒绝");
Reject(()=>StudyExportProjection.CreatePaper([items[0] with { Question=a1 with { OptionsJson="""[{"text":{"hidden":"HIDDEN_NESTED_OPTION"}}]""" } }],false),"畸形选项不能将隐藏对象转成题面");
Reject(()=>StudyExportProjection.CreatePaper([items[0] with { Question=a1 with { Material="[图片](/v1/files/m6-synthetic-diagram)" } }],false),"未支持图片引用语法明确拒绝");

foreach (var (mode,source,name) in new[] { (AnswerModes.Student,redo,"redo"),(AnswerModes.Practice,review,"review") })
{
    var artifact = await renderer.RenderAsync("M6-synthetic",source,mode,imageResolver:Resolve);
    File.Copy(artifact.PdfPath,Path.Combine(qa,name+".pdf"),true);
    Require(artifact.PageCount >= 3 && artifact.PagePaths.All(p=>new FileInfo(p).Length>=5000),$"{name} 真实 Typst PDF / SVG {artifact.PageCount} 页");
}

// 所有输入均为原始完整段落；除自然段外不预拆分页。右侧明显短于左侧以检查续页留空。
var assets = Path.Combine(qa,"assets"); Directory.CreateDirectory(assets);
string tall = """<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2000"><rect width="400" height="2000" fill="#f1ecfa"/><rect x="30" y="30" width="340" height="1940" fill="#eee7f8" stroke="#7664a0" stroke-width="8"/><path d="M80 160H320M80 1000H320M80 1840H320" stroke="#594777" stroke-width="10"/></svg>""";
string narrow = """<svg xmlns="http://www.w3.org/2000/svg" width="1" height="4000"><rect width="1" height="4000" fill="#7664a0"/></svg>""";
string Asset(string svg) { var name=Hash(svg)+".svg"; File.WriteAllText(Path.Combine(assets,name),svg,new UTF8Encoding(false)); return "assets/"+name; }
var tallPath=Asset(tall); var narrowPath=Asset(narrow);
object T(string text)=>new { type="text",text };
object I(string id,string path)=>new {type="image",id,path};
object Row(object[] left,object[] right)=>new {left,right};
var rows=new List<object>();
for(int i=1;i<=15;i++)
    rows.Add(Row([T($"SHORTL{i:D2} 合成词面内容，页内行组需整体移动。")],[T($"SHORTR{i:D2} 合成释义及用法。")]));
var expectedLeft=Enumerable.Range(1,180).Select(i=>$"LONGA{i:D4}").ToArray();
var expectedRight=Enumerable.Range(1,45).Select(i=>$"LONGB{i:D4}").ToArray();
string left=string.Join(" ",expectedLeft.Select(t=>t+" 未预拆的合成长文本，必须连续完整地经过测量和分页。"));
string right=string.Join(" ",expectedRight.Select(t=>t+" 逐页编号和释义内容对应保持完整。"));
rows.Add(Row([T(left),T("LONGTAIL 原始第二段，分页顺序保持。")],[T(right)]));
rows.Add(Row([I("tall-visible",tallPath)],[T("IMAGERIGHT 高图缩放核验，图片一页内不可拆。")]));
rows.Add(Row([T("LASTLEFT 尾行必须存在。")],[T("LASTRIGHT 尾行释义。")]));
Save(Path.Combine(qa,"fixture.json"),new{title="M6 合成 A4 对折样本",rows});
Save(Path.Combine(qa,"fold-expect.json"),new{expectedLeft,expectedRight});
Save(Path.Combine(qa,"fold-unreadable.json"),new {title="M6 不可辨认图预检",rows=new[]{Row([I("too-thin",narrowPath)],[T("短栏")])}});
Save(Path.Combine(qa,"fold-missing.json"),new {title="M6 缺图预检",rows=new[]{Row([I("missing","assets/"+Hash("missing")+".svg")],[T("短栏")])}});
Save(Path.Combine(qa,"fold-invalid.json"),new {title="M6 非内部路径预检",rows=new[]{Row([I("untrusted","../outside.svg")],[T("短栏")])}});
Console.WriteLine($"RAW FOLD FIXTURE: rows={rows.Count}, single long paragraph={left.Length} chars, left tokens={expectedLeft.Length}, right tokens={expectedRight.Length}");
