using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>Read-only cube-net review for submitted records rendered from trusted frozen evidence.</summary>
public static class VisualSceneReviewEndpoints
{
    public static IEndpointRouteBuilder MapVisualSceneReviewEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/visual-scene-review/status",async(HttpContext ctx,QBankDbContext db,IConfiguration config)=>
        {
            ctx.Response.Headers.CacheControl="private, no-store";
            if(await Api.Auth(ctx.Request,db,Api.Now()) is null)return Api.Unauthorized();
            var enabled=config.GetValue<bool>("Training:EnableVisualSceneReview");
            return Results.Json(new{enabled,schemaVersion=1,kinds=enabled?new[]{"cube-net"}:Array.Empty<string>()},JsonSerializerOptions.Web);
        });
        app.MapGet("/v1/records/{recordGid}/questions/{questionGid}/visual-scene/cube-net",async(
            HttpContext ctx,QBankDbContext db,string recordGid,string questionGid,IConfiguration config)=>
        {
            ctx.Response.Headers.CacheControl="private, no-store";
            var owner=await Api.Auth(ctx.Request,db,Api.Now());
            if(owner is null)return Api.Unauthorized();
            if(!config.GetValue<bool>("Training:EnableVisualSceneReview"))return Missing();
            var record=await db.Records.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner.Id&&r.Gid==recordGid);
            if(record is null||record.Status is not ("done" or "submitted")||record.SubmittedAt<=0)return Missing();
            if(await db.DraftAnswers.AnyAsync(d=>d.RecordGid==recordGid))return Missing();
            var answer=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(a=>a.RecordGid==recordGid&&a.QuestionGid==questionGid);
            if(answer is null)return Missing();
            var evidence=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(e=>e.RecordGid==recordGid&&e.QuestionGid==questionGid);
            if(evidence is null||evidence.Position!=answer.Position||evidence.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||
               evidence.SourceQuestionRev<1||evidence.FrozenAt<=0||evidence.FrozenAt>record.SubmittedAt||
               !CheckEvidence(evidence,questionGid))return Missing();

            // Select the last immutable publication that existed by submission; later edits cannot change a historical playback.
            var scene=await db.VisualSceneVersions.AsNoTracking().Where(s=>s.AccountId==owner.Id&&s.QuestionGid==questionGid&&s.Kind=="cube-net"
                &&s.QuestionRev==evidence.SourceQuestionRev&&s.QuestionFingerprint==evidence.ContentFingerprint&&s.PublishedAt<=record.SubmittedAt)
                .OrderByDescending(s=>s.Revision).FirstOrDefaultAsync();
            if(scene is null||scene.PublishedAt<=0||ContentVersioning.Sha256(scene.SnapshotJson)!=scene.SnapshotHash||
                !Valid(scene.SnapshotJson,questionGid,evidence.SourceQuestionRev,scene.Revision))return Missing();
            return Results.Json(new {schemaVersion=1,kind="cube-net",recordGid,questionGid,position=answer.Position,
                questionRev=evidence.SourceQuestionRev,questionFingerprint=evidence.ContentFingerprint,sceneRevision=scene.Revision,
                recordSubmittedAt=record.SubmittedAt,snapshotFrozenAt=evidence.FrozenAt,snapshotSchemaVersion=evidence.SchemaVersion,
                scene.PublishedAt,scene.SnapshotHash,sceneJson=scene.SnapshotJson,answerEditable=false},JsonSerializerOptions.Web);
        });
        return app;
    }

    private static bool CheckEvidence(RecordQuestionSnapshotRow e,string gid)
    {
        try
        {
            using var doc=JsonDocument.Parse(e.ContentJson);var json=doc.RootElement;
            if(json.ValueKind!=JsonValueKind.Object||Api.Text(json,"gid")!=gid||Api.Int(json,"rev")!=e.SourceQuestionRev)return false;
            var q=new Question{Gid=gid,Rev=e.SourceQuestionRev};ContentStore.FillQuestion(q,json,e.FrozenAt);
            // Only simple objective cube questions currently have a compatible renderer.
            if(q.Type!="single"||q.Disabled!=0)return false;
            if(q.ResponseJson=="null")q.ResponseJson="";
            if(q.GradingJson=="null")q.GradingJson="";
            return LessonScripts.QuestionFingerprint(q)==e.ContentFingerprint;
        }
        catch(JsonException){return false;}
    }
    private static bool Valid(string json,string gid,int rev,int sceneRev)
    {
        try
        {
            using var doc=JsonDocument.Parse(json);
            var s=VisualCubeNetContract.Parse(doc.RootElement);
            return s is not null&&s.QuestionGid==gid&&s.QuestionRev==rev&&s.SceneRev==sceneRev&&VisualCubeNetContract.Validate(s).Ok;
        }
        catch(JsonException){return false;}
    }
    private static IResult Missing()=>Api.Error(404,"VISUAL_SCENE_UNAVAILABLE","当前历史题面没有可用空间场景，仍可正常查看解析");
}