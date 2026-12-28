using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Support;

/// <summary>
/// 管理员统一配置的 OpenAI 兼容 JSON 建议器。只保存建议，绝不写最终成绩。
/// 环境变量：QBANK_AI_BASE_URL / QBANK_AI_MODEL / QBANK_AI_API_KEY / QBANK_AI_TIMEOUT_SECONDS。
/// </summary>
public sealed class OpenAiCompatibleGrader : IAiGrader
{
    public const string PromptVersion = AiHolisticReport.Version;
    private readonly HttpClient _http;
    private readonly string _baseUrl;
    private readonly string _model;
    private readonly string _apiKey;

    public OpenAiCompatibleGrader(HttpClient http, string? baseUrl = null, string? model = null, string? apiKey = null, bool supportsImages = false)
    {
        _http = http; SupportsImages=supportsImages;
        _baseUrl = (baseUrl ?? Environment.GetEnvironmentVariable("QBANK_AI_BASE_URL") ?? "").Trim();
        _model = (model ?? Environment.GetEnvironmentVariable("QBANK_AI_MODEL") ?? "").Trim();
        _apiKey = apiKey ?? Environment.GetEnvironmentVariable("QBANK_AI_API_KEY") ?? "";
        IsConfigured = Uri.TryCreate(_baseUrl, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
            && _model.Length > 0 && _apiKey.Length > 0;
        if (IsConfigured && int.TryParse(Environment.GetEnvironmentVariable("QBANK_AI_TIMEOUT_SECONDS"), out var seconds))
            _http.Timeout = TimeSpan.FromSeconds(Math.Clamp(seconds, 2, 120));
    }

    public bool IsConfigured { get; }
    public bool SupportsImages { get; }
    public string? FailureCode { get; private set; }
    private AiGradingSuggestion? Fail(string code){FailureCode=code;return null;}

    public async Task<AiGradingSuggestion?> SuggestAsync(AiGradingRequest request, CancellationToken ct)
    {
        FailureCode=null;
        if(!IsConfigured || (string.IsNullOrWhiteSpace(request.UserAnswer)&&request.ImageManifest is null)) return Fail("AI_INVALID_REQUEST");
        if(request.ImageContent is {Count:>0}&&request.ImageManifest is null)return Fail("AI_IMAGES_INCOMPLETE");
        if(request.ImageManifest is { } manifest &&
            (!SupportsImages || manifest.Pages.Count==0 || request.ImageContent is null || request.ImageContent.Count!=manifest.Pages.Count ||
             !request.ImageContent.Select(p=>p.Metadata).SequenceEqual(manifest.Pages) ||
             request.ImageContent.Any(p=>p.Bytes.LongLength!=p.Metadata.ByteLength ||
                 QBank.Server.Domain.PrivateAnswerPages.Fingerprint(p.Bytes)!=p.Metadata.Sha256))) return Fail(!SupportsImages?"AI_IMAGES_UNSUPPORTED":"AI_IMAGES_INCOMPLETE");
        if (!AiHolisticReport.IsMode(request.ReportMode) || !double.IsFinite(request.FullScore) || request.FullScore <= 0) return Fail("AI_INVALID_REQUEST");
        // 不静默截断证据原文，否则定位和评分依据会失真。
        if (request.UserAnswer.Length > 30000 || request.Stem.Length > 30000
            || (request.Material?.Length ?? 0) > 50000 || request.ReferenceAnswer.Length > 30000 || request.Analysis.Length > 30000 || request.Rubric.Length > 30000 || request.GradingJson.Length > 50000) return Fail("AI_INPUT_TOO_LARGE");
        // V3 允许缺少参考资料，不静默截断原文。
        try
        {
            var endpoint = _baseUrl.TrimEnd('/');
            if (!endpoint.EndsWith("/chat/completions", StringComparison.OrdinalIgnoreCase)) endpoint += "/chat/completions";
            var system = AiHolisticReport.SystemPrompt(request.ReportMode);
            var user = JsonSerializer.Serialize(new
            {
                fullScore = request.FullScore,
                questionType = request.QuestionType,
                stem = request.Stem,
                referenceAnswer = request.ReferenceAnswer,
                analysis = request.Analysis,
                rubric = request.Rubric,
                studentAnswer = request.UserAnswer,
                optionalGradingSpecification = request.GradingJson,
                answerRules = request.ResponseJson,
                sharedMaterial = request.Material,
            }, JsonSerializerOptions.Web);
            object contentMessage=user;
            if(request.ImageContent is {Count:>0} images)
            {
                var parts=new List<object>{new{type="text",text=user}};
                foreach(var image in images)
                {
                    parts.Add(new{type="text",text=$"答卷原稿第 {image.Metadata.Order} 页，证据可引用 page:{image.Metadata.Order}。"});
                    parts.Add(new{type="image_url",image_url=new{url=$"data:{image.Metadata.ContentType};base64,{Convert.ToBase64String(image.Bytes)}"}});
                }
                contentMessage=parts;
                system+=" 原稿图片为作答内容；图文混合一起判卷，不得忽略任意页。无法辨认完整原稿时返回 { \"unreadable\": true }。深度报告证据允许使用 page:N 引用真实页码。";
            }
            var payload = JsonSerializer.Serialize(new
            {
                model = _model,
                temperature = 0,
                response_format = new { type = "json_object" },
                messages = new object[]
                {
                    new { role = "system", content = system },
                    new { role = "user", content = contentMessage },
                },
                max_tokens = 6000,
            }, JsonSerializerOptions.Web);
            using var message = new HttpRequestMessage(HttpMethod.Post, endpoint)
            {
                Content = new StringContent(payload, Encoding.UTF8, new MediaTypeHeaderValue("application/json")),
            };
            message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
            using var deadline=CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(_http.Timeout==Timeout.InfiniteTimeSpan?TimeSpan.FromSeconds(120):_http.Timeout);
            using var response = await _http.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (!response.IsSuccessStatusCode) return Fail(response.StatusCode==System.Net.HttpStatusCode.TooManyRequests?"AI_RATE_LIMITED":request.ImageManifest is not null&&response.StatusCode==System.Net.HttpStatusCode.BadRequest?"AI_IMAGE_REQUEST_REJECTED":"AI_UPSTREAM_ERROR");
            var envelope=await AiHolisticReport.ReadEnvelopeAsync(response.Content,deadline.Token);
            if(envelope is null)return Fail("AI_RESPONSE_INVALID");
            using var doc = JsonDocument.Parse(envelope,
                new JsonDocumentOptions { MaxDepth = 32 });
            var content = doc.RootElement.GetProperty("choices")[0]
                .GetProperty("message").GetProperty("content").GetString();
            if (string.IsNullOrWhiteSpace(content) || content.Length > 100000) return Fail("AI_RESPONSE_INVALID");
            using(var modelDoc=JsonDocument.Parse(content))
                if(modelDoc.RootElement.ValueKind==JsonValueKind.Object&&modelDoc.RootElement.TryGetProperty("unreadable",out var problem)&&problem.ValueKind==JsonValueKind.True)
                    return Fail("AI_IMAGE_UNREADABLE");
            return AiHolisticReport.Parse(content, request, _model)??Fail("AI_RESPONSE_INVALID");
        }
        catch (OperationCanceledException) {return Fail("AI_TIMEOUT");}
        catch (Exception ex) when (ex is HttpRequestException or JsonException
            or InvalidOperationException or KeyNotFoundException or IndexOutOfRangeException or UriFormatException
            or NotSupportedException or ObjectDisposedException)
        {
            // 不记录上游 body、URL、Authorization 或堆栈到业务错误响应；由宿主日志按需记录固定错误类别。
            return Fail(ex is HttpRequestException?"AI_UPSTREAM_ERROR":"AI_RESPONSE_INVALID");
        }
    }
}
