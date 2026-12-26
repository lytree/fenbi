using QBank.Rendering;

var qa = args[0];
var desktop = args[1];
var bin = Path.Combine(desktop, "bin");
var fonts = Path.Combine(desktop, "fonts");
Directory.CreateDirectory(Path.Combine(qa,"rendering","templates"));
foreach(var file in Directory.GetFiles(Path.Combine(desktop,"templates"))) File.Copy(file,Path.Combine(qa,"rendering","templates",Path.GetFileName(file)),true);
Directory.SetCurrentDirectory(qa);
var options = new RenderingOptions { CacheDirectory=Path.Combine(qa, "isolated-cache"), TypstPath=Path.Combine(bin,"typst.exe"), RatexSvgPath=Path.Combine(bin,"render-svg.exe"), FontsDirectory=fonts, UnicodeFontPath=Path.Combine(fonts,"NotoSansSC-Regular.otf") };
var process = new RendererProcess();
var formulas = new RatexFormulaRenderer(options,process,new FileFormulaCache(options));
var renderer = new TypstPaperRenderer(options,process,formulas,new PaperFingerprint(),new PaperRenderModelBuilder());
if(!renderer.IsAvailable) throw new Exception("Current desktop renderer unavailable");
var diagram = Path.Combine(qa,"sample.svg");
await File.WriteAllTextAsync(diagram,"""<svg xmlns="http://www.w3.org/2000/svg" width="300" height="130"><rect x="10" y="10" width="280" height="110" fill="#f1ecfa" stroke="#7664a0"/><circle cx="55" cy="65" r="35" fill="#7664a0"/><rect x="110" y="45" width="150" height="30" fill="#4176aa"/></svg>""");
Task<string?> Resolve(string account,string reference,CancellationToken ct) => Task.FromResult<string?>(account == "M0-synthetic" && reference == "/v1/files/m0-synthetic-diagram" ? diagram : null);
string table = "| 行号 | 指标 | 数量 |\n|---|---|---|\n" + string.Join("\n",Enumerable.Range(1,52).Select(i=>$"| ROW_A_{i:D2} | 测试指标{i} | {i*11} |"));
string materialA = "MATERIAL_A 合成跨页材料（来源卷甲），保留原快照。\n\n" + table + "\n\n![合成图片](/v1/files/m0-synthetic-diagram)\n\n公式：$$x^2+\\frac{1}{3}$$";
var sourceA=new [] {
 new PaperSourceQuestion{Gid="synthetic-a1",Position=1,Material=materialA,Stem="PAPER_A_Q01 根据上述合成资料选择。",OptionsJson="""["测试选项甲","测试选项乙","测试选项丙","测试选项丁"]""",Answer="SECRET_A1",Analysis="EXPLAIN_A1 合成解析",Score=1},
 new PaperSourceQuestion{Gid="synthetic-a2",Position=2,Stem="PAPER_A_Q02 共用前面材料及编号。",OptionsJson="""["测试甲","测试乙"]""",Answer="SECRET_A2",Analysis="EXPLAIN_A2 合成解析",Score=1}
};
var sourceB = new [] { new PaperSourceQuestion {Gid="synthetic-b1",Position=1, Material="MATERIAL_B 来源卷乙。", Stem="PAPER_B_Q01 合成主观题。\n\n" + string.Join("\n\n",Enumerable.Range(1,13).Select(i=>$"ROW_B_{i:D2} 这是合成的跨页文本，检查中文字体、页面编号与内容顺序，禁止静默漏题。")),Type="subjective",ResponseJson="""{"lines":5}""",Answer="SECRET_B1",Analysis="EXPLAIN_B1 合成客观结果",Score=4} };
var combined = new PaperSource { Gid="only-in-memory-m0-prototype",Name="M0 跨卷材料排版原型（合成）",Description="只验证现有渲染器，未在数据库中创建试卷或导出作业。",TotalScore=6,DurationMin=20,Questions=sourceA.Concat(sourceB.Select(q=>q with { Position=q.Position+2 })).ToArray() };
foreach(var mode in new[]{AnswerModes.Student,AnswerModes.Practice}){
 var artifact=await renderer.RenderAsync("M0-synthetic",combined,mode,imageResolver:Resolve);
 File.Copy(artifact.PdfPath,Path.Combine(qa,$"cross-{mode}.pdf"),true);
 Console.WriteLine($"RENDER {mode}: pages={artifact.PageCount} bytes={new FileInfo(artifact.PdfPath).Length}; SVGs={string.Join(",", artifact.PagePaths.Select(Path.GetFileName))}");
 if(artifact.PageCount<3 || artifact.PagePaths.Any(p=>new FileInfo(p).Length<5000)) throw new Exception("Pagination or missing preview");
}
var missing = new RenderingOptions { TypstPath=Path.Combine(qa,"not-installed-typst.exe"),CacheDirectory=Path.Combine(qa,"isolated-missing") };
var absent=new TypstPaperRenderer(missing,process,formulas,new PaperFingerprint(),new PaperRenderModelBuilder());
var service=new PaperExportService(absent);
var job=service.Start("M0-synthetic",combined,AnswerModes.Student);
if(absent.IsAvailable||job.Status!="failed"||job.ErrorCode!="RENDERER_UNAVAILABLE") throw new Exception("missing renderer incorrectly accepted");
Console.WriteLine($"MISSING: available={service.IsAvailable} status={job.Status} errorCode={job.ErrorCode}");
