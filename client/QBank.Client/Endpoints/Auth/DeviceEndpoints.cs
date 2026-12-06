using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Auth;

/// <summary>
/// 设备登记与吊销（docs/21 §3）：一台设备一个长期令牌，吊销后该令牌立即失效。
/// 登录令牌仍可用于调用；设备令牌与登录令牌共用 tokens 表鉴权。
/// </summary>
public static class DeviceEndpoints
{
    private const long DeviceTokenTtlMs = 30L * 24 * 60 * 60 * 1000;

    public static IEndpointRouteBuilder MapDeviceEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/devices", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");

            var now = Api.Now();
            var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            var device = new DeviceRow
            {
                DeviceId = Guid.NewGuid().ToString(),
                AccountId = account.Id,
                DeviceName = Api.Text(body.Value, "deviceName", "未命名设备").Trim(),
                Platform = Api.Text(body.Value, "platform").Trim(),
                AppVersion = Api.Text(body.Value, "appVersion").Trim(),
                Token = token,
                CreatedAt = now,
                LastSeenAt = now,
            };
            var expiresAt = now + DeviceTokenTtlMs;
            db.Devices.Add(device);
            db.Tokens.Add(new Token
            {
                Value = token,
                AccountId = account.Id,
                CreatedAt = now,
                ExpiresAt = expiresAt,
            });
            Audit.Write(db, account.Id, device.DeviceId, "device.create", "device", device.DeviceId,
                "applied", now);
            await db.SaveChangesAsync();

            return Results.Json(new
            {
                deviceId = device.DeviceId,
                deviceToken = token,
                expiresAt,
                deviceName = device.DeviceName,
                platform = device.Platform,
                appVersion = device.AppVersion,
            }, statusCode: 201);
        });

        app.MapGet("/v1/devices", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var devices = await db.Devices.AsNoTracking()
                .Where(d => d.AccountId == account.Id)
                .OrderByDescending(d => d.CreatedAt)
                .Select(d => new
                {
                    deviceId = d.DeviceId,
                    deviceName = d.DeviceName,
                    platform = d.Platform,
                    appVersion = d.AppVersion,
                    createdAt = d.CreatedAt,
                    lastSeenAt = d.LastSeenAt,
                    revokedAt = d.RevokedAt == 0 ? (long?)null : d.RevokedAt,
                })
                .ToListAsync();
            return Results.Json(new { devices });
        });

        app.MapDelete("/v1/devices/{deviceId}", async (HttpRequest request, QBankDbContext db, string deviceId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var device = await db.Devices.FirstOrDefaultAsync(d => d.DeviceId == deviceId && d.AccountId == account.Id);
            if (device is null) return Api.Error(404, "NOT_FOUND", "找不到这台设备");

            var now = Api.Now();
            device.RevokedAt = now;
            if (device.Token.Length > 0)
            {
                await db.Tokens.Where(t => t.Value == device.Token).ExecuteDeleteAsync();
            }
            Audit.Write(db, account.Id, deviceId, "device.revoke", "device", deviceId, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { ok = true, deviceId, revokedAt = now });
        });

        return app;
    }
}
