namespace QBank.Server.Endpoints.Support;

/// <summary>管理员级 AI 配置；默认空 = 未配置，直接人工批改。密钥不通过 API 回读。</summary>
public static class AiGradingSettings
{
    public static bool IsConfigured()
    {
        var baseUrl = Environment.GetEnvironmentVariable("QBANK_AI_BASE_URL") ?? "";
        var model = Environment.GetEnvironmentVariable("QBANK_AI_MODEL") ?? "";
        var apiKey = Environment.GetEnvironmentVariable("QBANK_AI_API_KEY") ?? "";
        return baseUrl.Trim().Length > 0 && model.Trim().Length > 0 && apiKey.Length > 0;
    }
}
