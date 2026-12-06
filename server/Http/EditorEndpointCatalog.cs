using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;

namespace QBank.Server.Http;

/// <summary>
/// 编辑、导入、查重、背诵、审计、备份、MCP 与写文件端点的唯一映射目录。
/// 非编辑 GET 由 QBank.Client 的 ClientEndpointCatalog 负责。
/// </summary>
public static class EditorEndpointCatalog
{
    public static IEndpointRouteBuilder MapEditorEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapLibraryEndpoints();
        app.MapPaperEndpoints();
        app.MapQuestionEndpoints();
        app.MapLessonEndpoints();

        app.MapDedupeEndpoints();
        app.MapImportEndpoints();
        app.MapReciteEndpoints();

        app.MapAuditEndpoints();
        app.MapMcpEndpoints();
        app.MapBackupEndpoints();
        app.MapFileEndpoints();
        app.MapRenderingEndpoints();

        return app;
    }
}
