using QBank.Server.Endpoints.Support;
using Microsoft.Extensions.Configuration;

namespace QBank.Server.Grading;

/// <summary>One configuration path for capability, direct suggestions and jobs. No secrets are returned by API.</summary>
public sealed class AiGatewaySettings
{
    public string BaseUrl { get; }
    public string ApiKey { get; }
    public string Model { get; }
    public bool SupportsImages { get; }
    private AiGatewaySettings(string baseUrl, string apiKey, string model, bool supportsImages)
    {
        BaseUrl = baseUrl; ApiKey = apiKey; Model = model; SupportsImages=supportsImages;
    }

    public static AiGatewaySettings? Load(IConfiguration config)
    {
        static string First(params string?[] values) =>
            values.FirstOrDefault(x => !string.IsNullOrWhiteSpace(x))?.Trim() ?? "";
        var url = First(config["AI:BaseUrl"], Environment.GetEnvironmentVariable("QBANK_AI_BASE_URL"), Environment.GetEnvironmentVariable("QBANK_AI_URL"));
        var key = First(config["AI:ApiKey"], Environment.GetEnvironmentVariable("QBANK_AI_API_KEY"), Environment.GetEnvironmentVariable("QBANK_AI_KEY"));
        var model = First(config["AI:Model"], Environment.GetEnvironmentVariable("QBANK_AI_MODEL"), "gpt-4o-mini");
        if (key.Length == 0 || !Uri.TryCreate(url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)) return null;
        return new AiGatewaySettings(url, key, model, bool.TryParse(config["AI:SupportsImages"],out var visual)&&visual);
    }

    public static AiGatewaySettings? LoadGrading(IConfiguration config)
    {
        const string prefix="AI:Grading:Local:";
        var url=(config[prefix+"BaseUrl"]??"").Trim();
        var key=(config[prefix+"ApiKey"]??"").Trim();
        var model=(config[prefix+"Model"]??"").Trim();
        // An explicitly selected local grading backend must not fail over to an external backend.
        if(url.Length==0&&key.Length==0&&model.Length==0)return Load(config);
        if(url.Length==0||key.Length==0||model.Length==0||!Uri.TryCreate(url,UriKind.Absolute,out var uri)
            || uri.Scheme is not ("http" or "https") || uri.UserInfo.Length!=0||uri.Query.Length!=0||uri.Fragment.Length!=0)return null;
        return new AiGatewaySettings(url,key,model,bool.TryParse(config[prefix+"SupportsImages"],out var visual)&&visual);
    }

    public static OpenAiCompatibleGrader CreateGrader(HttpClient http, IConfiguration config)
    {
        var settings = LoadGrading(config);
        return new OpenAiCompatibleGrader(http, settings?.BaseUrl ?? "", settings?.Model ?? "", settings?.ApiKey ?? "",settings?.SupportsImages??false);
    }
}
