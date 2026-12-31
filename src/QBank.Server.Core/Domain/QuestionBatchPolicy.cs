using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>Persistent per-field exceptions. A one-batch forced override never clears the exception.</summary>
public static class QuestionBatchPolicy
{
    public static async Task MarkManualAsync(QBankDbContext db, string accountId, Question question,
        double previousScore, string previousType, long now)
    {
        var scoreChanged = previousScore != question.Score;
        var typeChanged = previousType != question.Type;
        if (!scoreChanged && !typeChanged) return;
        var row = await db.QuestionBatchOverrides.FindAsync(accountId, question.Gid);
        if (row is null)
        {
            row = new QuestionBatchOverrideRow { AccountId = accountId, QuestionGid = question.Gid };
            db.QuestionBatchOverrides.Add(row);
        }
        row.PaperGid = question.PaperGid;
        if (scoreChanged) row.ScoreManual = 1;
        if (typeChanged) row.TypeManual = 1;
        row.UpdatedAt = now;
    }
}