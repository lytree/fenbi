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
        app.MapAnnotationEndpoints();
        app.MapLectureLaunchEndpoints();
        app.MapLessonEndpoints();

        app.MapDedupeEndpoints();
        app.MapImportEndpoints();
        app.MapAttemptImportEndpoints();
        app.MapGradingEndpoints();
        app.MapReciteEndpoints();

        app.MapAuditEndpoints();
        app.MapMcpEndpoints();
        app.MapBackupEndpoints();
        app.MapFileEndpoints();

        return app;
    }
}
