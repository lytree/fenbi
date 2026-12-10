using System.Text.Json;
using QBank.Rendering;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class FormulaContractTests
{
    private static readonly string RepoRoot = FindRepoRoot();

    [Fact]
    public void SharedVectors_ParseAndHashExactly()
    {
        var path = Path.Combine(RepoRoot, "tools", "contracts", "formula-vectors.json");
        using var document = JsonDocument.Parse(File.ReadAllText(path));
        foreach (var vector in document.RootElement.GetProperty("cases").EnumerateArray())
        {
            var id = vector.GetProperty("id").GetString()!;
            var input = vector.GetProperty("input").GetString()!;
            var found = LatexSegmenter.Extract(input);
            var expectedCount = vector.TryGetProperty("formulas", out var count)
                ? count.GetInt32()
                : vector.TryGetProperty("secondTex", out _) ? 2 : vector.TryGetProperty("tex", out _) ? 1 : 0;
            Assert.True(found.Count == expectedCount, $"{id}: expected {expectedCount}, got {found.Count}");
            if (!vector.TryGetProperty("tex", out var texElement)) continue;
            var tex = texElement.GetString()!;
            var display = vector.GetProperty("display").GetBoolean();
            Assert.Equal(tex, found[0].Tex);
            Assert.Equal(display, found[0].Display);
            var normalized = vector.TryGetProperty("normalizedTex", out var normalizedElement)
                ? normalizedElement.GetString()! : tex;
            Assert.Equal(normalized, FormulaContract.NormalizeTex(found[0].Tex));
            Assert.Equal(vector.GetProperty("key").GetString(), FormulaContract.Key(normalized, display));
            Assert.Equal(vector.GetProperty("darkKey").GetString(), FormulaContract.Key(normalized, display, FormulaThemes.Dark));
            if (vector.TryGetProperty("secondTex", out var second))
            {
                var secondTex = second.GetString()!;
                var secondDisplay = vector.GetProperty("secondDisplay").GetBoolean();
                Assert.Equal(secondTex, found[1].Tex);
                Assert.Equal(vector.GetProperty("secondKey").GetString(), FormulaContract.Key(secondTex, secondDisplay));
            }
        }
    }

    [Fact]
    public void Key_SeparatesDisplayThemeAndVersions()
    {
        var baseKey = FormulaContract.Key("x", false);
        Assert.NotEqual(baseKey, FormulaContract.Key("x", true));
        Assert.NotEqual(baseKey, FormulaContract.Key("y", false));
        Assert.NotEqual(baseKey, FormulaContract.Key("x", false, FormulaThemes.Dark));
        Assert.Equal(baseKey, FormulaContract.Key(" \r\nx\n ", false));
    }

    [Fact]
    public void SvgSafety_RejectsActiveAndRemoteContent()
    {
        Assert.False(SvgSafety.IsSafe("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"));
        Assert.False(SvgSafety.IsSafe("<svg><script>alert(1)</script></svg>"));
        Assert.False(SvgSafety.IsSafe("<svg><image href='https://example.com/a.png'/></svg>"));
        Assert.False(SvgSafety.IsSafe("<!DOCTYPE svg [<!ENTITY x 'xx'>]><svg/>"));
        Assert.True(SvgSafety.IsSafe("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path d='M0 0'/></svg>"));
    }

    private static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (Directory.Exists(Path.Combine(directory.FullName, "tools", "contracts"))) return directory.FullName;
            directory = directory.Parent;
        }
        throw new DirectoryNotFoundException("Repository root not found");
    }
}

public sealed class RatexFormulaRendererTests : IDisposable
{
    private readonly string _cacheRoot = Path.Combine(Path.GetTempPath(), "qbank-render-tests", Guid.NewGuid().ToString("N"));

    [Fact]
    public async Task Render_MixedSuccessAndFailure_MapsOutputsAndCaches()
    {
        var options = new RenderingOptions { CacheDirectory = _cacheRoot, TimeoutSeconds = 30 };
        var renderer = new RatexFormulaRenderer(options, new RendererProcess(), new FileFormulaCache(options));
        if (!renderer.IsAvailable) return; // 跨平台 CI 未下载资产时由打包冒烟任务提供真实覆盖。
        var requests = new[]
        {
            new FormulaRequest("\\frac{1}{2}"),
            new FormulaRequest("\\frac{1}{2"),
            new FormulaRequest("x^2", Display: true),
            new FormulaRequest("\\ce{H2SO4}"),
            new FormulaRequest("\\input{../../secret}"),
        };
        var result = await renderer.RenderAsync("account-9001", requests);
        Assert.Equal("ready", result.Items[0].Status);
        Assert.Equal("error", result.Items[1].Status);
        Assert.Equal("ready", result.Items[2].Status);
        Assert.True(result.Items[2].Display);
        Assert.True(result.Items[3].Status == "ready", $"ce status={result.Items[3].ErrorCode}; width={result.Items[3].WidthEm}; depth={result.Items[3].DepthEm}");
        Assert.Equal("error", result.Items[4].Status);
        foreach (var index in new[] { 0, 2, 3 })
        {
            var asset = result.Items[index];
            Assert.True(asset.WidthEm > 0 && asset.HeightEm > 0 && asset.DepthEm >= 0 && asset.DepthEm <= asset.HeightEm);
            var svg = await File.ReadAllTextAsync(asset.SvgPath!);
            Assert.True(SvgSafety.IsSafe(svg));
        }

        var second = await renderer.RenderAsync("account-9001", new[] { requests[0] });
        Assert.Equal(result.Items[0].Key, second.Items[0].Key);
        Assert.NotNull(second.Items[0].SvgPath);
    }

    [Fact]
    public async Task MissingRenderer_ReturnsRecoverableErrors()
    {
        var options = new RenderingOptions
        {
            CacheDirectory = _cacheRoot,
            RatexSvgPath = Path.Combine(_cacheRoot, "missing-renderer.exe"),
        };
        var renderer = new RatexFormulaRenderer(options, new RendererProcess(), new FileFormulaCache(options));
        var result = await renderer.RenderAsync("account-1", new[] { new FormulaRequest("x") });
        Assert.Equal("error", Assert.Single(result.Items).Status);
        Assert.Equal("RENDERER_UNAVAILABLE", result.Items[0].ErrorCode);
    }

    public void Dispose()
    {
        try { if (Directory.Exists(_cacheRoot)) Directory.Delete(_cacheRoot, true); } catch { }
    }
}
