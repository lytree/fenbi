using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 题干查重（docs/21 第 7 节）：字符二元组 Dice 相似度，只读，不自动禁用 / 合并。
/// </summary>
internal sealed record DedupeCandidate(string Gid, string Stem, string PaperGid, string PaperName, int Position);

public static class DedupeEndpoints
{
    public static IEndpointRouteBuilder MapDedupeEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/dedupe", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? setId, string? scope, double? threshold, bool? includeDisabled,
            int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var minSimilarity = Math.Clamp(threshold ?? 0.82, 0.3, 1.0);
            var maxGroups = Math.Clamp(limit ?? 50, 1, 200);

            // 过滤条件统一作用在实体上，避免先投影成 record 再访问其成员导致 EF 无法翻译
            var scoped = db.Questions.AsNoTracking().Where(x =>
                db.Papers.Any(p => p.Gid == x.PaperGid &&
                    db.PaperSets.Any(s => s.Gid == p.SetGid &&
                        db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id))));

            if (includeDisabled != true) scoped = scoped.Where(x => x.Disabled == 0);
            var scopeName = (scope ?? (paperGid is { Length: > 0 } ? "paper" : "set")).Trim().ToLowerInvariant();
            if (paperGid is { Length: > 0 }) scoped = scoped.Where(x => x.PaperGid == paperGid);
            else if (setId is { Length: > 0 } && scopeName != "library")
            {
                scoped = scoped.Where(x => db.Papers.Any(p => p.Gid == x.PaperGid && p.SetGid == setId));
            }

            var rows = await (from x in scoped
                              join p in db.Papers on x.PaperGid equals p.Gid
                              orderby x.PaperGid, x.Position
                              select new DedupeCandidate(x.Gid, x.Stem, x.PaperGid, p.Name, x.Position))
                             .Take(3000)
                             .ToListAsync();

            var prepared = rows
                .Where(c => !string.IsNullOrWhiteSpace(c.Stem))
                .Select(c => new Prepared(c, Bigrams(c.Stem)))
                .ToList();

            var adjacency = new List<HashSet<int>>();
            for (var i = 0; i < prepared.Count; i++) adjacency.Add([]);
            var best = new Dictionary<(int, int), double>();
            for (var i = 0; i < prepared.Count; i++)
            {
                for (var j = i + 1; j < prepared.Count; j++)
                {
                    var similarity = Dice(prepared[i].Grams, prepared[j].Grams);
                    if (similarity < minSimilarity) continue;
                    adjacency[i].Add(j);
                    adjacency[j].Add(i);
                    best[(i, j)] = similarity;
                }
            }

            var seen = new bool[prepared.Count];
            var grouped = new List<(double Similarity, List<DedupeCandidate> Items)>();
            for (var i = 0; i < prepared.Count && grouped.Count < maxGroups; i++)
            {
                if (seen[i] || adjacency[i].Count == 0) continue;
                var component = new List<int>();
                var stack = new Stack<int>();
                stack.Push(i);
                seen[i] = true;
                while (stack.Count > 0)
                {
                    var current = stack.Pop();
                    component.Add(current);
                    foreach (var next in adjacency[current])
                    {
                        if (seen[next]) continue;
                        seen[next] = true;
                        stack.Push(next);
                    }
                }
                if (component.Count < 2) continue;
                var groupSimilarity = 0.0;
                foreach (var a in component)
                {
                    foreach (var b in component)
                    {
                        if (a >= b) continue;
                        if (best.TryGetValue((a, b), out var value) && value > groupSimilarity) groupSimilarity = value;
                    }
                }
                grouped.Add((Math.Round(groupSimilarity, 4),
                    component.Select(index => prepared[index].Candidate).ToList()));
            }

            var groups = grouped
                .OrderByDescending(g => g.Similarity)
                .Select(g => new
                {
                    similarity = g.Similarity,
                    items = g.Items.Select(c => new
                    {
                        questionGid = c.Gid,
                        stem = Snippet(c.Stem),
                        paperGid = c.PaperGid,
                        paperName = c.PaperName,
                        position = c.Position,
                    }).ToList(),
                })
                .ToList();

            return Results.Json(new
            {
                scanned = prepared.Count,
                threshold = minSimilarity,
                groups,
                nextCursor = (string?)null,
            });
        });

        return app;
    }

    private sealed record Prepared(DedupeCandidate Candidate, Dictionary<string, int> Grams);

    private static Dictionary<string, int> Bigrams(string text)
    {
        var cleaned = new string(text
            .Where(ch => !char.IsWhiteSpace(ch) && !char.IsPunctuation(ch) && !char.IsSymbol(ch))
            .ToArray())
            .ToLowerInvariant();
        var grams = new Dictionary<string, int>();
        if (cleaned.Length == 0) return grams;
        if (cleaned.Length == 1)
        {
            grams[cleaned] = 1;
            return grams;
        }
        for (var i = 0; i < cleaned.Length - 1; i++)
        {
            var gram = cleaned.Substring(i, 2);
            grams[gram] = grams.TryGetValue(gram, out var count) ? count + 1 : 1;
        }
        return grams;
    }

    private static double Dice(Dictionary<string, int> a, Dictionary<string, int> b)
    {
        var totalA = a.Values.Sum();
        var totalB = b.Values.Sum();
        if (totalA == 0 || totalB == 0) return 0;
        var overlap = 0;
        foreach (var (gram, count) in a)
        {
            if (b.TryGetValue(gram, out var other)) overlap += Math.Min(count, other);
        }
        return 2.0 * overlap / (totalA + totalB);
    }

    private static string Snippet(string stem)
    {
        var text = stem.Replace("\r", " ").Replace("\n", " ").Trim();
        return text.Length <= 160 ? text : text[..160] + "…";
    }
}
