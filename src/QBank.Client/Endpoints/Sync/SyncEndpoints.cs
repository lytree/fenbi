using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Sync;

public static class SyncEndpoints
{
    static bool PaceEnabled(HttpRequest request)=>bool.TryParse(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()["Study:EnablePaceControl"],out var enabled)&&enabled;
    public static IEndpointRouteBuilder MapSyncEndpoints(this IEndpointRouteBuilder app)
    {
        StudyControlledRecovery.MapReceipt(app);
        // ---------------------------------------------------------------- 同步上行

        app.MapPost("/v1/sync/push", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            if (root.Value.ValueKind != JsonValueKind.Object || !root.Value.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 items");
            }

            if (items.EnumerateArray().Any(item => item.ValueKind != JsonValueKind.Object))
                return Api.Error(400, "BAD_REQUEST", "同步项必须为对象");
            var entities=items.EnumerateArray().Select(item=>Api.Text(item,"entity").Trim().ToLowerInvariant()).ToArray();
            var study=entities.Any(StudySync.IsEntity);
            var paceWrite=entities.Any(PaceSync.IsEntity);
            var contrastWrite=entities.Contains(StudyContrastSessionContract.Entity,StringComparer.Ordinal);
            // Parent deletion uses the same owner lock as pace result creation, even on the legacy stream.
            // Original attachment receipts and final answer/item writes share the owner transaction lock.
            var ownerLock=study||entities.Any(e=>e is "record_tombstone" or "record" or "record_answer" or "record_item" or "draft_answer" or "review_event");
            // 响应丢失后客户端可重发同一批次。按账号隔离重放结果，避免重复应用已提交的写入。
            var key = request.Headers["Idempotency-Key"].ToString().Trim();
            if (study && key.Length > 200)
                return Api.Error(400, "VALIDATION_FAILED", "学习同步批次标识过长");
            if (!study && key.Length > 0)
            {
                var replay = await db.IdempotencyKeys.AsNoTracking()
                    .FirstOrDefaultAsync(k => k.AccountId == account.Id && k.Key == key);
                if (replay is not null) return Results.Content(replay.ResponseJson, "application/json");
            }

            var results = new List<PushResult>();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                var requestHash = "";
                if(ownerLock)await StudySync.LockOwnerAsync(db,account.Id);
                if (study)
                {
                    // 同账号的学习变更串行写入，并在锁内检查固定批次。

                    if (key.Length > 0)
                    {
                        requestHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(items.GetRawText())));
                        var receipt = await db.StudyPushReceipts.AsNoTracking()
                            .SingleOrDefaultAsync(r => r.AccountId == account.Id && r.Key == key);
                        if (receipt is not null)
                        {
                            return receipt.RequestHash == requestHash
                                ? Results.Content(receipt.ResponseJson, "application/json")
                                : Api.Error(409, "IDEMPOTENCY_KEY_REUSED", "批次内容已变更，请生成新的批次标识");
                        }
                    }
                }
                // Lease and independent rollback gates run after exact receipt replay, before any mutation.
                var leaseError=await PaceSubmissionLease.ValidateAsync(db,account.Id,items);
                if(leaseError!=null)return leaseError;
                var featureError=StudyFeatureGates.Reject(request.HttpContext,entities.Contains(DailyPlan.Entity,StringComparer.Ordinal),items.EnumerateArray().Any(StudyFeatureGates.IsReplay));
                if(featureError!=null)return featureError;
                // A rejected gate is not receipted. Clients can retry the identical batch after re-enabling.
                if(paceWrite&&!PaceEnabled(request))return Api.Error(503,"FEATURE_DISABLED","模块控时暂未开放");
                if(contrastWrite&&!ContrastSync.Enabled(request.HttpContext))return Api.Error(503,"FEATURE_DISABLED","实词辨析暂未开放");
                var privateSnapshotEnabled=bool.TryParse(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()["Training:EnablePrivateAnswerPages"],out var privatePagesEnabled)&&privatePagesEnabled;
                if(!privateSnapshotEnabled&&items.EnumerateArray().Any(i=>Api.Text(i,"entity")=="record_item"&&
                    i.TryGetProperty("payload",out var p)&&p.ValueKind==JsonValueKind.Object&&p.TryGetProperty("privateSnapshotVersion",out _)))
                    return Api.Error(503,"FEATURE_DISABLED","私有权威题面冻结尚未启用");
                var index = 0;
                var deviceId = request.Headers["x-qbank-device"].ToString();
                foreach (var item in items.EnumerateArray())
                {
                    var result = await SyncPush.ApplyPushItemAsync(db, account, index++, item, deviceId, Api.Now(),privateSnapshotEnabled);
                    results.Add(result);
                    var auditEntity = Api.Text(item, "entity");
                    var auditGid = Api.Text(item, "gid");
                    if (StudySync.IsEntity(auditEntity.Trim().ToLowerInvariant()))
                    {
                        auditEntity = auditEntity.Trim().ToLowerInvariant();
                        auditGid = StudySessionContract.IsGid(auditGid.Trim()) ? auditGid.Trim().ToLowerInvariant() : "";
                    }
                    Audit.Write(db, account.Id, deviceId, "sync.push", auditEntity, auditGid,
                        result.Status, Api.Now());
                }
                await db.SaveChangesAsync();
                var body = JsonSerializer.Serialize(new { results, serverTime = Api.Now() }, Api.PushJson);
                if (study && key.Length > 0)
                {
                    db.StudyPushReceipts.Add(new StudyPushReceipt
                    {
                        AccountId = account.Id, Key = key, RequestHash = requestHash,
                        ResponseJson = body, CreatedAt = Api.Now(),
                    });
                    await db.SaveChangesAsync();
                }
                else if (key.Length > 0)
                {
                    db.IdempotencyKeys.Add(new IdempotencyKey
                    {
                        AccountId = account.Id,
                        Key = key,
                        ResponseJson = body,
                        CreatedAt = Api.Now(),
                    });
                    await db.SaveChangesAsync();
                }
                await tx.CommitAsync();
                return Results.Content(body, "application/json");
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
        });

        app.MapGet("/v1/sync/changes", async (HttpRequest request, QBankDbContext db, long? cursor, int? limit, bool? expand, string? scope) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!string.IsNullOrEmpty(scope) && scope != StudySessionContract.Scope)
                return Api.Error(400, "VALIDATION_FAILED", "不支持的同步范围");
            var study = scope == StudySessionContract.Scope;
            var selected = request.Query["entity"].FirstOrDefault() ?? StudySessionContract.Entity;
            if (!StudySync.IsEntity(selected) || request.Query["entity"].Count > 1 ||
                (!study && request.Query.ContainsKey("entity")))
                return Api.Error(400,"VALIDATION_FAILED","无效的学习实体");
            var from = cursor ?? 0;
            var recovery=request.Query.ContainsKey("recoveryGeneration")||request.Query.ContainsKey("recoveryHead");
            string? expectedGeneration=null;long expectedHead=0;
            if(recovery)
            {
                request.HttpContext.Response.Headers.CacheControl="private, no-store";
                if(!StudyControlledRecovery.Enabled(request.HttpContext))return StudyControlledRecovery.Disabled();
                expectedGeneration=request.Query["recoveryGeneration"].FirstOrDefault();
                if(!study||!request.Query.ContainsKey("entity")||expand!=true||from<0||
                   request.Query["recoveryGeneration"].Count!=1||!StudyControlledRecovery.IsGeneration(expectedGeneration)||
                   request.Query["recoveryHead"].Count!=1||!StudyControlledRecovery.TryCursor(request.Query["recoveryHead"].FirstOrDefault(),out expectedHead)||
                   from>expectedHead)
                    return Api.Error(400,"VALIDATION_FAILED","受控恢复分页参数无效");
            }
            await using var recoverySnapshot=recovery?await StudyControlledRecovery.Snapshot(db,request.HttpContext.RequestAborted):null;
            var explicitStudy=study && request.Query.ContainsKey("entity");
            long head=0;string? generation=null;
            if(explicitStudy)
            {
                if(recovery)
                {
                    var stamp=await StudyControlledRecovery.ReadStamp(db,account.Id,selected,request.HttpContext.RequestAborted);
                    if(StudyControlledRecovery.Changed(stamp,expectedGeneration!,expectedHead) is {} changed)return changed;
                    generation=stamp.Generation;head=stamp.Head;
                }
                else
                {
                    generation=await StudyRestoreGeneration.LoadAsync(db);
                    head=await db.Changes.Where(c=>c.AccountId==account.Id&&c.Entity==selected).MaxAsync(c=>(long?)c.Seq)??0;
                }
                if(from>head)return Results.Json(new{changes=Array.Empty<object>(),nextCursor=from.ToString(),hasMore=false,
                    headCursor=head.ToString(),cursorAhead=true,resetRequired=true,restoreGeneration=generation},Api.PushJson);
            }
            var take = Math.Clamp(limit ?? 200, 1, 500);
            var papers = db.VisiblePapers(request);
            var rows = await db.Changes.AsNoTracking()
                .Where(c => c.AccountId == account.Id && c.Seq > from && (!recovery || c.Seq <= expectedHead))
                // 原通道永不消费新增实体。独立学习游标不跳过原成绩或题库变更。
                .Where(c => study ? c.Entity == selected : !StudySync.Entities.Contains(c.Entity))
                .Where(c => c.Op == "delete" ||
                    ((c.Entity != "paper" || papers.Any(p => p.Gid == c.Gid)) &&
                     (c.Entity != "question" || db.Questions.Any(q => q.Gid == c.Gid &&
                         papers.Any(p => p.Gid == q.PaperGid)))))
                .OrderBy(c => c.Seq)
                .Take(take)
                .ToListAsync();
            // Study entities are revisioned. Read one page of exact historical payloads
            // in a single query, including tombstones; never substitute the current object.
            var studyPayloads = new Dictionary<(string Gid,int Rev), JsonElement>();
            if(study && expand == true && rows.Count>0)
            {
                var gids=rows.Select(c=>c.Gid).Distinct().ToArray();
                var versions=rows.Select(c=>c.Rev).Distinct().ToArray();
                var pageKeys=rows.Select(c=>(c.Gid,c.Rev)).ToHashSet();
                var revisions=await db.Revisions.AsNoTracking()
                    .Where(r=>r.AccountId==account.Id && r.Entity==selected &&
                        gids.Contains(r.Gid) && versions.Contains(r.Rev))
                    .OrderByDescending(r=>r.Id)
                    .Select(r=>new {r.Gid,r.Rev,r.PayloadJson}).ToListAsync();
                foreach(var revision in revisions)
                {
                    var key=(revision.Gid,revision.Rev);
                    if(pageKeys.Contains(key) && !studyPayloads.ContainsKey(key))
                        studyPayloads.Add(key,JsonSerializer.Deserialize<JsonElement>(revision.PayloadJson));
                }
            }
            if(recovery&&rows.Any(row=>!studyPayloads.ContainsKey((row.Gid,row.Rev))))
                return Results.Json(new{status="history_incomplete",restoreGeneration=generation,headCursor=head.ToString()},Api.PushJson,statusCode:409);
            var changes = new List<object>();
            foreach (var change in rows)
            {
                object? payload = expand != true ? null : study
                    ? (studyPayloads.TryGetValue((change.Gid,change.Rev),out var exact) ? exact : null)
                    : await SyncPush.LoadChangePayloadAsync(db, account.Id, change.Entity, change.Gid);
                changes.Add(new
                {
                    seq = change.Seq,
                    entity = change.Entity,
                    gid = change.Gid,
                    op = change.Op,
                    rev = change.Rev,
                    updatedAt = change.UpdatedAt,
                    payload,
                });
            }
            // 游标只推进到本页实际返回的最后一项。满页时还需再查一次，下一页可能为空。
            var next = rows.Count > 0 ? rows[^1].Seq : from;
            if(recoverySnapshot is not null)
            {
                // Exact historical payloads were read inside repeatable snapshot. Recheck against a
                // fresh snapshot before returning; callers must also compare all heads at the end.
                await recoverySnapshot.CommitAsync(request.HttpContext.RequestAborted);
                await using var check=await StudyControlledRecovery.Snapshot(db,request.HttpContext.RequestAborted);
                var final=await StudyControlledRecovery.ReadStamp(db,account.Id,selected,request.HttpContext.RequestAborted);
                await check.CommitAsync(request.HttpContext.RequestAborted);
                if(StudyControlledRecovery.Changed(final,expectedGeneration!,expectedHead) is {} changed)return changed;
            }
            if(explicitStudy)return Results.Json(new{changes,nextCursor=next.ToString(),hasMore=rows.Count==take,
                headCursor=Math.Max(head,next).ToString(),cursorAhead=false,resetRequired=false,restoreGeneration=generation},Api.PushJson);
            return Results.Json(new { changes, nextCursor = next.ToString(), hasMore = rows.Count == take }, Api.PushJson);
        });

        app.MapGet("/v1/study/days", async (HttpRequest request, QBankDbContext db, string? from, string? to) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            return await DailyPlan.Days(db, account.Id, from, to,ContrastSync.Enabled(request.HttpContext));
        });

        app.MapGet("/v1/study/contrast-sessions",async (HttpRequest request,QBankDbContext db,long? cursor,int? limit)=>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null?Api.Unauthorized():await ContrastSync.List(db,account.Id,cursor,limit);
        });
        app.MapGet("/v1/study/pace-profiles",async (HttpRequest request,QBankDbContext db)=>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null?Api.Unauthorized():await PaceSync.Profiles(db,account.Id);
        });
        app.MapGet("/v1/study/pace-results",async (HttpRequest request,QBankDbContext db,string? recordGid)=>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null?Api.Unauthorized():await PaceSync.ResultsForRecord(db,account.Id,recordGid);
        });
        app.MapGet("/v1/sync/status", async (HttpRequest request, QBankDbContext db, long? cursor) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var latest = await db.Changes.Where(c => c.AccountId == account.Id && !StudySync.Entities.Contains(c.Entity))
                .MaxAsync(c => (long?)c.Seq) ?? 0;
            var lastPush = await db.Changes.Where(c => c.AccountId == account.Id && !StudySync.Entities.Contains(c.Entity))
                .MaxAsync(c => (long?)c.UpdatedAt) ?? 0;
            var pace=PaceEnabled(request);
            var contrast=ContrastSync.Enabled(request.HttpContext);
            var exports=request.HttpContext.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("Study:EnableStudyExports");
            string[] exportTemplates=!exports?[]:contrast?["redo-paper","review-book","fold-memorization"]:["redo-paper","review-book"];
            var plan=StudyFeatureGates.Plan(request.HttpContext);var replay=StudyFeatureGates.Replay(request.HttpContext);
            var versions=new Dictionary<string,int[]> { [StudySessionContract.Entity]=[1] };
            if(plan)versions[DailyPlan.Entity]=[1];
            if(pace){versions[StudyPaceContract.ProfileEntity]=[1];versions[StudyPaceContract.ResultEntity]=[1];}
            if(contrast)versions[StudyContrastSessionContract.Entity]=[1];
            var restoreGeneration=await StudyRestoreGeneration.LoadAsync(db);
            var controlledRecovery=StudyControlledRecovery.Enabled(request.HttpContext);
            await using var statusSnapshot=controlledRecovery?await StudyControlledRecovery.Snapshot(db,request.HttpContext.RequestAborted):null;
            if(statusSnapshot is not null)restoreGeneration=await StudyRestoreGeneration.ReadAsync(db,request.HttpContext.RequestAborted)
                ??throw new InvalidDataException("Missing restore generation");
            var heads=StudySync.Entities.ToDictionary(entity=>entity,_=>"0");
            foreach(var row in await db.Changes.Where(c=>c.AccountId==account.Id&&StudySync.Entities.Contains(c.Entity))
                .GroupBy(c=>c.Entity).Select(g=>new{Entity=g.Key,Seq=g.Max(c=>c.Seq)}).ToListAsync())
                heads[row.Entity]=row.Seq.ToString();
            if(statusSnapshot is not null)await statusSnapshot.CommitAsync(request.HttpContext.RequestAborted);
            return Results.Json(new
            {
                latestSeq = latest,
                deviceCursor = cursor ?? 0,
                pendingConflicts = 0,
                lastPushAt = lastPush,
                lastPullAt = (long?)null,
                studyFeatures = new
                {
                    scope = StudySessionContract.Scope,
                    schemaVersions = new[] { StudySessionContract.SchemaVersion },
                    calcReplay = replay,
                    paceControl=pace,contrastStudy=contrast,
                    studyExports=exports,studyExportTemplates=exportTemplates,
                    studyTransfer=StudyTransfer.Enabled(request.HttpContext),controlledRecovery,restoreGeneration,entityHeads=heads,
                    entityFilter=true, entities=versions.Keys.ToArray(), entityVersions=versions,
                },
            }, Api.PushJson);
        });

        // 修订历史：用于冲突对比与回滚
        app.MapGet("/v1/revisions/{entity}/{gid}", async (HttpRequest request, QBankDbContext db,
            string entity, string gid, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            entity = entity.Trim().ToLowerInvariant();
            var papers = db.VisiblePapers(request);
            if (!await SyncPush.OwnsEntityAsync(db, account.Id, entity, gid)
                || (entity == "paper" && !await papers.AnyAsync(p => p.Gid == gid))
                || (entity == "question" && !await db.Questions.AnyAsync(q => q.Gid == gid &&
                    papers.Any(p => p.Gid == q.PaperGid))))
            {
                return Api.Error(404, "NOT_FOUND", "找不到这个对象的修订历史");
            }
            var take = Math.Clamp(limit ?? 50, 1, 200);
            var rows = await db.Revisions.AsNoTracking()
                .Where(r => r.AccountId == account.Id && r.Entity == entity && r.Gid == gid)
                .OrderByDescending(r => r.Rev)
                .Take(take)
                .ToListAsync();
            return Results.Json(new
            {
                revisions = rows.Select(r => new
                {
                    rev = r.Rev,
                    payload = Api.ParseJson(r.PayloadJson, null),
                    actorDeviceId = r.ActorDeviceId,
                    createdAt = r.CreatedAt,
                }),
            });
        });

        return app;
    }
}
