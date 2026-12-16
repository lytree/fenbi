using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Web;

/// <summary>
/// 本机题库上传到中心服务端（可选能力）。
///
/// 本机仍是数据真源：这里只做一次显式「快照上传 + 恢复」，
/// 不参与后续双向同步，也不覆盖本机数据。目标服务端必须支持 /v1/backups。
/// </summary>
public static class RemoteSyncEndpoints
{
    public static IEndpointRouteBuilder MapRemoteSyncEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/client/remote/upload", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");

            var baseUrl = Api.Text(root.Value, "baseUrl").Trim().TrimEnd('/');
            var identifier = Api.Text(root.Value, "identifier").Trim();
            var password = Api.Text(root.Value, "password");
            if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var remote)
                || (remote.Scheme != "http" && remote.Scheme != "https"))
            {
                return Api.Error(400, "INVALID_BASE_URL", "目标服务地址需要以 http:// 或 https:// 开头");
            }
            if (identifier.Length == 0 || password.Length == 0)
            {
                return Api.Error(400, "MISSING_CREDENTIALS", "请填写目标服务端的账号与密码");
            }

            var payload = await BuildBackupAsync(db, account.Id);
            if (payload is null) return Api.Error(404, "NOT_FOUND", "本机还没有题库可上传");

            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };

            HttpResponseMessage login;
            try
            {
                login = await http.PostAsJsonAsync($"{baseUrl}/v1/auth/login", new { identifier, password });
            }
            catch
            {
                return Api.Error(502, "UPSTREAM_UNREACHABLE", "连不上目标服务端，请检查地址与网络");
            }
            if (!login.IsSuccessStatusCode)
            {
                return Api.Error(401, "REMOTE_LOGIN_FAILED", "目标服务端登录失败，请检查账号与密码");
            }

            var loginBody = await ReadJsonAsync(login);
            var token = loginBody is { } lb && lb.TryGetProperty("accessToken", out var t)
                ? t.GetString()
                : null;
            if (string.IsNullOrWhiteSpace(token))
            {
                return Api.Error(502, "REMOTE_BAD_RESPONSE", "目标服务端没有返回登录令牌");
            }
            http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

            // 服务端 /v1/backups 接受 { manifest, payload:{library}}，恢复动作由显式 restore 触发。
            var snapshot = new
            {
                manifest = new
                {
                    source = "qbank-web",
                    device = "web-local",
                    createdAt = Api.Now(),
                },
                payload,
            };
            HttpResponseMessage created;
            try
            {
                created = await http.PostAsJsonAsync($"{baseUrl}/v1/backups", snapshot);
            }
            catch
            {
                return Api.Error(502, "UPSTREAM_UNREACHABLE", "上传快照时连接中断");
            }
            if (!created.IsSuccessStatusCode)
            {
                var text = await created.Content.ReadAsStringAsync();
                return Api.Error(502, "REMOTE_UPLOAD_FAILED", "目标服务端拒绝了这次上传", new
                {
                    status = (int)created.StatusCode,
                    body = Api.ParseJson(text, text),
                });
            }

            var createdBody = await ReadJsonAsync(created);
            var snapshotId = createdBody is { } cb && cb.TryGetProperty("id", out var idNode)
                ? idNode.GetString()
                : null;
            if (string.IsNullOrWhiteSpace(snapshotId))
            {
                return Api.Error(502, "REMOTE_BAD_RESPONSE", "目标服务端没有返回快照 id");
            }

            HttpResponseMessage restored;
            try
            {
                restored = await http.PostAsync($"{baseUrl}/v1/backups/{snapshotId}/restore", null);
            }
            catch
            {
                return Api.Error(502, "UPSTREAM_UNREACHABLE", "恢复快照时连接中断");
            }
            if (!restored.IsSuccessStatusCode)
            {
                var text = await restored.Content.ReadAsStringAsync();
                return Api.Error(502, "REMOTE_RESTORE_FAILED", "目标服务端恢复快照失败", new
                {
                    status = (int)restored.StatusCode,
                    body = Api.ParseJson(text, text),
                });
            }

            var restoredBody = await ReadJsonAsync(restored);
            return Results.Json(new
            {
                ok = true,
                baseUrl,
                snapshotId,
                restored = restoredBody,
            });
        });

        return app;
    }

    private static async Task<JsonElement?> ReadJsonAsync(HttpResponseMessage response)
    {
        try
        {
            var text = await response.Content.ReadAsStringAsync();
            if (string.IsNullOrWhiteSpace(text)) return null;
            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.Clone();
        }
        catch
        {
            return null;
        }
    }

    /// <summary>把本机题库导出成服务端备份包可识别的 { library: { sets: [...] } } 结构。</summary>
    private static async Task<object?> BuildBackupAsync(QBankDbContext db, string accountId)
    {
        var library = await db.Libraries.AsNoTracking()
            .Where(l => l.AccountId == accountId)
            .OrderByDescending(l => l.UpdatedAt)
            .FirstOrDefaultAsync();
        if (library is null) return null;

        var sets = await db.PaperSets.AsNoTracking()
            .Where(s => s.LibraryGid == library.Gid)
            .OrderBy(s => s.Title)
            .ToListAsync();
        var setGids = sets.Select(s => s.Gid).ToList();
        var papers = await db.Papers.AsNoTracking()
            .Where(p => setGids.Contains(p.SetGid))
            .ToListAsync();
        var paperGids = papers.Select(p => p.Gid).ToList();
        var questions = await db.Questions.AsNoTracking()
            .Where(q => paperGids.Contains(q.PaperGid))
            .OrderBy(q => q.Position)
            .ToListAsync();

        object QuestionDto(Question q) => new
        {
            type = q.Type,
            stem = q.Stem,
            material = q.Material,
            optionsJson = q.OptionsJson,
            answer = q.Answer,
            analysis = q.Analysis,
            knowledge = q.Knowledge,
            difficulty = q.Difficulty,
            region = q.Region,
            subject = q.Subject,
            source = q.Source,
            year = q.Year,
            score = q.Score,
            keywords = q.Keywords,
            optionLayout = q.OptionLayout,
            responseJson = q.ResponseJson,
            gradingJson = q.GradingJson,
            disabled = q.Disabled != 0,
        };

        object PaperDto(Paper p) => new
        {
            name = p.Name,
            description = p.Description,
            mode = p.Mode,
            durationMin = p.DurationMin,
            totalScore = p.TotalScore,
            profile = p.Profile,
            configJson = p.ConfigJson,
            sourceKind = p.SourceKind,
            examYear = p.ExamYear,
            examRegion = p.ExamRegion,
            contentRev = p.ContentRev,
            disabled = p.Disabled != 0,
            questions = questions.Where(q => q.PaperGid == p.Gid).Select(QuestionDto).ToList(),
        };

        return new
        {
            library = new
            {
                name = library.Name,
                sets = sets.Select(s => new
                {
                    title = s.Title,
                    // 备份包按标题保层级：恢复时先建组、再按 parentTitle 认父
                    parentTitle = s.ParentGid.Length == 0
                        ? ""
                        : sets.FirstOrDefault(p => p.Gid == s.ParentGid)?.Title ?? "",
                    source = s.Source,
                    archived = s.Archived != 0,
                    papers = papers.Where(p => p.SetGid == s.Gid).Select(PaperDto).ToList(),
                }).ToList(),
            },
        };
    }
}
