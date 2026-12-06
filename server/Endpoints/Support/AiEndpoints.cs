using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>
/// AI 初评代理（docs/21 §11，可选）。
///
/// 默认仍由端上直连用户自配端点；开启代理时服务端用配置里的密钥转发请求。
/// 密钥只从配置 / 环境变量读取，不落库、不写日志、不回传给客户端。
/// </summary>
public static class AiEndpoints
{
    private static readonly HttpClient Http = new() { Timeout = System.Threading.Timeout.InfiniteTimeSpan };

    public static IEndpointRouteBuilder MapAiEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/ai/grade", async (HttpRequest request, QBankDbContext db, IConfiguration config) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var baseUrl = (config["AI:BaseUrl"] ?? Environment.GetEnvironmentVariable("QBANK_AI_URL") ?? "").Trim();
            var apiKey = (config["AI:ApiKey"] ?? Environment.GetEnvironmentVariable("QBANK_AI_KEY") ?? "").Trim();
            var model = (config["AI:Model"] ?? Environment.GetEnvironmentVariable("QBANK_AI_MODEL") ?? "").Trim();
            if (baseUrl.Length == 0 || apiKey.Length == 0)
            {
                return Api.Error(503, "AI_NOT_CONFIGURED", "服务端未配置 AI 代理（AI:BaseUrl / AI:ApiKey）");
            }
            if (model.Length == 0) model = "gpt-4o-mini";

            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var questionGid = Api.Text(body.Value, "questionGid");
            var text = Api.Text(body.Value, "text");
            if (questionGid.Length == 0) return Api.Error(400, "BAD_REQUEST", "缺少 questionGid");
            if (string.IsNullOrWhiteSpace(text)) return Api.Error(400, "BAD_REQUEST", "缺少待评作答 text");

