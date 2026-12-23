using QBank.Server.Endpoints.Support;
using Microsoft.Extensions.Configuration;

namespace QBank.Server.Grading;

/// <summary>One configuration path for capability, direct suggestions and jobs. No secrets are returned by API.</summary>
public sealed class AiGatewaySettings
{
    public string BaseUrl { get; }
    public string ApiKey { get; }
    public string Model { get; }
    private AiGatewaySettings(string baseUrl, string apiKey, string model)
    {
        BaseUrl = baseUrl; ApiKey = apiKey; Model = model;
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
        return new AiGatewaySettings(url, key, model);
    }

    public static OpenAiCompatibleGrader CreateGrader(HttpClient http, IConfiguration config)
    {
        var settings = Load(config);
        return new OpenAiCompatibleGrader(http, settings?.BaseUrl ?? "", settings?.Model ?? "", settings?.ApiKey ?? "");
    }
}
