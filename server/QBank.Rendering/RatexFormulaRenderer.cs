using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;

namespace QBank.Rendering;

public interface IFormulaRenderer
{
    bool IsAvailable { get; }
    Task<FormulaBatchResult> RenderAsync(string accountId, IReadOnlyList<FormulaRequest> requests,
        CancellationToken cancellationToken = default);
}

public sealed class RatexFormulaRenderer : IFormulaRenderer
{
    private readonly RenderingOptions _options;
    private readonly IRendererProcess _process;
    private readonly IFormulaCache _cache;
    private readonly SemaphoreSlim _concurrency;
    private readonly string _executable;
    private readonly string? _unicodeFont;

    public RatexFormulaRenderer(RenderingOptions options, IRendererProcess process, IFormulaCache cache)
    {
        _options = options;
        _process = process;
        _cache = cache;
        _concurrency = new SemaphoreSlim(Math.Clamp(options.MaxConcurrency, 1, 8));
        _executable = RendererPaths.Resolve("ratex", options.RatexSvgPath, "render-svg" + RendererPaths.ExeSuffix);
        _unicodeFont = RendererPaths.ResolveOptionalFont(options);
    }

    public bool IsAvailable => File.Exists(_executable);

    public async Task<FormulaBatchResult> RenderAsync(string accountId, IReadOnlyList<FormulaRequest> requests,
        CancellationToken cancellationToken = default)
    {
        if (requests.Count > 512) throw new ArgumentException("单批公式过多");
        var results = new FormulaAsset[requests.Count];
        var missing = new List<(int Index, FormulaRequest Request, FormulaAsset? Cached)>();
        for (var i = 0; i < requests.Count; i++)
        {
            var request = requests[i] with { Tex = FormulaContract.NormalizeTex(requests[i].Tex) };
            if (string.IsNullOrEmpty(request.Tex) || request.Tex.Length > (request.Display ? FormulaContract.MaxDisplayLength : FormulaContract.MaxInlineLength) ||
                request.Tex.Contains('\n') || request.Tex.Contains('\r') ||
                request.Theme is not (FormulaThemes.Light or FormulaThemes.Dark))
            {
                results[i] = Failure(request, "FORMULA_UNSUPPORTED");
                continue;
            }
            var cached = await _cache.GetAsync(accountId, request, cancellationToken);
            if (cached is not null)
            {
                results[i] = cached with { SvgUrl = Url(cached.Key) };
                continue;
            }
            missing.Add((i, request, null));
        }

        if (missing.Count == 0) return new FormulaBatchResult(results);
        if (!IsAvailable)
        {
            foreach (var item in missing) results[item.Index] = Failure(item.Request, "RENDERER_UNAVAILABLE");
            return new FormulaBatchResult(results);
        }

        var batchSize = Math.Clamp(_options.BatchSize, 1, 128);
        foreach (var group in missing.GroupBy(x => (x.Request.Display, x.Request.Theme)))
        {
            var items = group.ToList();
            foreach (var chunk in items.Chunk(batchSize))
                await RenderGroupAsync(accountId, results, chunk.ToList(), group.Key.Display, group.Key.Theme, cancellationToken);
        }
        return new FormulaBatchResult(results);
    }

