using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace QBank.Rendering;

public static class RenderingServiceCollectionExtensions
{
    public static IServiceCollection AddQBankRendering(this IServiceCollection services,
        IConfiguration configuration, string? dataDirectory = null)
    {
        var options = new RenderingOptions();
        configuration.GetSection(RenderingOptions.SectionName).Bind(options);
        if (string.IsNullOrWhiteSpace(options.CacheDirectory) ||
            options.CacheDirectory == "data/render-cache")
        {
            options.CacheDirectory = Path.Combine(dataDirectory ?? "data", "render-cache");
        }
        else if (!Path.IsPathRooted(options.CacheDirectory) && dataDirectory is not null)
        {
            options.CacheDirectory = Path.Combine(dataDirectory, options.CacheDirectory);
        }
        options.CacheDirectory = Path.GetFullPath(options.CacheDirectory);
        services.AddSingleton(options);
        services.AddSingleton<IRendererProcess, RendererProcess>();
        services.AddSingleton<IFormulaCache, FileFormulaCache>();
        services.AddSingleton<IFormulaRenderer, RatexFormulaRenderer>();
        services.AddSingleton<PaperFingerprint>();
        services.AddSingleton<PaperRenderModelBuilder>();
        services.AddSingleton<IPaperLayoutRenderer, TypstPaperRenderer>();
        services.AddSingleton<PaperExportService>();
        return services;
    }
}
