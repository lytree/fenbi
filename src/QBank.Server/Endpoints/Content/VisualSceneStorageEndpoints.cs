using System.Data;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using QBank.Server.Contracts;

namespace QBank.Server.Endpoints.Content;
/// <summary>Owner-only authored scene drafts and immutable QA publications. No learning delivery.</summary>
public static class VisualSceneStorageEndpoints
{
    private const string Route="/v1/editor/questions/{gid}/scene/{kind}";
    private sealed record Scene(string Gid,int QuestionRev,int SceneRev,string Json,bool Valid,string[] Issues);

    public static IEndpointRouteBuilder MapVisualSceneStorageEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet(Route+"/draft", async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c))return Disabled();if(!Kind(kind))return Missing();
            var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
            if(q is null||q.Disabled!=0)return Missing();
            var fingerprint=LessonScripts.QuestionFingerprint(q);
            var draft=await FindDraft(db,owner.Id,gid,kind);
            var latest=await db.VisualSceneVersions.AsNoTracking().Where(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind).OrderByDescending(x=>x.Revision).FirstOrDefaultAsync();
            var stale=draft is not null&&(draft.QuestionRev!=q.Rev||draft.QuestionFingerprint!=fingerprint);
            var valid=draft is not null&&ReadStored(draft.SceneJson,draft.SceneHash,kind,draft.QuestionGid,draft.QuestionRev,draft.Revision) is {Valid:true};
            return Results.Json(new {schemaVersion=1,kind,questionGid=gid,questionRev=q.Rev,draftRev=draft?.Revision??0,
                stale,scene=valid?JsonPayload(draft!.SceneJson):(JsonElement?)null,readyToPublish=valid&&!stale,
                publishedRevision=latest?.Revision,publishedStale=latest is not null&&(latest.QuestionRev!=q.Rev||latest.QuestionFingerprint!=fingerprint),
                learningEnabled=false},JsonSerializerOptions.Web);
        });

        app.MapPut(Route+"/draft",async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c))return Disabled();if(!Kind(kind))return Missing();
            var body=await Api.ReadJson(ctx.Request,Limit(kind)+2048);
            if(body is not {ValueKind:JsonValueKind.Object} root||!Envelope(root,true,out var baseRev,out var baseDraftRev)||!root.TryGetProperty("scene",out var raw)
                ||System.Text.Encoding.UTF8.GetByteCount(raw.GetRawText())>Limit(kind)||Parse(raw,kind) is not { } scene)return Bad();
            if(!scene.Valid)return Invalid(scene.Issues);
            if(scene.Gid!=gid||scene.QuestionRev!=baseRev||scene.SceneRev!=baseDraftRev+1)return VersionConflict();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
                if(q is null||q.Disabled!=0)return Missing();
                if(q.Rev!=baseRev)return VersionConflict();
                var fingerprint=LessonScripts.QuestionFingerprint(q);
                var draft=await FindDraft(db,owner.Id,gid,kind);
                var hash=ContentVersioning.Sha256(scene.Json);
                if(draft is not null&&draft.Revision==baseDraftRev+1&&draft.SceneHash==hash&&draft.SceneJson==scene.Json&&draft.QuestionRev==q.Rev&&draft.QuestionFingerprint==fingerprint)
                    return DraftResult(draft);
                if((draft?.Revision??0)!=baseDraftRev)return DraftConflict(draft?.Revision??0);
                if(draft is null)
                {
                    draft=new VisualSceneDraftRow {AccountId=owner.Id,QuestionGid=gid,Kind=kind};db.VisualSceneDrafts.Add(draft);
                }
                draft.Revision=baseDraftRev+1;draft.QuestionRev=q.Rev;draft.QuestionFingerprint=fingerprint;
                draft.SceneJson=scene.Json;draft.SceneHash=hash;draft.UpdatedAt=Api.Now();
                await db.SaveChangesAsync();await tx.CommitAsync();return DraftResult(draft);
            }
            catch(Exception e) when(Concurrent(e)){return Conflict();}
        });

        app.MapPost(Route+"/publish",async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c))return Disabled();if(!Kind(kind))return Missing();
            var body=await Api.ReadJson(ctx.Request,2048);
            if(body is not {ValueKind:JsonValueKind.Object} root||!Envelope(root,false,out var baseRev,out var draftRev)||draftRev==0)return Bad();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
                if(q is null||q.Disabled!=0)return Missing();
                var fingerprint=LessonScripts.QuestionFingerprint(q);
                if(q.Rev!=baseRev)return VersionConflict();
                var existing=await db.VisualSceneVersions.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind&&x.Revision==draftRev);
                if(existing is not null)
                {
                    if(existing.QuestionRev!=baseRev||existing.QuestionFingerprint!=fingerprint)return VersionConflict();
                    return ReadStored(existing.SnapshotJson,existing.SnapshotHash,kind,gid,baseRev,draftRev) is {Valid:true}?Published(existing):Corrupt();
                }
                var draft=await FindDraft(db,owner.Id,gid,kind);
                if(draft is null||draft.Revision!=draftRev)return DraftConflict(draft?.Revision??0);
                if(draft.QuestionRev!=baseRev||draft.QuestionFingerprint!=fingerprint)return VersionConflict();
                if(ReadStored(draft.SceneJson,draft.SceneHash,kind,gid,baseRev,draftRev) is not {Valid:true})return Corrupt();
                var row=new VisualSceneVersionRow{AccountId=owner.Id,QuestionGid=gid,Kind=kind,Revision=draftRev,QuestionRev=baseRev,
                    QuestionFingerprint=fingerprint,SnapshotJson=draft.SceneJson,SnapshotHash=draft.SceneHash,PublishedAt=Api.Now()};
                db.VisualSceneVersions.Add(row);await db.SaveChangesAsync();await tx.CommitAsync();return Published(row);
            }
            catch(Exception e) when(Concurrent(e)){return Conflict();}
        });

        app.MapGet(Route+"/versions/{revision:int}", async (HttpContext ctx,QBankDbContext db,string gid,string kind,int revision,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c))return Disabled();if(!Kind(kind)||revision<1)return Missing();
            var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
            if(q is null||q.Disabled!=0)return Missing();
            var row=await db.VisualSceneVersions.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind&&x.Revision==revision);
            if(row is null)return Missing();
            if(ReadStored(row.SnapshotJson,row.SnapshotHash,kind,gid,row.QuestionRev,revision) is not {Valid:true})return Corrupt();
            return Results.Json(new {publishedRevision=row.Revision,row.QuestionRev,row.QuestionFingerprint,row.SnapshotHash,row.PublishedAt,
                stale=row.QuestionRev!=q.Rev||row.QuestionFingerprint!=LessonScripts.QuestionFingerprint(q),scene=JsonPayload(row.SnapshotJson),learningEnabled=false},JsonSerializerOptions.Web);
        });
        return app;
    }
    private static bool Kind(string k)=>k is "vector2d" or "cube-net";
    private static int Limit(string k)=>k=="cube-net"?16*1024:VisualVectorContract.MaxBytes;
    private static bool Enabled(IConfiguration c)=>c.GetValue<bool>("Training:EnableVisualSceneStorage");
    private static async Task<Account?> Owner(HttpContext ctx,QBankDbContext db)
    {ctx.Response.Headers.CacheControl="no-store";return await Api.Auth(ctx.Request,db,Api.Now());}
    private static bool Envelope(JsonElement root,bool scene,out int baseRev,out int draftRev)
    {
        baseRev=draftRev=0;
        var keys=new HashSet<string>(StringComparer.Ordinal){"schemaVersion","baseQuestionRev","baseDraftRev"};
        if(scene)keys.Add("scene");
        foreach(var prop in root.EnumerateObject())if(!keys.Remove(prop.Name))return false;
        return keys.Count==0&&Int(root,"schemaVersion",out var v)&&v==1&&Int(root,"baseQuestionRev",out baseRev)&&baseRev>=1
            &&Int(root,"baseDraftRev",out draftRev)&&draftRev>=0&&draftRev<int.MaxValue;
    }
    private static bool Int(JsonElement j,string key,out int v){v=0;return j.TryGetProperty(key,out var p)&&p.ValueKind==JsonValueKind.Number&&p.TryGetInt32(out v);}
    private static Scene? Parse(JsonElement raw,string k)
    {
        if(k=="cube-net"&&VisualCubeNetContract.Parse(raw) is { } cube)
        {
            var result=VisualCubeNetContract.Validate(cube);
            return new(cube.QuestionGid,cube.QuestionRev,cube.SceneRev,JsonSerializer.Serialize(cube,JsonSerializerOptions.Web),result.Ok,result.Ok?[]:[result.Code]);
        }
        if(k=="vector2d"&&VisualVectorContract.Parse(raw) is { } vector)
        {
            var issues=VisualVectorContract.Validate(vector);
            return new(vector.QuestionGid,vector.QuestionRev,vector.SceneRev,JsonSerializer.Serialize(vector,JsonSerializerOptions.Web),issues.Count==0,issues.Select(e=>e.Code).ToArray());
        }
        return null;
    }
    private static Scene? ReadStored(string json,string hash,string kind,string gid,int questionRev,int rev)
    {
        if(ContentVersioning.Sha256(json)!=hash)return null;
        try
        {
            using var doc=JsonDocument.Parse(json);var s=Parse(doc.RootElement,kind);
            return s is not null&&s.Gid==gid&&s.QuestionRev==questionRev&&s.SceneRev==rev?s:null;
        }
        catch(JsonException){return null;}
    }
    private static JsonElement JsonPayload(string json){using var doc=JsonDocument.Parse(json);return doc.RootElement.Clone();}
    private static Task<VisualSceneDraftRow?> FindDraft(QBankDbContext db,string owner,string gid,string kind)=>
        db.VisualSceneDrafts.SingleOrDefaultAsync(x=>x.AccountId==owner&&x.QuestionGid==gid&&x.Kind==kind);
    private static IResult DraftResult(VisualSceneDraftRow d)=>Results.Json(new{draftRev=d.Revision,d.SceneHash,d.UpdatedAt,readyToPublish=true,learningEnabled=false},JsonSerializerOptions.Web);
    private static IResult Published(VisualSceneVersionRow v)=>Results.Json(new{publishedRevision=v.Revision,v.SnapshotHash,v.PublishedAt,learningEnabled=false},JsonSerializerOptions.Web);
    private static IResult Bad()=>Api.Error(400,"BAD_SCENE","场景请求格式不合法");
    private static IResult Missing()=>Api.Error(404,"NOT_FOUND","找不到场景或题目");
    private static IResult Disabled()=>Api.Error(503,"SCENE_STORAGE_DISABLED","场景保存暂未开放");
    private static IResult VersionConflict()=>Api.Error(409,"CONTENT_VERSION_CONFLICT","题目内容版本不匹配");
    private static IResult DraftConflict(int rev)=>Api.Error(409,"DRAFT_VERSION_CONFLICT","草稿版本变化，请重新加载",new{draftRev=rev});
    private static IResult Conflict()=>Api.Error(409,"SCENE_STORAGE_CONFLICT","场景并发更新");
    private static IResult Invalid(string[] issues)=>Results.Json(new{code="SCENE_INVALID",issues},statusCode:422);
    private static IResult Corrupt()=>Api.Error(409,"SCENE_INTEGRITY_FAILED","场景完整性校验失败");
    private static bool Concurrent(Exception e)=>e is DbUpdateConcurrencyException||e is PostgresException{SqlState:"40001" or "40P01" or "23505"}
        ||e is SqliteException{SqliteErrorCode:5 or 6 or 19}||(e.InnerException is { } i&&Concurrent(i));
}