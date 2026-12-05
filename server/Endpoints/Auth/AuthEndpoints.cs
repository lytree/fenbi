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
            var token = await Accounts.IssueTokenAsync(db, account.Id, Api.Now());
            return Results.Json(new
            {
                accountId = account.Id,
                identifier = account.Identifier,
                accessToken = token.AccessToken,
                expiresAt = token.ExpiresAt,
            });
        });

        app.MapGet("/v1/me", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            return account is null
                ? Api.Unauthorized()
                : Results.Json(new { accountId = account.Id, identifier = account.Identifier });
        });

        return app;
    }
}
