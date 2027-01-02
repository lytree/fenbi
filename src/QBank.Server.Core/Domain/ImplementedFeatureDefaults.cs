using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.Memory;

namespace QBank.Server.Domain;

/// <summary>
/// Runtime defaults for released personal learning and implemented editor features.
/// Both standard hosts use this lowest-priority source: explicit configuration (including false)
/// still wins. Endpoint authentication, authority and dependencies are unchanged.
/// Retired daily plans, private signed cross-centre transfer and model dispatch are not enabled here.
/// </summary>
public static class ImplementedFeatureDefaults
{
    private static readonly string[] EnabledKeys =
    [
        "Study:EnableContrast",
        "Study:EnableControlledRecovery",
        "Study:EnablePaceControl",
        "Study:EnableStudyExports",
        "Study:EnableStudyTransfer",
        "Training:EnableEssayLearning",
        "Training:EnableEssayConfigurationStorage",
        "Training:EnableEssayConfigurationPreview",
        "Training:EnableEssayAttemptClock",
        "Training:EnableEssaySubmissionPreview",
        "Training:EnableEssayCatalogPreview",
        "Training:EnableEssayStudyPreview",
        "Training:EnableEssayGradingPreview",
        "Training:EnableEssayRecitationPreview",
        "Training:EnablePrivateAnswerPages",
        "Training:EnableMathTimedReceipt",
        "Training:EnablePrivateAnswerPackages",
        "Training:EnableVisualScenePreview",
        "Training:EnableVisualSceneStorage",
        "Training:EnableVisualMeshSceneStorage",
        "Training:EnableVisualSceneReview",
        "Training:EnableVisualMeshSceneReview"
    ];

    public static void Apply(ConfigurationManager configuration)
    {
        configuration.Sources.Insert(0, new MemoryConfigurationSource
        {
            InitialData = EnabledKeys.Select(key => new KeyValuePair<string, string?>(key, "true"))
        });
    }
}
