using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Support;

public static class AiGradingSettings
{
    public static bool IsConfigured(IConfiguration config) => AiGatewaySettings.LoadGrading(config) is not null;
}
