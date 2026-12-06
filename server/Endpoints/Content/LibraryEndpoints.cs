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
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var name = Api.Text(body.Value, "name").Trim();
            if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "题库名称不能为空");
            var gid = Guid.NewGuid().ToString();
            var now = Api.Now();
            db.Libraries.Add(new Library
            {
                Gid = gid,
                AccountId = account.Id,
                Name = name,
                Visibility = "private",
                Rev = 1,
                UpdatedAt = now,
            });
            Accounts.RecordChange(db, account.Id, "library", gid, "upsert", 1, now);
            SyncPush.RecordRevision(db, account.Id, "library", gid, 1,
                new { gid, name, visibility = "private", rev = 1, updatedAt = now },
                request.Headers["x-qbank-device"].ToString(), now);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "library.create",
                "library", gid, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, name, rev = 1, updatedAt = now }, statusCode: 201);
        });

        return app;
    }
}
