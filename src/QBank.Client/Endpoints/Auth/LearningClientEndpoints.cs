using System.Text;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data.Entities;

namespace QBank.Server.Endpoints.Auth;

public static class LearningClientEndpoints
{
    public static IEndpointRouteBuilder MapLearningClientEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/learning-clients", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var clients = await db.LearningClients.AsNoTracking().Where(c => c.AccountId == account.Id)
                .OrderBy(c => c.Name).ToListAsync();
            return Results.Json(new { clients = clients.Select(c => new {
                id = c.ClientId, c.Name, c.Platform, c.CreatedAt, c.LastSeenAt }) });
        });
        app.MapPut("/v1/learning-clients/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!Guid.TryParse(id, out var parsed) || id != parsed.ToString())
                return Api.Error(400, "BAD_CLIENT_ID", "Invalid learning client ID");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "Invalid JSON");
            var name = Api.Text(body.Value, "name").Trim().Normalize(NormalizationForm.FormKC);
            var platform = Api.Text(body.Value, "platform");
            if (name.Length is < 1 or > 64 || name.Any(char.IsControl) || platform is not ("android" or "web"))
                return Api.Error(400, "BAD_CLIENT_NAME", "Name must be 1-64 characters; platform must be android or web");
            var key = name.ToUpperInvariant();
            if (await db.LearningClients.AnyAsync(c => c.AccountId == account.Id && c.NameKey == key && c.ClientId != id))
                return Api.Error(409, "CLIENT_NAME_TAKEN", "Learning client name is already in use");
            var now = Api.Now();
            var row = await db.LearningClients.SingleOrDefaultAsync(c => c.AccountId == account.Id && c.ClientId == id);
            if (row is null) {
                row = new LearningClientRow { AccountId = account.Id, ClientId = id, CreatedAt = now };
                db.LearningClients.Add(row);
            } else if (row.Platform != platform) {
                return Api.Error(409, "CLIENT_PLATFORM_MISMATCH", "Client platform cannot be changed");
            }
            row.Name = name; row.NameKey = key; row.Platform = platform; row.LastSeenAt = now;
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateException) {
                return Api.Error(409, "CLIENT_NAME_TAKEN", "Learning client name is already in use");
            }
            return Results.Json(new { id = row.ClientId, row.Name, row.Platform, row.CreatedAt, row.LastSeenAt });
        });
        return app;
    }
}