            var question = await ContentStore.LoadQuestionAsync(db, account.Id, questionGid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");

            var includeMaterial = !body.Value.TryGetProperty("includeMaterial", out var im) ||
                                  im.ValueKind != JsonValueKind.False;
            var timeoutSec = Math.Clamp(Api.Int(body.Value, "timeoutSec", 30), 5, 60);

            var system = "你是一名严谨的考试主观题初评助手。只输出一个 JSON 对象，不要输出 markdown 代码块。" +
                         "字段：score（数字，建议得分）、dimensions（数组，每项 {name,score,max}，可空）、" +
                         "coveredPoints（字符串数组，覆盖到的评分要点，可空）、reason（字符串，简短说明）。" +
                         "你的结果只是建议，不是最终分。";
            var user = BuildPrompt(question, text, includeMaterial);

            var upstream = BuildUpstreamUrl(baseUrl);
            var payload = new
            {
                model,
                messages = new object[]
                {
                    new { role = "system", content = system },
                    new { role = "user", content = user },
                },
                temperature = 0.2,
                max_tokens = 800,
            };

            var started = Api.Now();
            string content;
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
                using var message = new HttpRequestMessage(HttpMethod.Post, upstream)
                {
                    Content = JsonContent.Create(payload),
                };
                message.Headers.TryAddWithoutValidation("Authorization", $"Bearer {apiKey}");
                using var response = await Http.SendAsync(message, cts.Token);
                var raw = await response.Content.ReadAsStringAsync(cts.Token);
                if (!response.IsSuccessStatusCode)
                {
                    Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "ai.grade",
                        "question", questionGid, $"upstream_{(int)response.StatusCode}", started,
                        JsonSerializer.Serialize(new { model, timeoutSec }));
                    await db.SaveChangesAsync();
                    return Api.Error(502, "AI_UPSTREAM_ERROR",
                        $"AI 端点返回 {(int)response.StatusCode}", new { status = (int)response.StatusCode });
                }
                content = ExtractContent(raw);
            }
            catch (OperationCanceledException)
            {
                Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "ai.grade",
                    "question", questionGid, "timeout", started, JsonSerializer.Serialize(new { model, timeoutSec }));
                await db.SaveChangesAsync();
                return Api.Error(504, "AI_TIMEOUT", $"AI 端点 {timeoutSec} 秒内没有返回");
            }
            catch (Exception)
            {
                Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "ai.grade",
                    "question", questionGid, "error", started, JsonSerializer.Serialize(new { model }));
                await db.SaveChangesAsync();
                return Api.Error(502, "AI_UPSTREAM_ERROR", "调用 AI 端点失败，请稍后重试", new
                {
                    requestId = request.HttpContext.TraceIdentifier,
                });
            }

            var suggestion = ParseSuggestion(content);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "ai.grade",
                "question", questionGid, "applied", started,
                JsonSerializer.Serialize(new { model, scored = suggestion.Score is not null }));
            await db.SaveChangesAsync();

            return Results.Json(new
            {
                suggestion = new
                {
                    score = suggestion.Score,
                    dimensions = suggestion.Dimensions,
                    coveredPoints = suggestion.CoveredPoints,
                    reason = suggestion.Reason,
                },
                model,
                requestId = Guid.NewGuid().ToString(),
            });
        });

        return app;
    }

    private static string BuildPrompt(Question question, string text, bool includeMaterial)
    {
        var parts = new List<string>
        {
            $"[题型] {question.Type}",
            $"[题干]\n{question.Stem}",
        };
        if (includeMaterial && !string.IsNullOrWhiteSpace(question.Material))
        {
            parts.Add($"[材料]\n{question.Material}");
        }
        if (!string.IsNullOrWhiteSpace(question.Answer)) parts.Add($"[参考答案]\n{question.Answer}");
        if (!string.IsNullOrWhiteSpace(question.Analysis)) parts.Add($"[解析]\n{question.Analysis}");
        if (!string.IsNullOrWhiteSpace(question.Keywords)) parts.Add($"[评分要点]\n{question.Keywords}");
        var answer = text.Length > 20_000 ? text[..20_000] : text;
        parts.Add($"[学生作答]\n{answer}");
        return string.Join("\n\n", parts);
    }

    private static string BuildUpstreamUrl(string baseUrl)
    {
        var trimmed = baseUrl.TrimEnd('/');
        return trimmed.EndsWith("/chat/completions", StringComparison.OrdinalIgnoreCase)
            ? trimmed
            : $"{trimmed}/chat/completions";
    }

    /// <summary>兼容 OpenAI 形状：choices[0].message.content；取不到就返回空串。</summary>
    private static string ExtractContent(string raw)
    {
        try
        {
            using var document = JsonDocument.Parse(raw);
            if (document.RootElement.TryGetProperty("choices", out var choices) &&
                choices.ValueKind == JsonValueKind.Array && choices.GetArrayLength() > 0)
            {
                var first = choices[0];
                if (first.TryGetProperty("message", out var message) &&
                    message.TryGetProperty("content", out var content) &&
                    content.ValueKind == JsonValueKind.String)
                {
                    return content.GetString() ?? "";
                }
            }
        }
        catch (JsonException)
        {
            return "";
        }
        return "";
    }

    private sealed record Suggestion(
        double? Score, List<object> Dimensions, List<string> CoveredPoints, string Reason);

    private static Suggestion ParseSuggestion(string content)
    {
        var text = content.Trim();
        var start = text.IndexOf('{');
        var end = text.LastIndexOf('}');
        if (start >= 0 && end > start)
        {
            try
            {
                using var document = JsonDocument.Parse(text[start..(end + 1)]);
                var root = document.RootElement;
                double? score = root.TryGetProperty("score", out var scoreElement) &&
                                scoreElement.ValueKind == JsonValueKind.Number
                    ? scoreElement.GetDouble()
                    : null;
                var dimensions = new List<object>();
                if (root.TryGetProperty("dimensions", out var dims) && dims.ValueKind == JsonValueKind.Array)
                {
                    foreach (var dim in dims.EnumerateArray())
                    {
                        dimensions.Add(dim.ValueKind == JsonValueKind.Object
                            ? JsonSerializer.Deserialize<object>(dim.GetRawText()) ?? new { }
                            : dim.GetRawText());
                    }
                }
                var points = new List<string>();
                if (root.TryGetProperty("coveredPoints", out var covered) &&
                    covered.ValueKind == JsonValueKind.Array)
                {
                    points.AddRange(covered.EnumerateArray()
                        .Where(v => v.ValueKind == JsonValueKind.String)
                        .Select(v => v.GetString() ?? ""));
                }
                var reason = root.TryGetProperty("reason", out var reasonElement) &&
                             reasonElement.ValueKind == JsonValueKind.String
                    ? reasonElement.GetString() ?? ""
                    : "";
                return new Suggestion(score, dimensions, points, reason);
            }
            catch (JsonException)
            {
                // 落到下面按纯文本处理
            }
        }
        return new Suggestion(null, [], [], text);
    }
}
