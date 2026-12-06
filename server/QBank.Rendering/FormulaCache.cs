using System.Security.Cryptography;
using System.Text.Json;

namespace QBank.Rendering;

public interface IFormulaCache
{
    Task<FormulaAsset?> GetAsync(string accountId, FormulaRequest request, CancellationToken ct = default);
    Task SetAsync(string accountId, FormulaRequest request, FormulaAsset asset, string svg, CancellationToken ct = default);
    string GetSvgPath(string accountId, string key);
}

public sealed class FileFormulaCache : IFormulaCache
{
    private readonly RenderingOptions _options;
    private readonly string _root;

    public FileFormulaCache(RenderingOptions options)
    {
        _options = options;
        _root = Path.GetFullPath(options.CacheDirectory);
    }

    public async Task<FormulaAsset?> GetAsync(string accountId, FormulaRequest request, CancellationToken ct = default)
    {
        var key = FormulaContract.Key(request.Tex, request.Display, request.Theme);
        var directory = AccountDirectory(accountId);
        var metadataPath = Path.Combine(directory, key + ".json");
        var svgPath = Path.Combine(directory, key + ".svg");
        if (!File.Exists(metadataPath) || !File.Exists(svgPath)) return null;
        try
        {
            var asset = JsonSerializer.Deserialize<FormulaAsset>(await File.ReadAllTextAsync(metadataPath, ct));
            if (asset is null || asset.Key != key || asset.Status != "ready" ||
                asset.WidthEm <= 0 || asset.HeightEm <= 0 || asset.DepthEm < 0 ||
                asset.DepthEm > asset.HeightEm + 0.001) return null;
            var info = new FileInfo(svgPath);
            if (info.Length is 0 or > 2_000_000) return null;
            return asset with { SvgPath = svgPath };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    public async Task SetAsync(string accountId, FormulaRequest request, FormulaAsset asset, string svg, CancellationToken ct = default)
    {
        var key = FormulaContract.Key(request.Tex, request.Display, request.Theme);
        var directory = AccountDirectory(accountId);
        Directory.CreateDirectory(directory);
        var svgPath = Path.Combine(directory, key + ".svg");
        var metadataPath = Path.Combine(directory, key + ".json");
        var tempSvg = svgPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var tempJson = metadataPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            await File.WriteAllTextAsync(tempSvg, svg, ct);
            var json = JsonSerializer.Serialize(asset with { SvgPath = null }, new JsonSerializerOptions(JsonSerializerDefaults.Web));
            await File.WriteAllTextAsync(tempJson, json, ct);
            File.Move(tempSvg, svgPath, overwrite: true);
            File.Move(tempJson, metadataPath, overwrite: true);
        }
        finally
        {
            TryDelete(tempSvg);
            TryDelete(tempJson);
        }
    }

    public string GetSvgPath(string accountId, string key)
    {
        if (key.Length != 64 || !key.All(Uri.IsHexDigit)) throw new ArgumentException("Invalid formula key");
        var path = Path.Combine(AccountDirectory(accountId), key + ".svg");
        return File.Exists(path) ? path : throw new FileNotFoundException();
    }

    private string AccountDirectory(string accountId)
    {
        if (string.IsNullOrWhiteSpace(accountId)) throw new ArgumentException("账号不能为空", nameof(accountId));
        var identity = Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(accountId)))[..24];
        var directory = Path.GetFullPath(Path.Combine(_root, "formulas", identity));
        if (!directory.StartsWith(Path.Combine(_root, "formulas") + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            throw new InvalidOperationException("公式缓存路径无效");
        return directory;
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { /* 临时文件可由清理任务回收 */ }
    }
}