    private async Task RenderGroupAsync(string accountId,
        FormulaAsset[] results, List<(int Index, FormulaRequest Request, FormulaAsset? Cached)> group,
        bool display, string theme, CancellationToken cancellationToken)
    {
        await _concurrency.WaitAsync(cancellationToken);
        var accountIdentity = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(accountId)))[..16];
        var runDirectory = Path.Combine(Path.GetFullPath(_options.CacheDirectory), "tmp",
            accountIdentity, Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(runDirectory);
            var inputPath = Path.Combine(runDirectory, "formulas.txt");
            var lines = group.Select(x => x.Request.Tex);
            await File.WriteAllLinesAsync(inputPath, lines, new UTF8Encoding(false), cancellationToken);
            var environment = new Dictionary<string, string>();
            if (_unicodeFont is not null) environment["RATEX_UNICODE_FONT"] = _unicodeFont;
            var arguments = new List<string>
            {
                "--input", inputPath,
                "--output-dir", Path.Combine(runDirectory, "final"),
                "--font-size", FormulaContract.FontSize.ToString(CultureInfo.InvariantCulture),
                "--padding", FormulaContract.Padding.ToString(CultureInfo.InvariantCulture),
                "--color", FormulaThemes.Foreground(theme),
                "--office-compatible-colors",
            };
            // RaTeX CLI 的 --inline 表示行内样式；默认是 display。
            if (!display) arguments.Add("--inline");

            var finalRun = await _process.RunAsync(_executable, arguments, runDirectory, environment,
                _options.TimeoutSeconds, cancellationToken);
            var measureInput = Path.Combine(runDirectory, "measure.txt");
            await File.WriteAllLinesAsync(measureInput, group.Select(x => x.Request.Tex + "\\color{#ff00ff}\\rule{0.01pt}{0.01pt}"),
                new UTF8Encoding(false), cancellationToken);
            var measureArgs = new List<string>
            {
                "--input", measureInput,
                "--output-dir", Path.Combine(runDirectory, "measure"),
                "--font-size", FormulaContract.FontSize.ToString(CultureInfo.InvariantCulture),
                "--padding", FormulaContract.Padding.ToString(CultureInfo.InvariantCulture),
                "--color", FormulaThemes.Foreground(theme),
                "--office-compatible-colors",
            };
            if (!display) measureArgs.Add("--inline");
            var measureRun = await _process.RunAsync(_executable, measureArgs, runDirectory, environment,
                _options.TimeoutSeconds, cancellationToken);

            var finalIndexes = ParseSuccessfulIndexes(finalRun.StandardOutput);
            var measureIndexes = ParseSuccessfulIndexes(measureRun.StandardOutput);
            for (var i = 0; i < group.Count; i++)
            {
                var item = group[i];
                var inputNumber = i + 1;
                if (!finalIndexes.Contains(inputNumber) || !measureIndexes.Contains(inputNumber))
                {
                    results[item.Index] = Failure(item.Request, "FORMULA_SYNTAX");
                    continue;
                }
                // RaTeX 按原始输入行号命名文件；失败行不会让后续文件重新编号。
                var fileName = inputNumber.ToString("D4", CultureInfo.InvariantCulture) + ".svg";
                var svgPath = Path.Combine(runDirectory, "final", fileName);
                var measurePath = Path.Combine(runDirectory, "measure", fileName);
                if (!File.Exists(svgPath) || !File.Exists(measurePath))
                {
                    results[item.Index] = Failure(item.Request, "FORMULA_INVALID_OUTPUT");
                    continue;
                }
                try
                {
                    var svg = await File.ReadAllTextAsync(svgPath, cancellationToken);
                    var measureSvg = await File.ReadAllTextAsync(measurePath, cancellationToken);
                    if (!SvgSafety.IsSafe(svg, _options.MaxSvgBytes))
                    {
                        results[item.Index] = Failure(item.Request, "FORMULA_UNSAFE_SVG");
                        continue;
                    }
                    if (!SvgSafety.TryGetDimensions(svg, out var width, out var height, out _) ||
                        !SvgSafety.TryGetDimensions(measureSvg, out _, out _, out _))
                    {
                        results[item.Index] = Failure(item.Request, "FORMULA_DIMENSIONS");
                        continue;
                    }
                    if (SvgSafety.FindMarkerBaseline(measureSvg) is not { } baseline)
                    {
                        results[item.Index] = Failure(item.Request, "FORMULA_MARKER_MISSING");
                        continue;
                    }
                    var depth = height - baseline;
                    if (depth < -0.05 || depth > height + 0.05 || baseline <= 0 || baseline > height + 0.05)
                    {
                        results[item.Index] = Failure(item.Request, "FORMULA_BASELINE");
                        continue;
                    }
                    depth = Math.Max(0, Math.Min(height, depth));
                    var key = FormulaContract.Key(item.Request.Tex, display, theme);
                    var asset = new FormulaAsset
                    {
                        Key = key,
                        Tex = item.Request.Tex,
                        Display = display,
                        Theme = theme,
                        SvgUrl = Url(key),
                        WidthEm = Math.Round(width / FormulaContract.FontSize, 6),
                        HeightEm = Math.Round(height / FormulaContract.FontSize, 6),
                        DepthEm = Math.Round(depth / FormulaContract.FontSize, 6),
                    };
                    await _cache.SetAsync(accountId, item.Request, asset, svg, cancellationToken);
                    results[item.Index] = asset with { SvgPath = _cache.GetSvgPath(accountId, key) };
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
                {
                    results[item.Index] = Failure(item.Request, "FORMULA_IO");
                }
            }
        }
        catch (TimeoutException)
        {
            foreach (var item in group) results[item.Index] = Failure(item.Request, "RENDERER_TIMEOUT");
        }
        catch (RenderingUnavailableException)
        {
            foreach (var item in group) results[item.Index] = Failure(item.Request, "RENDERER_UNAVAILABLE");
        }
        finally
        {
            _concurrency.Release();
            TryDeleteDirectory(runDirectory);
        }
    }

    private static List<int> ParseSuccessfulIndexes(string stdout)
    {
        var indexes = new List<int>();
        foreach (var line in stdout.Split('\n'))
        {
            var match = Regex.Match(line, @"^OK\s+(\d+)\s", RegexOptions.CultureInvariant);
            if (match.Success && int.TryParse(match.Groups[1].Value, NumberStyles.Integer,
                    CultureInfo.InvariantCulture, out var index) && index > 0)
                indexes.Add(index);
        }
        return indexes;
    }

    private static FormulaAsset Failure(FormulaRequest request, string code) => new()
    {
        Key = FormulaContract.Key(request.Tex, request.Display, request.Theme),
        Tex = request.Tex,
        Display = request.Display,
        Theme = request.Theme,
        Status = "error",
        ErrorCode = code,
    };

    private static string Url(string key) => $"/v1/rendering/formulas/{key}";

    private static void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, recursive: true); }
        catch { /* 保留临时目录不影响主流程，由清理任务处理 */ }
    }
}

