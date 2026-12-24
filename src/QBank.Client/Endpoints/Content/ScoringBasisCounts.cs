using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

namespace QBank.Server.Endpoints.Content;

internal static class ScoringBasisCounts
{
    // Only blank-answer subjective rows need managed JSON validation. Keep the
    // normal question count and filtering in SQL, for both PostgreSQL and SQLite.
    public static async Task<List<(string Gid, string PaperGid)>> ValidBlankAnswers(IQueryable<Question> scope)
    {
        var candidates = await scope.Where(q => q.Type == "subjective" && q.Answer.Trim() == "" &&
            (q.Keywords != "" || q.GradingJson != ""))
            .Select(q => new { q.Gid, q.PaperGid, q.Type, q.Answer, q.Keywords, q.GradingJson, q.Score })
            .ToListAsync();
        return candidates.Where(q => ServerGradingEngine.HasScoringBasis(q.Type, q.Answer, q.Keywords, q.GradingJson, q.Score))
            .Select(q => (q.Gid, q.PaperGid)).ToList();
    }
}
