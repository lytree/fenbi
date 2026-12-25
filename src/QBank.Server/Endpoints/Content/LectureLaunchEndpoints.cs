using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace QBank.Server.Endpoints.Content;

/// <summary>Optional desktop activation. A ticket only locates an authorized paper; it is never an authentication token.</summary>
public static class LectureLaunchEndpoints
{
    private const int MaxBodyBytes = 4096;
    private const long LifetimeMs = 90_000;
    private const int DeckMax = 24 * 1024 * 1024;
    private static readonly SemaphoreSlim DeckReaders = new(4,4);
    private const string DeckMime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

    public static IEndpointRouteBuilder MapLectureLaunchEndpoints(this IEndpointRouteBuilder app)
    {
        // Scope to this server instance. Restart invalidates short-lived tickets; no database/schema migration.
        var store = new TicketStore();
        var path = RouteRoles.EditorPrefix + "/lecture-launches";
        app.MapPost(path, (HttpRequest req, QBankDbContext db) => CreateAsync(req, db, store));
        app.MapPost(path + "/redeem", (HttpRequest req, QBankDbContext db) => RedeemAsync(req, db, store));
        app.MapPost(path + "/pptx", (HttpRequest req, QBankDbContext db) => CreateDeckAsync(req, db, store));
        app.MapPost(path + "/redeem-pptx", (HttpRequest req, QBankDbContext db) => RedeemDeckAsync(req, db, store));
        return app;
    }

    private sealed record CreateBody(string? PaperGid, string? QuestionGid, int? LessonStep);
    private sealed record RedeemBody(string? Ticket);
    private sealed record Target(string PaperGid, string QuestionGid, int LessonStep);
    private sealed record Entry(string AccountId, Target Target, long ExpiresAt, byte[]? Deck = null);

