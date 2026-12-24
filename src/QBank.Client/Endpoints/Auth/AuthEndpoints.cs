using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Auth;

public static class AuthEndpoints
{
    public static IEndpointRouteBuilder MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/auth/login", async (HttpRequest request, QBankDbContext db) =>
        {
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var identifier = Api.Text(body.Value, "identifier").Trim();
            var password = Api.Text(body.Value, "password");
            var account = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Identifier == identifier);
            if (account is null || !Accounts.VerifyPassword(account.PasswordHash, password))
            {
                return Api.Error(401, "INVALID_CREDENTIALS", "账号或密码不正确");
            }
            if (account.Status != "active")
            {
                return Api.Error(403, "ACCOUNT_DISABLED", "账号已停用，请联系教师或管理员");
            }
            var token = await Accounts.IssueTokenAsync(db, account.Id, Api.Now());
            var classroom = account.ClassId is null ? null : await db.Classes.AsNoTracking()
                .FirstOrDefaultAsync(c => c.Id == account.ClassId);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(),
                "auth.login", "account", account.Id, "success", Api.Now());
            await db.SaveChangesAsync();
            var profile = Access.Profile(account, classroom);
            return Results.Json(new Dictionary<string, object?>
            {
                ["accountId"] = account.Id,
                ["identifier"] = account.Identifier,
                ["role"] = account.Role,
                ["displayName"] = account.DisplayName,
                ["classId"] = account.ClassId,
                ["className"] = classroom?.Name ?? "",
                ["status"] = account.Status,
                ["accessToken"] = token.AccessToken,
                ["expiresAt"] = token.ExpiresAt,
            });
        });

        app.MapGet("/v1/me", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var classroom = account.ClassId is null ? null : await db.Classes.AsNoTracking()
                .FirstOrDefaultAsync(c => c.Id == account.ClassId);
            return Results.Json(Access.Profile(account, classroom));
        });

        app.MapPost("/v1/auth/password", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var oldPassword = Api.Text(body.Value, "oldPassword");
            var newPassword = Api.Text(body.Value, "newPassword");
            var tracked = await db.Accounts.FirstAsync(a => a.Id == account.Id);
            if (!Accounts.VerifyPassword(tracked.PasswordHash, oldPassword))
            {
                return Api.Error(400, "INVALID_PASSWORD", "原密码不正确");
            }
            if (newPassword.Length < 8)
            {
                return Api.Error(400, "WEAK_PASSWORD", "新密码至少需要 8 位");
            }
            var now = Api.Now();
            tracked.PasswordHash = Accounts.HashPassword(newPassword);
            tracked.PasswordChangedAt = now;
            tracked.UpdatedAt = now;
            await db.Tokens.Where(t => t.AccountId == tracked.Id).ExecuteDeleteAsync();
            Audit.Write(db, tracked.Id, request.Headers["x-qbank-device"].ToString(),
                "auth.password.change", "account", tracked.Id, "success", now);
            await db.SaveChangesAsync();
            return Results.Json(new { ok = true });
        });

        return app;
    }
}
