using System.Text.Json.Serialization;

namespace QBank.Rendering;

public static class FormulaContract
{
    public const int SchemaVersion = 1;
    public const string RendererName = "ratex-svg";
    public const string RendererVersion = "0.1.16";
    public const double FontSize = 40;
    public const double Padding = 0;
    public const double StrokeWidth = 1.5;
    public const int MaxFormulasPerText = 48;
    public const int MaxInlineLength = 2048;
    public const int MaxDisplayLength = 16384;
    public const int MaxTextLength = 32768;

    public static string NormalizeTex(string? tex) =>
        (tex ?? string.Empty).Replace("\r\n", "\n").Replace('\r', '\n').Trim();

    public static string Canonical(string? tex, bool display, string theme = FormulaThemes.Light)
    {
        if (theme is not (FormulaThemes.Light or FormulaThemes.Dark))
            throw new ArgumentException("Unsupported formula theme", nameof(theme));
        return string.Join('\n',
            $"qbank.formula.v{SchemaVersion}",
            $"renderer={RendererName}@{RendererVersion}",
            $"theme={theme}",
            $"display={(display ? "true" : "false")}",
            $"fontSize={FontSize.ToString(System.Globalization.CultureInfo.InvariantCulture)}",
            $"padding={Padding.ToString(System.Globalization.CultureInfo.InvariantCulture)}",
            $"strokeWidth={StrokeWidth.ToString(System.Globalization.CultureInfo.InvariantCulture)}",
            $"tex={NormalizeTex(tex)}");
    }

    public static string Key(string? tex, bool display, string theme = FormulaThemes.Light)
    {
        var bytes = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(Canonical(tex, display, theme)));
        return Convert.ToHexStringLower(bytes);
    }
}

public static class FormulaThemes
{
    public const string Light = "light";
    public const string Dark = "dark";

    public static string Foreground(string theme) => theme == Dark ? "#e8eaed" : "#111111";
}

public sealed record FormulaRequest(
    string Tex,
    bool Display = false,
    string Theme = FormulaThemes.Light);

public sealed record FormulaSpan(string Tex, bool Display, string Raw, int Start = 0);

public sealed record FormulaAsset
{
    public required string Key { get; init; }
    public required string Tex { get; init; }
    public bool Display { get; init; }
    public string Theme { get; init; } = FormulaThemes.Light;
    public string Status { get; init; } = "ready";
    public string? SvgUrl { get; init; }
    public double WidthEm { get; init; }
    public double HeightEm { get; init; }
    public double DepthEm { get; init; }
    public double BaselineEm => HeightEm - DepthEm;
    public double FontSize { get; init; } = FormulaContract.FontSize;
    public double Padding { get; init; } = FormulaContract.Padding;
    public string Renderer { get; init; } = FormulaContract.RendererName;
    public string RendererVersion { get; init; } = FormulaContract.RendererVersion;
    public string? ErrorCode { get; init; }

    [JsonIgnore]
    public string? SvgPath { get; init; }
}

public sealed record FormulaBatchResult(IReadOnlyList<FormulaAsset> Items);

public class RenderingException(string message, string internalDiagnostic = "") : Exception(message)
{
    public string InternalDiagnostic { get; } = internalDiagnostic;
}

public sealed class RenderingUnavailableException(string message) : RenderingException(message);
