using Microsoft.EntityFrameworkCore;
namespace QBank.Server.Endpoints.Content;

/// <summary>题库写操作；题库 / 组 / 卷 GET 由 QBank.Client 映射。</summary>
public static class LibraryEndpoints
{
    public static IEndpointRouteBuilder MapLibraryEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/libraries", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "仅教师或管理员可创建题库");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var name = Api.Text(body.Value, "name").Trim();
            if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "题库名称不能为空");
            var visibility = Api.Text(body.Value, "visibility") == "teaching" ? "teaching" : "private";
            var gid = Guid.NewGuid().ToString();
            var now = Api.Now();
            db.Libraries.Add(new Library
            {
                Gid = gid,
                AccountId = account.Id,
                Name = name,
                Visibility = visibility,
                Rev = 1,
                UpdatedAt = now,
            });
            Accounts.RecordChange(db, account.Id, "library", gid, "upsert", 1, now);
            SyncPush.RecordRevision(db, account.Id, "library", gid, 1,
                new { gid, name, visibility, rev = 1, updatedAt = now },
                request.Headers["x-qbank-device"].ToString(), now);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "library.create",
                "library", gid, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, name, rev = 1, updatedAt = now }, statusCode: 201);
        });

        // Explicit owner choice; never promotes legacy private libraries automatically.
        app.MapPut("/v1/libraries/{gid}/teaching-visibility", async (HttpRequest request,QBankDbContext db,string gid) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null) return Api.Unauthorized();
            if(!account.CanTeach()) return Api.Error(403,"FORBIDDEN","仅教师或管理员可管理教学题库");
            var library=await db.Libraries.FirstOrDefaultAsync(l=>l.Gid==gid && l.AccountId==account.Id);
            if(library is null) return Api.Error(404,"NOT_FOUND","题库不存在或不是您创建的题库");
            var body=await Api.ReadJson(request,Api.MaxJsonBytes);
            if(body is null) return Api.Error(400,"BAD_JSON","请求不合法");
            var visibility=Api.Text(body.Value,"visibility");
            if(visibility is not ("private" or "teaching")) return Api.Error(400,"VALIDATION_FAILED","请选择私有或教学共享");
            if(library.Visibility==visibility) return Results.Json(new {library.Gid,library.Visibility,library.Rev});
            library.Visibility=visibility; library.Rev++; library.UpdatedAt=Api.Now();
            Accounts.RecordChange(db,account.Id,"library",gid,"upsert",library.Rev,library.UpdatedAt);
            Audit.Write(db,account.Id,request.Headers["x-qbank-device"].ToString(),"library.visibility","library",gid,"applied",library.UpdatedAt);
            await db.SaveChangesAsync();
            return Results.Json(new {library.Gid,library.Visibility,library.Rev});
        });
        return app;
    }
}