    private static async Task<IResult> CreateAsync(HttpRequest req, QBankDbContext db, TicketStore store)
    {
        var account = await Api.Auth(req, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        var body = await ReadBodyAsync<CreateBody>(req);
        if (body is null || !ValidId(body.PaperGid, true) || !ValidId(body.QuestionGid, false) ||
            (body.LessonStep ?? -1) is < -1 or > 1000)
            return Api.Error(400, "VALIDATION_FAILED", "讲题定位参数不合法");

        var target = new Target(body.PaperGid!, body.QuestionGid ?? "", body.LessonStep ?? -1);
        var failure = await ValidateAsync(db, account.Id, target);
        if (failure is not null) return failure;
        var issued = store.Issue(account.Id, target, Api.Now());
        if (issued is null) return Api.Error(429, "TOO_MANY_LAUNCHES", "启动请求过多，请稍后重试");
        req.HttpContext.Response.Headers.CacheControl = "no-store";
        return Results.Json(new { ticket = issued.Value.Ticket, expiresAt = issued.Value.ExpiresAt });
    }

    private static async Task<IResult> RedeemAsync(HttpRequest req, QBankDbContext db, TicketStore store)
    {
        var account = await Api.Auth(req, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        var body = await ReadBodyAsync<RedeemBody>(req);
        if (body?.Ticket is not { Length: 43 } ticket || !ticket.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            return Api.Error(400, "INVALID_TICKET", "讲题启动票据不合法");

        // A foreign account cannot inspect or consume a known ticket. Recheck access before claiming atomically.
        var entry = store.Peek(account.Id, ticket, Api.Now());
        if (entry is null || entry.Deck is not null) return Missing();
        var failure = await ValidateAsync(db, account.Id, entry.Target);
        if (failure is not null)
        {
            store.Consume(account.Id, ticket, Api.Now());
            return failure;
        }
        if (!store.Consume(account.Id, ticket, Api.Now())) return Missing();
        req.HttpContext.Response.Headers.CacheControl = "no-store";
        return Results.Json(new { paperGid = entry.Target.PaperGid, questionGid = entry.Target.QuestionGid, lessonStep = entry.Target.LessonStep });
    }

    private static async Task<IResult> CreateDeckAsync(HttpRequest req, QBankDbContext db, TicketStore store)
    {
        var account = await Api.Auth(req, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        var paper = req.Query["paperGid"].ToString(); var question = req.Query["questionGid"].ToString();
        if (!ValidId(paper, true) || !ValidId(question, false) ||
            !int.TryParse(req.Query["lessonStep"].ToString(), out var step) || step is < -1 or > 1000)
            return Api.Error(400, "VALIDATION_FAILED", "讲题定位参数不合法");
        var target = new Target(paper, question, step);
        var failure = await ValidateAsync(db, account.Id, target);
        if (failure is not null) return failure;
        if (req.ContentType != DeckMime || req.ContentLength is <= 0 or > DeckMax)
            return Api.Error(413, "DECK_TOO_LARGE", "课件格式不符或超过 24 MiB，请从网页直接下载");
        if (!await DeckReaders.WaitAsync(0, req.HttpContext.RequestAborted)) return Api.Error(429, "TOO_MANY_LAUNCHES", "课件传输繁忙，请稍后重试");
        try
        {
        using var memory = new MemoryStream();
        var buffer = new byte[65536];
        int count;
        while ((count = await req.Body.ReadAsync(buffer.AsMemory(), req.HttpContext.RequestAborted)) > 0)
        {
            if (memory.Length + count > DeckMax) return Api.Error(413, "DECK_TOO_LARGE", "课件超过 24 MiB，请从网页直接下载");
            memory.Write(buffer, 0, count);
        }
        var deck = memory.ToArray();
        if (!ValidDeck(deck)) return Api.Error(400, "INVALID_DECK", "无效的 PPTX 课件");
        var issued = store.Issue(account.Id, target, Api.Now(), deck);
        if (issued is null) return Api.Error(429, "TOO_MANY_LAUNCHES", "课件传输繁忙，请稍后重试或直接下载");
        req.HttpContext.Response.Headers.CacheControl = "no-store";
        return Results.Json(new { ticket = issued.Value.Ticket, expiresAt = issued.Value.ExpiresAt });
        }
        finally { DeckReaders.Release(); }
    }

    private static bool ValidDeck(byte[] bytes)
    {
        try
        {
            using var archive = new System.IO.Compression.ZipArchive(new MemoryStream(bytes), System.IO.Compression.ZipArchiveMode.Read);
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            foreach (var file in archive.Entries)
            {
                if (!names.Add(file.FullName) || file.FullName.Contains('\\') || file.FullName.StartsWith('/') ||
                    file.FullName.Split('/').Any(p => p is ".." or ".") ||
                    file.FullName.Contains("vbaProject", StringComparison.OrdinalIgnoreCase) ||
                    (file.FullName.StartsWith("ppt/embeddings/", StringComparison.OrdinalIgnoreCase) && !(file.FullName.Equals("ppt/embeddings/", StringComparison.OrdinalIgnoreCase) && file.Length == 0))) return false;
                if (file.Length > 200_000_000 - total) return false;
                total += file.Length;
                if (names.Count > 10000) return false;
                if (file.FullName.EndsWith(".rels", StringComparison.OrdinalIgnoreCase))
                {
                    if (file.Length > 1_000_000) return false;
                    using var stream = file.Open();
                    using var xml = System.Xml.XmlReader.Create(stream, new System.Xml.XmlReaderSettings { DtdProcessing = System.Xml.DtdProcessing.Prohibit, MaxCharactersInDocument = 1_000_000, XmlResolver = null });
                    while (xml.Read())
                        if (xml.NodeType == System.Xml.XmlNodeType.Element && string.Equals(xml.GetAttribute("TargetMode"), "External", StringComparison.OrdinalIgnoreCase)) return false;
                }
            }
            return names.Contains("[Content_Types].xml") && names.Contains("ppt/presentation.xml") &&
                names.Contains("ppt/slides/slide1.xml");
        }
        catch (Exception ex) when (ex is InvalidDataException or System.Xml.XmlException) { return false; }
    }

    private static async Task<IResult> RedeemDeckAsync(HttpRequest req, QBankDbContext db, TicketStore store)
    {
        var account = await Api.Auth(req, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        var body = await ReadBodyAsync<RedeemBody>(req);
        if (body?.Ticket is not { Length: 43 } ticket || !ticket.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            return Api.Error(400, "INVALID_TICKET", "讲题启动票据不合法");
        var entry = store.Peek(account.Id, ticket, Api.Now());
        if (entry?.Deck is not { } deck) return Missing();
        var failure = await ValidateAsync(db, account.Id, entry.Target);
        if (failure is not null)
        {
            store.Consume(account.Id, ticket, Api.Now());
            return failure;
        }
        if (!store.Consume(account.Id, ticket, Api.Now())) return Missing();
        req.HttpContext.Response.Headers.CacheControl = "no-store";
        return Results.File(deck, DeckMime);
    }

    private static IResult Missing() => Api.Error(404, "TICKET_UNAVAILABLE", "启动票据已失效，请从网页重新打开");

    private static async Task<IResult?> ValidateAsync(QBankDbContext db, string accountId, Target target)
    {
        var paper = await ContentStore.LoadPaperAsync(db, accountId, target.PaperGid);
        if (paper is null || paper.DeletedAt != 0 || paper.Disabled != 0 || !paper.Published)
            return Api.Error(404, "NOT_FOUND", "找不到可讲解的已发布试卷");
        if (target.QuestionGid.Length > 0)
        {
            var question = await ContentStore.LoadQuestionAsync(db, accountId, target.QuestionGid);
            if (question is null || question.DeletedAt != 0 || question.Disabled != 0)
                return Api.Error(404, "NOT_FOUND", "找不到可讲解的题目");
            if (question.PaperGid != target.PaperGid)
                return Api.Error(400, "SCOPE_MISMATCH", "题目不属于该试卷");
        }
        return null;
    }

    private static bool ValidId(string? value, bool required) =>
        value is null ? !required :
        value.Length <= 128 && (value.Length > 0 || !required) &&
        !value.Any(c => char.IsControl(c) || char.IsWhiteSpace(c));

    private static async Task<T?> ReadBodyAsync<T>(HttpRequest req) where T : class
    {
        if (req.ContentLength > MaxBodyBytes || !req.HasJsonContentType()) return null;
        try
        {
            using var memory = new MemoryStream();
            var buffer = new byte[1024];
            int count;
            while ((count = await req.Body.ReadAsync(buffer.AsMemory(), req.HttpContext.RequestAborted)) > 0)
            {
                if (memory.Length + count > MaxBodyBytes) return null;
                memory.Write(buffer, 0, count);
            }
            return JsonSerializer.Deserialize<T>(memory.ToArray(), Api.PushJson);
        }
        catch (JsonException) { return null; }
    }

    private sealed class TicketStore
    {
        private readonly object _sync = new();
        private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
        private static string Key(string ticket) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(ticket)));
        private void Purge(long now)
        {
            foreach (var pair in _entries.Where(p => p.Value.ExpiresAt <= now).ToArray()) _entries.Remove(pair.Key);
        }

        public (string Ticket, long ExpiresAt)? Issue(string accountId, Target target, long now, byte[]? deck = null)
        {
            lock (_sync)
            {
                Purge(now);
                if (_entries.Count >= 4096 || _entries.Values.Count(v => v.AccountId == accountId) >= 12) return null;
                if (deck is not null && (_entries.Values.Sum(v => (long)(v.Deck?.Length ?? 0)) + deck.Length > DeckMax * 4L ||
                    _entries.Values.Count(v => v.AccountId == accountId && v.Deck is not null) >= 2)) return null;
                var ticket = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
                var expires = now + LifetimeMs;
                _entries.Add(Key(ticket), new Entry(accountId, target, expires, deck));
                if (deck is not null) _ = ExpireDeckAsync(Key(ticket), expires);
                return (ticket, expires);
            }
        }

        private async Task ExpireDeckAsync(string key, long expires)
        {
            await Task.Delay(TimeSpan.FromMilliseconds(LifetimeMs + 10));
            lock (_sync)
                if (_entries.TryGetValue(key, out var entry) && entry.ExpiresAt == expires)
                    _entries.Remove(key);
        }

        public Entry? Peek(string accountId, string ticket, long now)
        {
            lock (_sync)
            {
                Purge(now);
                return _entries.TryGetValue(Key(ticket), out var value) && value.AccountId == accountId ? value : null;
            }
        }

        public bool Consume(string accountId, string ticket, long now)
        {
            lock (_sync)
            {
                Purge(now);
                var key = Key(ticket);
                return _entries.TryGetValue(key, out var value) && value.AccountId == accountId && _entries.Remove(key);
            }
        }
    }
}
