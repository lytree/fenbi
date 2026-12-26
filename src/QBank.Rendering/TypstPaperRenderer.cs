using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Rendering;

public sealed class TypstPaperRenderer : IPaperLayoutRenderer
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = false,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly RenderingOptions _options;
    private readonly IRendererProcess _process;
    private readonly IFormulaRenderer _formulas;
    private readonly PaperFingerprint _fingerprint;
    private readonly PaperRenderModelBuilder _builder;
    private readonly string _executable;
    private readonly SemaphoreSlim _concurrency;

    public TypstPaperRenderer(RenderingOptions options, IRendererProcess process,
        IFormulaRenderer formulas, PaperFingerprint fingerprint, PaperRenderModelBuilder builder)
    {
        _options = options;
        _process = process;
        _formulas = formulas;
        _fingerprint = fingerprint;
        _builder = builder;
        _executable = RendererPaths.Resolve("typst", options.TypstPath, "typst" + RendererPaths.ExeSuffix);
        _concurrency = new SemaphoreSlim(Math.Clamp(options.MaxConcurrency, 1, 4));
    }

    public bool IsAvailable => File.Exists(_executable);

    public async Task<PaperArtifact> RenderAsync(string accountId, PaperSource source, string answerMode,
        CancellationToken cancellationToken = default,
        Func<string, string, CancellationToken, Task<string?>>? imageResolver = null)
    {
        if (!IsAvailable) throw new RenderingUnavailableException("Typst 未安装");
        var mode = AnswerModes.Normalize(answerMode);
        var fingerprint = _fingerprint.Compute(source);
        var model = _builder.Build(source, mode, fingerprint);
        var key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
            $"{accountId}|{source.Gid}|{fingerprint}|{mode}|{model.TemplateVersion}")))[..32];
        var accountDirectory = Path.Combine(Path.GetFullPath(_options.CacheDirectory), "papers",
            Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(accountId)))[..24]);
        var artifactDirectory = Path.Combine(accountDirectory, key);
        var pdfPath = Path.Combine(artifactDirectory, "paper.pdf");
        var manifestPath = Path.Combine(artifactDirectory, "artifact.json");
        if (File.Exists(pdfPath) && File.Exists(manifestPath))
        {
            var cached = await ReadArtifactAsync(artifactDirectory, cancellationToken);
            if (cached is not null) return cached;
        }

        await _concurrency.WaitAsync(cancellationToken);
        string? work = null;
        try
        {
            work = CreateWorkingDirectory(_options.CacheDirectory);
            var workPdf = Path.Combine(work, "paper.pdf");
            var formulaRequests = model.Formulas
                .Select(f => new FormulaRequest(f.Tex, f.Display, FormulaThemes.Light)).ToList();
            var rendered = await _formulas.RenderAsync(accountId, formulaRequests, cancellationToken);
            var formulaNodes = new Dictionary<string, FormulaAsset>(StringComparer.Ordinal);
            foreach (var asset in rendered.Items)
            {
                if (asset.Status != "ready" || asset.SvgPath is null)
                    throw new InvalidOperationException($"公式渲染失败：{asset.ErrorCode}");
                var destination = Path.Combine(work, "formulas", asset.Key + ".svg");
                Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                File.Copy(asset.SvgPath, destination, overwrite: true);
                formulaNodes[asset.Key] = asset;
            }

            var imagePaths = await CopyImagesAsync(accountId, model.Images, work, imageResolver, cancellationToken);
            var data = BuildTemplateData(model, formulaNodes, imagePaths);
            await File.WriteAllTextAsync(Path.Combine(work, "paper.json"),
                data.ToJsonString(JsonOptions), new UTF8Encoding(false), cancellationToken);
            CopyTemplates(work);
            var fonts = RendererPaths.FindFontsDirectory(_options);
            var arguments = new List<string>
            {
                "compile", "--root", work,
                "--font-path", fonts ?? Path.Combine(work, "fonts"),
                Path.Combine(work, "paper.typ"), workPdf,
            };
            var run = await _process.RunAsync(_executable, arguments, work, null,
                _options.TypstTimeoutSeconds, cancellationToken);
            if (run.ExitCode != 0 || !File.Exists(workPdf))
                throw new RenderingException("整卷排版失败", run.StandardError);

            var svgPattern = Path.Combine(work, "page-{p}.svg");
            var svgRun = await _process.RunAsync(_executable,
            [
                "compile", "--format", "svg", "--root", work,
                "--font-path", fonts ?? Path.Combine(work, "fonts"),
                Path.Combine(work, "paper.typ"), svgPattern,
            ], work, null, _options.TypstTimeoutSeconds, cancellationToken);
            if (svgRun.ExitCode != 0)
                throw new RenderingException("逐页 SVG 排版失败", svgRun.StandardError);
            var pages = Directory.GetFiles(work, "page-*.svg")
                .OrderBy(PageNumber).ToList();
            var pagesDirectory = Path.Combine(artifactDirectory, "pages");
            Directory.CreateDirectory(pagesDirectory);
            // Native renderer only sees the short work path; managed IO moves finished
            // artifacts back into the same account-scoped cache and original fingerprint key.
            File.Move(workPdf, pdfPath, overwrite: true);
            var pagePaths = new List<string>();
            for (var i = 0; i < pages.Count; i++)
            {
                var destination = Path.Combine(pagesDirectory, $"page-{i + 1:D4}.svg");
                File.Move(pages[i], destination, overwrite: true);
                pagePaths.Add(destination);
            }
            var finalManifest = new ArtifactManifest
            {
                Fingerprint = fingerprint,
                AnswerMode = mode,
                PageCount = pages.Count,
                PageFiles = pagePaths.Select(Path.GetFileName).ToArray()!,
                CreatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            };
            await File.WriteAllTextAsync(manifestPath, JsonSerializer.Serialize(finalManifest, JsonOptions), cancellationToken);
            return new PaperArtifact(fingerprint, mode, artifactDirectory, pdfPath, pagePaths, pages.Count);
        }
        finally
        {
            _concurrency.Release();
            if (work is not null) TryDeleteDirectory(work);
        }
    }

    private JsonObject BuildTemplateData(PaperRenderModel model,
        IReadOnlyDictionary<string, FormulaAsset> formulas, IReadOnlyDictionary<string, string> images)
    {
        var questions = new JsonArray();
        foreach (var question in model.Questions)
        {
            var blocks = new JsonArray();
            foreach (var field in question.ContentFields.Where(f => f.Name is "material" or "stem"))
                AddBlocks(blocks, field.Text, formulas, images);
            var optionBlocks = new JsonArray();
            foreach (var option in question.Options)
            {
                var cells = new JsonArray();
                AddBlocks(cells, option, formulas, images, QTextParser.Profile.Inline);
                optionBlocks.Add(cells);
            }
            var answerBlocks = new JsonArray();
            if (!string.IsNullOrWhiteSpace(question.Answer))
            {
                if (question.Type is "subjective" or "essay" or "writing")
                    AddBlocks(answerBlocks, question.Answer, formulas, images, QTextParser.Profile.Reference);
                else
                    answerBlocks.Add(new JsonObject { ["type"] = "text", ["text"] = question.Answer });
            }
            var analysisBlocks = new JsonArray();
            if (!string.IsNullOrWhiteSpace(question.Analysis))
                AddBlocks(analysisBlocks, question.Analysis, formulas, images);
            var gradingBlocks = new JsonArray();
            if (!string.IsNullOrWhiteSpace(question.GradingJson))
                AddBlocks(gradingBlocks, GradingToText(question.GradingJson), formulas, images);
            questions.Add(new JsonObject
            {
                ["number"] = question.Number,
                ["type"] = question.Type,
                ["score"] = question.Score,
                ["options"] = optionBlocks,
                ["response"] = question.Response?.DeepClone(),
                ["blocks"] = blocks,
                ["answerBlocks"] = answerBlocks,
                ["analysisBlocks"] = analysisBlocks,
                ["gradingBlocks"] = gradingBlocks,
                ["grading"] = question.GradingJson,
            });
        }
        return new JsonObject
        {
            ["title"] = model.Title,
            ["description"] = model.Description,
            ["durationMinutes"] = model.DurationMinutes,
            ["totalScore"] = model.TotalScore,
            ["answerMode"] = model.AnswerMode,
            ["questions"] = questions,
        };
    }

    private static void AddBlocks(JsonArray target, string markdown,
        IReadOnlyDictionary<string, FormulaAsset> formulas, IReadOnlyDictionary<string, string> images,
        QTextParser.Profile profile = QTextParser.Profile.Block)
    {
        var blocks = PaperMarkdownConverter.Convert(markdown,
            formulas.ToDictionary(x => x.Key, x => x.Value.SvgPath ?? ""), images, profile);
        if (blocks is not null)
            foreach (var block in blocks) target.Add(block?.DeepClone());
        AnnotateFormulaNodes(target, formulas);
    }

    private static void AnnotateFormulaNodes(JsonArray nodes, IReadOnlyDictionary<string, FormulaAsset> formulas)
    {
        foreach (var node in nodes)
        {
            if (node is not JsonObject obj) continue;
            if (obj["type"]?.GetValue<string>() == "formula" && obj["key"] is not null &&
                formulas.TryGetValue(obj["key"]!.GetValue<string>(), out var asset))
            {
                obj["imagePath"] = "formulas/" + asset.Key + ".svg";
                obj["widthEm"] = asset.WidthEm;
                obj["heightEm"] = asset.HeightEm;
                obj["depthEm"] = asset.DepthEm;
            }
            foreach (var property in obj.Select(x => x.Value).OfType<JsonNode>())
                AnnotateNode(property, formulas);
        }
    }

    private static void AnnotateNode(JsonNode node, IReadOnlyDictionary<string, FormulaAsset> formulas)
    {
        if (node is JsonObject obj)
        {
            if (obj["type"]?.GetValue<string>() == "formula" && obj["key"] is not null &&
                formulas.TryGetValue(obj["key"]!.GetValue<string>(), out var asset))
            {
                obj["imagePath"] = "formulas/" + asset.Key + ".svg";
                obj["widthEm"] = asset.WidthEm;
                obj["heightEm"] = asset.HeightEm;
                obj["depthEm"] = asset.DepthEm;
            }
            foreach (var child in obj.Select(x => x.Value).OfType<JsonNode>()) AnnotateNode(child, formulas);
        }
        else if (node is JsonArray array)
        {
            foreach (var child in array.OfType<JsonNode>()) AnnotateNode(child, formulas);
        }
    }

    private async Task<IReadOnlyDictionary<string, string>> CopyImagesAsync(string accountId,
        IReadOnlyList<string> references, string work,
        Func<string, string, CancellationToken, Task<string?>>? imageResolver, CancellationToken ct)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var reference in references)
        {
            string? source = null;
            if (imageResolver is not null)
            {
                try { source = await imageResolver(accountId, reference, ct); }
                catch { source = null; }
            }
            if (source is null || !File.Exists(source)) continue;
            var extension = Path.GetExtension(source).ToLowerInvariant() switch
            {
                ".png" => ".png", ".jpg" or ".jpeg" => ".jpg", ".gif" => ".gif", ".webp" => ".webp", ".svg" => ".svg",
                _ => ".img",
            };
            var destination = Path.Combine(work, "images", Convert.ToHexStringLower(
                SHA256.HashData(Encoding.UTF8.GetBytes(reference)))[..20] + extension);
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            File.Copy(source, destination, overwrite: true);
            result[reference] = "images/" + Path.GetFileName(destination);
        }
        return result;
    }

    private static string GradingToText(string json)
    {
        try
        {
            var node = JsonNode.Parse(json);
            if (node is not JsonObject obj) return "";
            var lines = new List<string>();
            foreach (var key in new[] { "points", "rubric" })
            {
                if (obj[key] is not JsonArray entries) continue;
                foreach (var entry in entries.OfType<JsonObject>())
                {
                    var text = (entry["text"] ?? entry["id"])?.ToString();
                    if (string.IsNullOrWhiteSpace(text)) continue;
                    var score = entry["maxScore"] ?? entry["score"];
                    lines.Add(score is null ? $"- {text}" : $"- {text}（{score} 分）");
                }
            }
            return string.Join('\n', lines);
        }
        catch (JsonException) { return ""; }
    }

    private static void CopyTemplates(string work)
    {
        var source = RendererPaths.FindTemplatesDirectory();
        if (source is null) throw new FileNotFoundException("Typst 模板目录缺失");
        foreach (var file in Directory.GetFiles(source, "*.typ"))
            File.Copy(file, Path.Combine(work, Path.GetFileName(file)), overwrite: true);
    }

    private static int PageNumber(string path)
    {
        var name = Path.GetFileNameWithoutExtension(path);
        var split = name.LastIndexOf('-');
        return int.TryParse(name[(split + 1)..], NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : 0;
    }

    private static async Task<PaperArtifact?> ReadArtifactAsync(string directory, CancellationToken ct)
    {
        try
        {
            var manifest = JsonSerializer.Deserialize<ArtifactManifest>(
                await File.ReadAllTextAsync(Path.Combine(directory, "artifact.json"), ct), JsonOptions);
            if (manifest?.PageFiles is null) return null;
            var pages = manifest.PageFiles.Select(f => Path.Combine(directory, "pages", f)).ToList();
            return pages.All(File.Exists)
                ? new PaperArtifact(manifest.Fingerprint, manifest.AnswerMode, directory,
                    Path.Combine(directory, "paper.pdf"), pages, manifest.PageCount)
                : null;
        }
        catch { return null; }
    }

    private static string CreateWorkingDirectory(string cacheRoot)
    {
        // CreateProcess on Windows rejects long current directories even with long-path
        // aware managed file IO; nested account/fingerprint/study job paths may exceed MAX_PATH.
        // Keep a unique private workspace directly beneath the cache root where possible.
        var root = Path.GetFullPath(cacheRoot);
        var leaf = "w-" + Guid.NewGuid().ToString("N");
        if (OperatingSystem.IsWindows() && Path.Combine(root, leaf).Length > 220)
            root = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "QBank.PaperWork"));
        var path = Path.Combine(root, leaf);
        if (OperatingSystem.IsWindows() && path.Length > 220)
            throw new IOException("Renderer working directory exceeds Windows safe path length");
        RejectDirectoryLinks(root);
        Directory.CreateDirectory(root);
        RejectDirectoryLinks(root);
        if (Directory.Exists(path) || File.Exists(path)) throw new IOException("Renderer working directory already exists");
        Directory.CreateDirectory(path);
        RejectDirectoryLinks(path);
        return path;
    }

    private static void RejectDirectoryLinks(string path)
    {
        for (var entry=new DirectoryInfo(path);entry is not null;entry=entry.Parent)
            if (entry.Exists && (entry.Attributes & FileAttributes.ReparsePoint)!=0)
                throw new IOException("Renderer workspace cannot use a directory link");
    }

    private static bool SafeTree(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint)!=0) return false;
        if (!Directory.Exists(path)) return true;
        return Directory.EnumerateFileSystemEntries(path).All(SafeTree);
    }

    private static void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path) && SafeTree(path)) Directory.Delete(path, true); } catch { }
    }

    private sealed class ArtifactManifest
    {
        public string Fingerprint { get; set; } = "";
        public string AnswerMode { get; set; } = "";
        public int PageCount { get; set; }
        public string[]? PageFiles { get; set; }
        public long CreatedAt { get; set; }
    }
}
