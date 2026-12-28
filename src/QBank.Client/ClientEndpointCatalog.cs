namespace QBank.Server.Endpoints;

/// <summary>
/// 学习端 / 非编辑端点的唯一映射目录。中心 Server 与本地 QBank.Web 都调用此目录，
/// 避免两端各自维护路由清单而漏映射或重复映射。
/// </summary>
public static class ClientEndpointCatalog
{
    public static IEndpointRouteBuilder MapClientEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapAuthEndpoints();
        app.MapDeviceEndpoints();
        app.MapLearningClientEndpoints();

        app.MapLibraryReadEndpoints();
        app.MapContentV2Endpoints();
        app.MapContentVersionEndpoints();
        app.MapPaperReadEndpoints();
        app.MapQuestionReadEndpoints();
        app.MapLessonReadEndpoints();
        app.MapSearchEndpoints();

        app.MapAiEndpoints();
        app.MapWebStateEndpoints();
        app.MapLearningTransfer();
        app.MapLibraryPackage();
        app.MapRecordEndpoints();
        app.MapVisualSceneReviewEndpoints();
        app.MapPrivateAnswerPageEndpoints();
        app.MapPrivateAnswerPackageEndpoints();
        app.MapPrivateAnswerTransferEndpoints();
        app.MapPrivateAnswerRecordTransferEndpoints();
        app.MapRecordBackupEndpoints();
        app.MapReviewEndpoints();
        app.MapSyncEndpoints();
        app.MapStudyContrastLearningReads(StudyContrastKeyStore.LoadAsync);
        app.MapStudyExportEndpoints();
        app.MapFileReadEndpoints();

        // 公式 SVG、内容指纹清单与整卷导出：只要「看卷 / 打印」就需要，属于非编辑链路。
        app.MapRenderingEndpoints();

        return app;
    }
}
