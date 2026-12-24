using System.Xml;
using System.Xml.Linq;

namespace QBank.Rendering;

public static class SvgSafety
{
    private static readonly HashSet<string> ForbiddenElements = new(StringComparer.OrdinalIgnoreCase)
    {
        "script", "foreignObject", "animate", "animateMotion", "animateTransform", "set",
        "iframe", "object", "embed", "audio", "video", "image", "use", "link", "style",
    };

    private static readonly HashSet<string> AllowedElements = new(StringComparer.OrdinalIgnoreCase)
    {
        "svg", "g", "path", "rect", "line", "polyline", "polygon", "circle", "ellipse",
        "defs", "clipPath", "mask", "linearGradient", "radialGradient", "stop",
    };

    public static bool IsSafe(string svg, long maxBytes = 2_000_000)
    {
        if (string.IsNullOrWhiteSpace(svg) || System.Text.Encoding.UTF8.GetByteCount(svg) > maxBytes) return false;
        if (svg.Contains("<!DOCTYPE", StringComparison.OrdinalIgnoreCase) ||
            svg.Contains("<!ENTITY", StringComparison.OrdinalIgnoreCase)) return false;
        try
        {
            var settings = new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
                MaxCharactersFromEntities = 0,
                MaxCharactersInDocument = maxBytes,
            };
            using var reader = XmlReader.Create(new StringReader(svg), settings);
            var document = XDocument.Load(reader, LoadOptions.None);
            if (document.Root is null || !document.Root.Name.LocalName.Equals("svg", StringComparison.OrdinalIgnoreCase)) return false;
            foreach (var element in document.Descendants())
            {
                var name = element.Name.LocalName;
                if (ForbiddenElements.Contains(name) || !AllowedElements.Contains(name)) return false;
                foreach (var attribute in element.Attributes())
                {
                    var attributeName = attribute.Name.LocalName;
                    if (attributeName.StartsWith("on", StringComparison.OrdinalIgnoreCase)) return false;
                    if (attributeName.Equals("src", StringComparison.OrdinalIgnoreCase)) return false;
                    if (attributeName.Equals("href", StringComparison.OrdinalIgnoreCase) &&
                        !attribute.Value.StartsWith('#')) return false;
                    var value = attribute.Value;
                    if (value.Contains("javascript:", StringComparison.OrdinalIgnoreCase) ||
                        value.Contains("data:text/html", StringComparison.OrdinalIgnoreCase) ||
                        value.Contains("url(http", StringComparison.OrdinalIgnoreCase) ||
                        value.Contains("url(file", StringComparison.OrdinalIgnoreCase)) return false;
                }
            }
            return true;
        }
        catch (XmlException) { return false; }
    }

    public static bool TryGetDimensions(string svg, out double width, out double height, out double baselineY)
    {
        width = height = baselineY = 0;
        try
        {
            var document = XDocument.Parse(svg);
            var root = document.Root;
            if (root is null) return false;
            if (!TryLength(root.Attribute("width")?.Value, out width) ||
                !TryLength(root.Attribute("height")?.Value, out height)) return false;
            baselineY = height;
            return width > 0 && height > 0;
        }
        catch { return false; }
    }

    public static double? FindMarkerBaseline(string svg)
    {
        try
        {
            var document = XDocument.Parse(svg);
            foreach (var rect in document.Descendants().Where(e => e.Name.LocalName == "rect"))
            {
                var fill = rect.Attribute("fill")?.Value ?? string.Empty;
                if (!fill.Contains("255,0,255", StringComparison.OrdinalIgnoreCase) &&
                    !fill.Contains("255, 0, 255", StringComparison.OrdinalIgnoreCase) &&
                    !fill.Equals("#ff00ff", StringComparison.OrdinalIgnoreCase)) continue;
                if (double.TryParse(rect.Attribute("y")?.Value, System.Globalization.NumberStyles.Float,
                        System.Globalization.CultureInfo.InvariantCulture, out var y))
                {
                    var markerHeight = 0.04;
                    if (double.TryParse(rect.Attribute("height")?.Value, System.Globalization.NumberStyles.Float,
                            System.Globalization.CultureInfo.InvariantCulture, out var h) && h >= 0)
                        markerHeight = h;
                    return y + markerHeight;
                }
            }
        }
        catch { /* 由调用方统一判定度量失败 */ }
        return null;
    }

    private static bool TryLength(string? raw, out double value)
    {
        value = 0;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var text = raw.Trim();
        if (text.EndsWith("pt", StringComparison.OrdinalIgnoreCase)) text = text[..^2];
        return double.TryParse(text, System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out value) && double.IsFinite(value);
    }
}