public static class RendererPaths
{
    public static string ExeSuffix => OperatingSystem.IsWindows() ? ".exe" : string.Empty;

    public static string Resolve(string component, string? configured, string executable)
    {
        if (!string.IsNullOrWhiteSpace(configured)) return Path.GetFullPath(configured);
        var fileName = executable;
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "rendering", "bin", fileName),
            Path.Combine(Directory.GetCurrentDirectory(), "rendering", "bin", fileName),
        };
        var directory = new DirectoryInfo(Directory.GetCurrentDirectory());
        for (var i = 0; i < 6 && directory is not null; i++, directory = directory.Parent)
        {
            candidates.Add(Path.Combine(directory.FullName, "tools", "rendering", ".cache", CurrentRid(), "bin", fileName));
        }
        return candidates.FirstOrDefault(File.Exists) ?? candidates[0];
    }

    public static string? ResolveOptionalFont(RenderingOptions options)
    {
        if (!string.IsNullOrWhiteSpace(options.UnicodeFontPath) && File.Exists(options.UnicodeFontPath))
            return Path.GetFullPath(options.UnicodeFontPath);
        var fileName = "NotoSansSC-Regular.otf";
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "rendering", "fonts", fileName),
            Path.Combine(Directory.GetCurrentDirectory(), "rendering", "fonts", fileName),
        };
        var directory = new DirectoryInfo(Directory.GetCurrentDirectory());
        for (var i = 0; i < 6 && directory is not null; i++, directory = directory.Parent)
            candidates.Add(Path.Combine(directory.FullName, "tools", "rendering", ".cache", CurrentRid(), "fonts", fileName));
        return candidates.FirstOrDefault(File.Exists);
    }

    public static string? FindFontsDirectory(RenderingOptions options)
    {
        if (!string.IsNullOrWhiteSpace(options.FontsDirectory) && Directory.Exists(options.FontsDirectory))
            return Path.GetFullPath(options.FontsDirectory);
        var regular = ResolveOptionalFont(options);
        return regular is null ? null : Path.GetDirectoryName(regular);
    }

    public static string? FindTemplatesDirectory()
    {
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "rendering", "templates"),
            Path.Combine(Directory.GetCurrentDirectory(), "rendering", "templates"),
            Path.Combine(AppContext.BaseDirectory, "TypstTemplates"),
        };
        var directory = new DirectoryInfo(Directory.GetCurrentDirectory());
        for (var i = 0; i < 6 && directory is not null; i++, directory = directory.Parent)
            candidates.Add(Path.Combine(directory.FullName, "server", "QBank.Rendering", "TypstTemplates"));
        return candidates.FirstOrDefault(Directory.Exists);
    }

    public static string CurrentRid()
    {
        var arch = RuntimeInformation.ProcessArchitecture switch
        {
            Architecture.Arm64 => "arm64",
            _ => "x64",
        };
        if (OperatingSystem.IsWindows()) return $"win-{arch}";
        if (OperatingSystem.IsMacOS()) return $"osx-{arch}";
        return $"linux-{arch}";
    }
}
