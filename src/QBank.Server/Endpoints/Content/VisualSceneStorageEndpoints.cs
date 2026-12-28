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
    private sealed record Scene(string Gid,int QuestionRev,int SceneRev,string Json,bool Valid,string[] Issues,bool ReviewReady=true,VisualMeshSceneContract.Scene? Mesh=null);

    public static IEndpointRouteBuilder MapVisualSceneStorageEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet(Route+"/draft", async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c,kind))return Disabled();if(!Kind(kind))return Missing();
            var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
            if(q is null||q.Disabled!=0)return Missing();
            var fingerprint=LessonScripts.QuestionFingerprint(q);
            var draft=await FindDraft(db,owner.Id,gid,kind);
            var latest=await db.VisualSceneVersions.AsNoTracking().Where(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind).OrderByDescending(x=>x.Revision).FirstOrDefaultAsync();
            var stale=draft is not null&&(draft.QuestionRev!=q.Rev||draft.QuestionFingerprint!=fingerprint);
            var stored=draft is null?null:ReadStored(draft.SceneJson,draft.SceneHash,kind,draft.QuestionGid,draft.QuestionRev,draft.Revision);var valid=stored is {Valid:true};
            return Results.Json(new {schemaVersion=1,kind,questionGid=gid,questionRev=q.Rev,questionFingerprint=fingerprint,draftRev=draft?.Revision??0,
                stale,scene=valid?JsonPayload(draft!.SceneJson):(JsonElement?)null,readyToPublish=valid&&stored!.ReviewReady&&!stale,meshHash=stored?.Mesh?.MeshHash,humanReviewed=stored?.Mesh?.HumanReview is not null,
                publishedRevision=latest?.Revision,publishedStale=latest is not null&&(latest.QuestionRev!=q.Rev||latest.QuestionFingerprint!=fingerprint),
                learningEnabled=false},JsonSerializerOptions.Web);
        });

        app.MapPut(Route+"/draft",async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c,kind))return Disabled();if(!Kind(kind))return Missing();
            var body=await Api.ReadJson(ctx.Request,Limit(kind)+2048);
            if(body is not {ValueKind:JsonValueKind.Object} root||!Envelope(root,true,out var baseRev,out var baseDraftRev,kind=="static-mesh")||!root.TryGetProperty("scene",out var raw)
                ||System.Text.Encoding.UTF8.GetByteCount(raw.GetRawText())>Limit(kind)||Parse(raw,kind) is not { } scene)return Bad();
            if(!scene.Valid)return Invalid(scene.Issues);
            if(scene.Mesh?.HumanReview is not null)return Api.Error(422,"MESH_REVIEW_SERVER_ONLY","人工复核必须通过独立确认接口");
            if(scene.Gid!=gid||scene.QuestionRev!=baseRev||scene.SceneRev!=baseDraftRev+1)return VersionConflict();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
                if(q is null||q.Disabled!=0)return Missing();
                if(q.Rev!=baseRev)return VersionConflict();
                var fingerprint=LessonScripts.QuestionFingerprint(q);
                if(!FingerprintMatches(root,fingerprint,kind))return VersionConflict();
                var draft=await FindDraft(db,owner.Id,gid,kind);
                var hash=ContentVersioning.Sha256(scene.Json);
                if(draft is not null&&draft.Revision==baseDraftRev+1&&draft.SceneHash==hash&&draft.SceneJson==scene.Json&&draft.QuestionRev==q.Rev&&draft.QuestionFingerprint==fingerprint)
                    return DraftResult(draft,scene);
                if((draft?.Revision??0)!=baseDraftRev)return DraftConflict(draft?.Revision??0);
                if(draft is null)
                {
                    draft=new VisualSceneDraftRow {AccountId=owner.Id,QuestionGid=gid,Kind=kind};db.VisualSceneDrafts.Add(draft);
                }
                draft.Revision=baseDraftRev+1;draft.QuestionRev=q.Rev;draft.QuestionFingerprint=fingerprint;
                draft.SceneJson=scene.Json;draft.SceneHash=hash;draft.UpdatedAt=Api.Now();
                await db.SaveChangesAsync();await tx.CommitAsync();return DraftResult(draft,scene);
            }
            catch(Exception e) when(Concurrent(e)){return Conflict();}
        });

        // Explicit owner confirmation binds exact corrected bytes and increments CAS; PUT can never forge this marker.
        app.MapPost("/v1/editor/questions/{gid}/scene/static-mesh/review",async (HttpContext ctx,QBankDbContext db,string gid,IConfiguration c)=>
        {
            const string kind="static-mesh";
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c,kind))return Disabled();
            var body=await Api.ReadJson(ctx.Request,4096);
            if(body is not {ValueKind:JsonValueKind.Object} root||!ReviewEnvelope(root,out var baseRev,out var draftRev,out var meshHash,out var note))return Bad();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
                if(q is null||q.Disabled!=0)return Missing();
                var fingerprint=LessonScripts.QuestionFingerprint(q);
                if(q.Rev!=baseRev||!FingerprintMatches(root,fingerprint,kind))return VersionConflict();
                var draft=await FindDraft(db,owner.Id,gid,kind);
                if(draft is null)return DraftConflict(0);
                if(draft.QuestionRev!=baseRev||draft.QuestionFingerprint!=fingerprint)return VersionConflict();
                if(ReadStored(draft.SceneJson,draft.SceneHash,kind,gid,baseRev,draft.Revision) is not {Valid:true,Mesh:{ } m} stored)return Corrupt();
                if(m.MeshHash!=meshHash)return Api.Error(409,"MESH_HASH_CONFLICT","当前校正网格与复核内容不一致");
                // Same confirmation lost its response: only exact hash/note/expected next revision replays.
                if(draft.Revision==draftRev+1&&m.HumanReview is { } prior&&prior.MeshHash==meshHash&&prior.Note==note)return DraftResult(draft,stored);
                if(draft.Revision!=draftRev)return DraftConflict(draft.Revision);
                if(m.HumanReview is not null)return Api.Error(409,"MESH_ALREADY_REVIEWED","此修订已完成复核；如需修改，请保存新草稿");
                var now=Api.Now();
                var reviewed=m with{SceneRev=draftRev+1,HumanReview=new(meshHash,now,note)};
                var json=JsonSerializer.Serialize(reviewed,JsonSerializerOptions.Web);
                draft.Revision=reviewed.SceneRev;draft.SceneJson=json;draft.SceneHash=ContentVersioning.Sha256(json);draft.UpdatedAt=now;
                await db.SaveChangesAsync();await tx.CommitAsync();
                return DraftResult(draft,new Scene(gid,baseRev,reviewed.SceneRev,json,true,[],true,reviewed));
            }
            catch(Exception e) when(Concurrent(e)){return Conflict();}
        });
        app.MapPost(Route+"/publish",async (HttpContext ctx,QBankDbContext db,string gid,string kind,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c,kind))return Disabled();if(!Kind(kind))return Missing();
            var body=await Api.ReadJson(ctx.Request,2048);
            if(body is not {ValueKind:JsonValueKind.Object} root||!Envelope(root,false,out var baseRev,out var draftRev,kind=="static-mesh")||draftRev==0)return Bad();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db,owner.Id);
                var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
                if(q is null||q.Disabled!=0)return Missing();
                var fingerprint=LessonScripts.QuestionFingerprint(q);
                if(q.Rev!=baseRev||!FingerprintMatches(root,fingerprint,kind))return VersionConflict();
                var existing=await db.VisualSceneVersions.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind&&x.Revision==draftRev);
                if(existing is not null)
                {
                    if(existing.QuestionRev!=baseRev||existing.QuestionFingerprint!=fingerprint)return VersionConflict();
                    return ReadStored(existing.SnapshotJson,existing.SnapshotHash,kind,gid,baseRev,draftRev) is {Valid:true,ReviewReady:true}?Published(existing):Corrupt();
                }
                var draft=await FindDraft(db,owner.Id,gid,kind);
                if(draft is null||draft.Revision!=draftRev)return DraftConflict(draft?.Revision??0);
                if(draft.QuestionRev!=baseRev||draft.QuestionFingerprint!=fingerprint)return VersionConflict();
                if(ReadStored(draft.SceneJson,draft.SceneHash,kind,gid,baseRev,draftRev) is not {Valid:true} ready)return Corrupt();
                if(!ready.ReviewReady)return Api.Error(409,"MESH_REVIEW_REQUIRED","冻结前必须人工复核当前网格");
                var row=new VisualSceneVersionRow{AccountId=owner.Id,QuestionGid=gid,Kind=kind,Revision=draftRev,QuestionRev=baseRev,
                    QuestionFingerprint=fingerprint,SnapshotJson=draft.SceneJson,SnapshotHash=draft.SceneHash,PublishedAt=Api.Now()};
                db.VisualSceneVersions.Add(row);await db.SaveChangesAsync();await tx.CommitAsync();return Published(row);
            }
            catch(Exception e) when(Concurrent(e)){return Conflict();}
        });

        app.MapGet(Route+"/versions/{revision:int}", async (HttpContext ctx,QBankDbContext db,string gid,string kind,int revision,IConfiguration c)=>
        {
            var owner=await Owner(ctx,db);if(owner is null)return Api.Unauthorized();
            if(!Enabled(c,kind))return Disabled();if(!Kind(kind)||revision<1)return Missing();
            var q=await ContentStore.LoadQuestionAsync(db,owner.Id,gid);
            if(q is null||q.Disabled!=0)return Missing();
            var row=await db.VisualSceneVersions.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner.Id&&x.QuestionGid==gid&&x.Kind==kind&&x.Revision==revision);
            if(row is null)return Missing();
            if(ReadStored(row.SnapshotJson,row.SnapshotHash,kind,gid,row.QuestionRev,revision) is not {Valid:true,ReviewReady:true})return Corrupt();
            return Results.Json(new {publishedRevision=row.Revision,row.QuestionRev,row.QuestionFingerprint,row.SnapshotHash,row.PublishedAt,
                stale=row.QuestionRev!=q.Rev||row.QuestionFingerprint!=LessonScripts.QuestionFingerprint(q),scene=JsonPayload(row.SnapshotJson),learningEnabled=false},JsonSerializerOptions.Web);
        });
        return app;
    }
    private static bool Kind(string k)=>k is "vector2d" or "cube-net" or "static-mesh";
    private static int Limit(string k)=>k=="static-mesh"?VisualMeshSceneContract.MaxSceneBytes:k=="cube-net"?16*1024:VisualVectorContract.MaxBytes;
    private static bool Enabled(IConfiguration c,string kind)=>c.GetValue<bool>("Training:EnableVisualSceneStorage")&&(kind!="static-mesh"||c.GetValue<bool>("Training:EnableVisualMeshSceneStorage"));
    private static async Task<Account?> Owner(HttpContext ctx,QBankDbContext db)
    {ctx.Response.Headers.CacheControl="no-store";return await Api.Auth(ctx.Request,db,Api.Now());}
    private static bool Envelope(JsonElement root,bool scene,out int baseRev,out int draftRev,bool mesh=false)
    {
        baseRev=draftRev=0;
        var keys=new HashSet<string>(StringComparer.Ordinal){"schemaVersion","baseQuestionRev","baseDraftRev"};
        if(scene)keys.Add("scene");
        if(mesh)keys.Add("baseQuestionFingerprint");
        foreach(var prop in root.EnumerateObject())if(!keys.Remove(prop.Name))return false;
        return keys.Count==0&&Int(root,"schemaVersion",out var v)&&v==1&&Int(root,"baseQuestionRev",out baseRev)&&baseRev>=1
            &&Int(root,"baseDraftRev",out draftRev)&&draftRev>=0&&draftRev<int.MaxValue&&(!mesh||VisualMeshSceneContract.ValidHash(StrictText(root,"baseQuestionFingerprint")));
    }
    private static bool ReviewEnvelope(JsonElement root,out int baseRev,out int draftRev,out string meshHash,out string note)
    {
        baseRev=draftRev=0;meshHash=note="";
        var keys=new HashSet<string>(StringComparer.Ordinal){"schemaVersion","baseQuestionRev","baseDraftRev","baseQuestionFingerprint","meshHash","reviewNote","confirmed"};
        foreach(var p in root.EnumerateObject())if(!keys.Remove(p.Name))return false;
        if(keys.Count!=0||!Int(root,"schemaVersion",out var schema)||schema!=1||!Int(root,"baseQuestionRev",out baseRev)||baseRev<1||
            !Int(root,"baseDraftRev",out draftRev)||draftRev<=0||draftRev>=int.MaxValue||root.GetProperty("confirmed").ValueKind!=JsonValueKind.True||
            !VisualMeshSceneContract.ValidHash(StrictText(root,"baseQuestionFingerprint")))return false;
        meshHash=StrictText(root,"meshHash");note=StrictText(root,"reviewNote");
        return VisualMeshSceneContract.ValidHash(meshHash)&&VisualMeshSceneContract.ValidNote(note);
    }
    private static bool FingerprintMatches(JsonElement root,string fingerprint,string kind)=>kind!="static-mesh"||StrictText(root,"baseQuestionFingerprint")==fingerprint;
    private static string StrictText(JsonElement j,string key)=>j.TryGetProperty(key,out var p)&&p.ValueKind==JsonValueKind.String?p.GetString()??"":"";
    private static bool Int(JsonElement j,string key,out int v){v=0;return j.TryGetProperty(key,out var p)&&p.ValueKind==JsonValueKind.Number&&p.TryGetInt32(out v);}
    private static Scene? ParseMesh(JsonElement raw)
    {
        if(VisualMeshSceneContract.Parse(raw) is not { } m)return null;
        var issues=VisualMeshSceneContract.Validate(m);
        return new(m.QuestionGid,m.QuestionRev,m.SceneRev,JsonSerializer.Serialize(m,JsonSerializerOptions.Web),issues.Length==0,issues,m.HumanReview is not null,m);
    }
    private static Scene? Parse(JsonElement raw,string k)
    {
        if(k=="static-mesh")return ParseMesh(raw);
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
    private static IResult DraftResult(VisualSceneDraftRow d,Scene s)=>Results.Json(new{draftRev=d.Revision,d.SceneHash,d.UpdatedAt,readyToPublish=s.ReviewReady,meshHash=s.Mesh?.MeshHash,humanReviewed=s.Mesh?.HumanReview is not null,learningEnabled=false},JsonSerializerOptions.Web);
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