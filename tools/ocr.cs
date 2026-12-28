#!/usr/bin/env dotnet run

#:package RapidOCRSharpOnnx@1.4.0
#:package Microsoft.ML.OnnxRuntime@1.32.0
#:package OpenCvSharp5@5.1.0.20261220
#:package OpenCvSharp5.runtime.win@5.1.0.20261220
#:package PDFtoImage@6.1.0

// ============================================================
// ocr.cs — RapidOCRSharpOnnx PP-OCRv6 多档位同图 A/B 对比
//            （复制自 G:\Code\Github\script\src\pdf\ocr-ab.cs）
//
// 用法:
//   dotnet run tools/ocr.cs -- <图片或PDF路径> [选项]
//
// 选项:
//   --models tiny,small,medium  要对比的模型档位（默认全部三档）
//   --page N                    仅 PDF：只处理第 N 页（1 基）
//   --dpi N                     PDF 渲染 DPI，默认 200
//   --out-dir <dir>             每个模型的结果另存为 <dir>/ocr-ab-<model>.txt
//   --diff-max N                与基准模型差异最多显示 N 行，默认 50
//   --models-dir <dir>          模型根目录（含 RapidOCR/onnx），默认见下
//   --help, -h                  显示帮助
//   --version                   显示版本
//
// 示例:
//   dotnet run tools/ocr.cs -- G:/path/test.png
//   dotnet run tools/ocr.cs -- sample.pdf --models tiny,small --dpi 150
//
// 退出码: 0 成功 / 1 一般错误 / 2 参数错误
// 模型: <模型根目录>/RapidOCR/onnx/PP-OCRv6/{det,rec}/PP-OCRv6_{det,rec}_{tiny,small,medium}.onnx
//   模型根目录查找顺序：--models-dir > 环境变量 OCR_MODELS_DIR >
//   G:/Code/Github/script/models（script 仓库） > 当前目录/models
// ============================================================

using System.Diagnostics;
using System.Text;
using OpenCvSharp;
using RapidOCRSharpOnnx;
using RapidOCRSharpOnnx.Configurations;
using RapidOCRSharpOnnx.Providers;
using RapidOCRSharpOnnx.Utils;

const string Version = "1.0.0";
const string Help = """
ocr — RapidOCRSharpOnnx PP-OCRv6 多档位同图 A/B 对比

用法:
  dotnet run tools/ocr.cs -- <图片或PDF路径> [选项]

选项:
  --models <列表>  逗号分隔的档位：tiny,small,medium（默认全部）
  --page <N>      仅 PDF：只处理第 N 页（1 基）
  --dpi <N>       PDF 渲染 DPI（默认 200）
  --out-dir <dir> 每个模型的结果另存到指定目录
  --diff-max <N>  与基准模型差异最多显示行数（默认 50）
  --models-dir <dir> 模型根目录（含 RapidOCR/onnx），默认取 OCR_MODELS_DIR 或 script 仓库 models
  --help, -h      显示本帮助
  --version       显示版本
""";

Console.OutputEncoding = Encoding.UTF8;

var argsList = args.ToList();
if (argsList.Contains("--help") || argsList.Contains("-h"))
{
    Console.WriteLine(Help);
    return;
}
if (argsList.Contains("--version"))
{
    Console.WriteLine($"ocr {Version}");
    return;
}

string? GetOption(string name)
{
    int i = argsList.IndexOf(name);
    return i >= 0 && i + 1 < argsList.Count ? argsList[i + 1] : null;
}

