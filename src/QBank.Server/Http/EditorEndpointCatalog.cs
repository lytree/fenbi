using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Grading;

namespace QBank.Server.Http;

/// <summary>
/// 编辑、导入、查重、背诵、审计、备份、MCP 与写文件端点的唯一映射目录。
/// 非编辑 GET 与公式渲染 / 整卷导出由 QBank.Client 的 ClientEndpointCatalog 负责。
/// </summary>
public static class EditorEndpointCatalog
{
    public static IEndpointRouteBuilder MapEditorEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapLibraryEndpoints();
        app.MapPaperSetEndpoints();
        app.MapPaperEndpoints();
        app.MapPaperVersionEndpoints();
        app.MapQuestionEndpoints();
        app.MapPaperCompletenessEndpoints();
        app.MapEssayConfigurationEndpoints();
        app.MapEssayConfigurationStorageEndpoints();
        app.MapEssayAttemptClockEndpoints();
        app.MapEssayGradingPreviewEndpoints();
        app.MapEssayLearningEndpoints();
        app.MapMathTimedReceiptEndpoints();
        app.MapVisualScenePreviewEndpoints();
        app.MapVisualSceneStorageEndpoints();
        app.MapVisualModelCandidateEndpoints();
        app.MapAnnotationEndpoints();
        app.MapLectureLaunchEndpoints();
        app.MapLessonEndpoints();

        app.MapDedupeEndpoints();
        app.MapImportEndpoints();
        app.MapAttemptImportEndpoints();
        app.MapGradingEndpoints();
        app.MapReciteEndpoints();
        // V1 personal editor owner scope; never mapped by the local learning-only host.
        app.MapStudyContrastEditor(StudyContrastKeyStore.LoadAsync,(ctx,owner)=>ContrastSync.Enabled(ctx)&&owner.Id.Length>0);

        app.MapAuditEndpoints();
        app.MapMcpEndpoints();
        app.MapBackupEndpoints();
        app.MapFileEndpoints();

        return app;
    }
}
