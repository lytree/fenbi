using System.Text.Json;
namespace QBank.Server.Endpoints.Sync;

/// <summary>Retired daily plan entry and independent replay rollback switch.
/// Legacy M1 calculation mode and confirmed receipts are deliberately outside these gates.</summary>
internal static class StudyFeatureGates
{
    static bool Enabled(HttpContext context,string key)
    {
        var value=context.RequestServices.GetRequiredService<IConfiguration>()[key];
        return value is null||bool.TryParse(value,out var enabled)&&enabled;
    }
    // Default off for retired plan; explicit opt-in is only a legacy-client compatibility switch.
    public static bool Plan(HttpContext context)=>bool.TryParse(context.RequestServices.GetRequiredService<IConfiguration>()["Study:EnableDailyPlan"],out var enabled)&&enabled;
    // Preserve archived plans in learning-package migration by default. An explicit false
    // retains the existing emergency rollback behavior for the entire package.
    public static IResult? RejectTransfer(HttpContext context,bool plan,bool replay)=>
        plan&&!Enabled(context,"Study:EnableDailyPlan")?Api.Error(503,"FEATURE_DISABLED","旧计划迁移暂未开放"):
        replay&&!Replay(context)?Api.Error(503,"FEATURE_DISABLED","速算原题重练暂未开放"):null;
    public static bool Replay(HttpContext context)=>Enabled(context,"Study:EnableCalcReplay");
    public static bool IsReplay(JsonElement item)=>
        Api.Text(item,"entity").Trim().Equals(StudySessionContract.Entity,StringComparison.OrdinalIgnoreCase)&&
        item.TryGetProperty("payload",out var payload)&&payload.ValueKind==JsonValueKind.Object&&Api.Text(payload,"mode")=="replay"&&
        !payload.TryGetProperty("deletedAt",out _);
    public static IResult? Reject(HttpContext context,bool plan,bool replay)=>
        plan&&!Plan(context)?Api.Error(503,"FEATURE_DISABLED","每日学习计划已停用"):
        replay&&!Replay(context)?Api.Error(503,"FEATURE_DISABLED","速算原题重练暂未开放"):null;
}