var valueOptions = new HashSet<string> { "--models", "--page", "--dpi", "--out-dir", "--diff-max", "--models-dir" };
var inputs = new List<string>();
for (int i = 0; i < argsList.Count; i++)
{
    string a = argsList[i];
    if (a is "--help" or "-h" or "--version") continue;
    if (valueOptions.Contains(a))
    {
        if (i + 1 >= argsList.Count)
        {
            Console.Error.WriteLine($"[参数错误] {a} 缺少参数值。用 --help 查看用法。");
            Environment.Exit(2);
        }
        i++;
        continue;
    }
    if (a.StartsWith('-'))
    {
        Console.Error.WriteLine($"[参数错误] 未知选项: {a}");
        Environment.Exit(2);
    }
    inputs.Add(a);
}

if (inputs.Count == 0)
{
    Console.Error.WriteLine("[参数错误] 缺少图片或 PDF 路径。用 --help 查看用法。");
    Environment.Exit(2);
}
string inputPath = inputs[0];
if (!File.Exists(inputPath))
{
    Console.Error.WriteLine($"[参数错误] 文件不存在: {inputPath}");
    Environment.Exit(2);
}

var validModels = new[] { "tiny", "small", "medium" };
string[] modelSizes = (GetOption("--models") ?? "tiny,small,medium")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
    .Select(s => s.ToLowerInvariant())
    .Distinct()
    .ToArray();
if (modelSizes.Length == 0 || modelSizes.Any(s => !validModels.Contains(s)))
{
    Console.Error.WriteLine("[参数错误] --models 只支持 tiny,small,medium。");
    Environment.Exit(2);
}

int? pageNum = null;
if (argsList.Contains("--page"))
{
    if (!int.TryParse(GetOption("--page"), out int p) || p < 1)
    {
        Console.Error.WriteLine("[参数错误] --page 需要正整数。");
        Environment.Exit(2);
    }
    pageNum = p;
}

int dpi = 200;
if (argsList.Contains("--dpi") && (!int.TryParse(GetOption("--dpi"), out dpi) || dpi < 50 || dpi > 1200))
{
    Console.Error.WriteLine("[参数错误] --dpi 需要 50-1200 的整数。");
    Environment.Exit(2);
}

int diffMax = 50;
if (argsList.Contains("--diff-max") && (!int.TryParse(GetOption("--diff-max"), out diffMax) || diffMax < 0))
{
    Console.Error.WriteLine("[参数错误] --diff-max 需要非负整数。");
    Environment.Exit(2);
}

string? outDir = GetOption("--out-dir");
if (outDir is not null) Directory.CreateDirectory(outDir);

// ---- 解析模型路径 ----
static string ResolveModelsRoot(string? cliDir)
{
    var candidates = new List<string>();
    if (!string.IsNullOrWhiteSpace(cliDir)) candidates.Add(cliDir);
    string? envDir = Environment.GetEnvironmentVariable("OCR_MODELS_DIR");
    if (!string.IsNullOrWhiteSpace(envDir)) candidates.Add(envDir);
    candidates.Add(Path.Combine("G:", "Code", "Github", "script", "models"));
    candidates.Add(Path.Combine(Directory.GetCurrentDirectory(), "models"));
    foreach (string c in candidates)
    {
        if (Directory.Exists(Path.Combine(c, "RapidOCR", "onnx"))) return Path.GetFullPath(c);
    }
    return Path.GetFullPath(candidates[^1]);
}

string modelsRoot = ResolveModelsRoot(GetOption("--models-dir"));
string modelsBase = Path.Combine(modelsRoot, "RapidOCR", "onnx");
string clsPath = Path.Combine(modelsBase, "PP-OCRv5", "cls", "ch_PP-LCNet_x1_0_textline_ori_cls_server.onnx");
var modelPaths = new Dictionary<string, (string Det, string Rec)>();
foreach (string size in modelSizes)
{
    string detPath = Path.Combine(modelsBase, "PP-OCRv6", "det", $"PP-OCRv6_det_{size}.onnx");
    string recPath = Path.Combine(modelsBase, "PP-OCRv6", "rec", $"PP-OCRv6_rec_{size}.onnx");
    string[] missing = new[] { detPath, recPath, clsPath }.Where(p => !File.Exists(p)).ToArray();
    if (missing.Length > 0)
    {
        Console.Error.WriteLine($"[错误] {size} 模型缺失: {string.Join(", ", missing)}");
        Console.Error.WriteLine("[提示] 可用 --models-dir 或环境变量 OCR_MODELS_DIR 指定模型根目录（含 RapidOCR/onnx）。");
        Environment.Exit(1);
    }
    modelPaths[size] = (detPath, recPath);
}

