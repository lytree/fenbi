namespace QBank.Rendering;

public sealed class RenderingOptions
{
    public const string SectionName = "Rendering";

    public string? RatexSvgPath { get; set; }
    public string? TypstPath { get; set; }
    public string? UnicodeFontPath { get; set; }
    public string? FontsDirectory { get; set; }
    public string? TemplatesDirectory { get; set; }
    public string CacheDirectory { get; set; } = "data/render-cache";
    public int TimeoutSeconds { get; set; } = 30;
    public int TypstTimeoutSeconds { get; set; } = 120;
    public int MaxConcurrency { get; set; } = 2;
    public int BatchSize { get; set; } = 64;
    public long MaxSvgBytes { get; set; } = 2_000_000;
    public long MaxArtifactBytes { get; set; } = 100_000_000;
}
