using System.Text.Json;
namespace QBank.Server.Endpoints.Sync;

/// <summary>Independent rollback switches for previously available plan and replay.
/// Legacy M1 calculation mode and confirmed receipts are deliberately outside these gates.</summary>
internal static class StudyFeatureGates
{
    static bool Enabled(HttpContext context,string key)
    {
        var value=context.RequestServices.GetRequiredService<IConfiguration>()[key];
        return value is null||bool.TryParse(value,out var enabled)&&enabled;
    }
    public static bool Plan(HttpContext context)=>Enabled(context,"Study:EnableDailyPlan");
    public static bool Replay(HttpContext context)=>Enabled(context,"Study:EnableCalcReplay");
    public static bool IsReplay(JsonElement item)=>
        Api.Text(item,"entity").Trim().Equals(StudySessionContract.Entity,StringComparison.OrdinalIgnoreCase)&&
        item.TryGetProperty("payload",out var payload)&&payload.ValueKind==JsonValueKind.Object&&Api.Text(payload,"mode")=="replay"&&
        !payload.TryGetProperty("deletedAt",out _);
    public static IResult? Reject(HttpContext context,bool plan,bool replay)=>
        plan&&!Plan(context)?Api.Error(503,"FEATURE_DISABLED","每日学习计划暂未开放"):
        replay&&!Replay(context)?Api.Error(503,"FEATURE_DISABLED","速算原题重练暂未开放"):null;
}