// ---- 渲染 PDF 页 ----
bool isPdf = Path.GetExtension(inputPath).Equals(".pdf", StringComparison.OrdinalIgnoreCase);
var pageFiles = new List<string>();
var pageNos = new List<int>();
try
{
    if (isPdf)
    {
        byte[] pdfBytes = await File.ReadAllBytesAsync(inputPath);
        int total = PDFtoImage.Conversion.GetPageCount(pdfBytes, null);
        int first = pageNum ?? 1;
        int last = pageNum ?? total;
        if (first < 1 || last > total)
        {
            Console.Error.WriteLine($"[参数错误] 页码超出范围: PDF 共 {total} 页。");
            Environment.Exit(2);
        }
        Console.Error.WriteLine($"[信息] PDF 共 {total} 页，渲染 {first}-{last} 页 DPI={dpi}");
        for (int i = first; i <= last; i++)
        {
            using var skBitmap = PDFtoImage.Conversion.ToImage(pdfBytes, new Index(i - 1), null,
                new PDFtoImage.RenderOptions { Dpi = dpi });
            string tmp = Path.Combine(Path.GetTempPath(), $"ocr-{Guid.NewGuid():N}-p{i}.png");
            using var skData = skBitmap.Encode(SkiaSharp.SKEncodedImageFormat.Png, 95);
            using var skStream = File.OpenWrite(tmp);
            skData.SaveTo(skStream);
            pageFiles.Add(tmp);
            pageNos.Add(i);
        }
    }
    else
    {
        pageFiles.Add(inputPath);
        pageNos.Add(1);
    }

    // ---- 依次运行各模型档位 ----
    var results = new List<ModelResult>();
    foreach (string size in modelSizes)
    {
        var (detPath, recPath) = modelPaths[size];
        OCRVersion ocrVersion = size == "tiny" ? OCRVersion.PPOCRV6Tiny : OCRVersion.PPOCRV6;

        var swInit = Stopwatch.StartNew();
        using var ocr = new RapidOCRSharp(new ExecutionProviderCPU(
            new OcrConfig(detPath, recPath, LangRec.CH, ocrVersion, clsPath)));
        swInit.Stop();

        var pages = new List<List<string>>();
        var pageMs = new List<double>();
        foreach (string img in pageFiles)
        {
            using var mat = Cv2.ImRead(img, ImreadModes.Color);
            if (mat.Empty())
            {
                pages.Add(new List<string>());
                pageMs.Add(double.NaN);
                continue;
            }
            var sw = Stopwatch.StartNew();
            var result = ocr.RecognizeTextSeq(mat);
            sw.Stop();
            pageMs.Add(sw.Elapsed.TotalMilliseconds);
            var items = result?.RecResult?.Data;
            pages.Add(items?.Select(x => x.Label).Where(l => !string.IsNullOrWhiteSpace(l)).ToList() ?? new List<string>());
        }
        results.Add(new ModelResult(size, swInit.Elapsed.TotalMilliseconds, pageMs, pages));
        Console.Error.WriteLine($"[信息] {size} 完成");
    }

    // ---- 输出各模型识别文本 ----
    Console.WriteLine("================ 识别结果 ================");
    foreach (var r in results)
    {
        Console.WriteLine($"\n===== {r.Model} =====");
        for (int p = 0; p < r.Pages.Count; p++)
        {
            Console.WriteLine($"--- 第 {pageNos[p]} 页 ---");
            foreach (string line in r.Pages[p]) Console.WriteLine(line);
        }
        if (outDir is not null)
        {
            string outFile = Path.Combine(outDir, $"ocr-ab-{r.Model}.txt");
            var sb = new StringBuilder();
            for (int p = 0; p < r.Pages.Count; p++)
            {
                sb.AppendLine($"===== 第 {pageNos[p]} 页 =====");
                foreach (string line in r.Pages[p]) sb.AppendLine(line);
                sb.AppendLine();
            }
            File.WriteAllText(outFile, sb.ToString());
            Console.Error.WriteLine($"[信息] 已写入: {outFile}");
        }
    }

    // ---- 汇总 ----
    Console.WriteLine("\n================ 汇总 ================");
    Console.WriteLine($"{"模型",-8} {"初始化(ms)",12} {"识别中位(ms/页)",18} {"行数",6} {"字符数",8}");
    foreach (var r in results)
    {
        double median = Median(r.PageMs.Where(x => !double.IsNaN(x)));
        int lineCount = r.Pages.Sum(p => p.Count);
        int charCount = r.Pages.Sum(p => p.Sum(l => l.Length));
        Console.WriteLine($"{r.Model,-8} {r.InitMs,12:F1} {median,18:F1} {lineCount,6} {charCount,8}");
    }

    // ---- 与基准模型逐行差异 ----
    var baseline = results[0];
    Console.WriteLine($"\n================ 差异（基准: {baseline.Model}） ================");
    foreach (var r in results.Skip(1))
    {
        var baseLines = baseline.Pages.SelectMany(p => p).ToList();
        var curLines = r.Pages.SelectMany(p => p).ToList();
        var (onlyBase, onlyCur) = DiffLines(baseLines, curLines);
        if (onlyBase.Count == 0 && onlyCur.Count == 0)
        {
            Console.WriteLine($"[{r.Model}] 与基准逐行一致");
            continue;
        }
        Console.WriteLine($"[{r.Model}] 基准独有 {onlyBase.Count} 行，{r.Model} 独有 {onlyCur.Count} 行");
        int shown = 0;
        foreach (string line in onlyBase)
        {
            if (shown++ >= diffMax) break;
            Console.WriteLine($"- {line}");
        }
        foreach (string line in onlyCur)
        {
            if (shown++ >= diffMax) break;
            Console.WriteLine($"+ {line}");
        }
        if (onlyBase.Count + onlyCur.Count > diffMax)
            Console.WriteLine($"[信息] 差异过多，仅显示前 {diffMax} 行（可用 --diff-max 调整）");
    }
}
catch (Exception ex)
{
    Console.Error.WriteLine($"[错误] 识别失败: {ex.Message}");
    Environment.ExitCode = 1;
}
finally
{
    if (isPdf)
    {
        foreach (string tmp in pageFiles)
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
    }
}

static double Median(IEnumerable<double> values)
{
    var list = values.OrderBy(x => x).ToList();
    if (list.Count == 0) return double.NaN;
    int mid = list.Count / 2;
    return list.Count % 2 == 1 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

static (List<string> OnlyA, List<string> OnlyB) DiffLines(IEnumerable<string> a, IEnumerable<string> b)
{
    var counts = new Dictionary<string, int>();
    foreach (string line in a)
        counts[line] = counts.TryGetValue(line, out int c) ? c + 1 : 1;
    var onlyB = new List<string>();
    foreach (string line in b)
    {
        if (counts.TryGetValue(line, out int c) && c > 0)
            counts[line] = c - 1;
        else
            onlyB.Add(line);
    }
    var onlyA = new List<string>();
    foreach (var kv in counts)
        for (int i = 0; i < kv.Value; i++) onlyA.Add(kv.Key);
    return (onlyA, onlyB);
}

record ModelResult(string Model, double InitMs, List<double> PageMs, List<List<string>> Pages);
