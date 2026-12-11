using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 题库组的写操作。组 / 卷 / 题的读接口由 QBank.Client 映射，这里只做删除。
///
/// 删除是不可逆的，但不再走「手机点确认」：编辑已经统一在服务端做，
/// 登录会话本身就是写权限的边界，多一道手机确认只会让网页永远卡在等待里。
/// </summary>
public static class PaperSetEndpoints
{
    public static IEndpointRouteBuilder MapPaperSetEndpoints(this IEndpointRouteBuilder app)
    {
        // 删一整组：组里的卷、题一起走；练习记录保留（记录里存了题面快照，删题不影响回看成绩）。
        app.MapDelete("/v1/sets/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var set = await db.PaperSets.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Gid == gid
                    && db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id));
            if (set is null) return Api.Error(404, "NOT_FOUND", "找不到这个题库组");

            var paperGids = await db.Papers.Where(p => p.SetGid == gid)
                .Select(p => p.Gid).ToListAsync();
            var questionGids = paperGids.Count == 0
                ? []
                : await db.Questions.Where(q => paperGids.Contains(q.PaperGid))
                    .Select(q => q.Gid).ToListAsync();

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            var rev = set.Rev + 1;
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                if (questionGids.Count > 0)
                {
                    // 挂在题上的笔记 / 收藏 / 讲解脚本 / 批注随题一起走，避免留下点不开的孤儿数据。
                    await db.Notes.Where(n => n.AccountId == account.Id && questionGids.Contains(n.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.Favorites.Where(f => f.AccountId == account.Id && questionGids.Contains(f.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.LessonScripts.Where(l => l.AccountId == account.Id && questionGids.Contains(l.QuestionGid))
                        .ExecuteDeleteAsync();
                    await db.LessonAnnotations.Where(a => a.AccountId == account.Id
                        && questionGids.Contains(a.QuestionGid)).ExecuteDeleteAsync();
                    await db.Questions.Where(q => questionGids.Contains(q.Gid)).ExecuteDeleteAsync();
                }
                if (paperGids.Count > 0)
                {
                    await db.Papers.Where(p => paperGids.Contains(p.Gid)).ExecuteDeleteAsync();
                    await PaperVersioning.DeletePaperVersionsAsync(db, paperGids);
                }
                await db.PaperSets.Where(s => s.Gid == gid).ExecuteDeleteAsync();

                // 变更流：客户端下次同步就知道组和卷没了（题随卷走，不必逐题记一条）。
                Accounts.RecordChange(db, account.Id, "set", gid, "delete", rev, now);
                foreach (var paperGid in paperGids)
                {
                    Accounts.RecordChange(db, account.Id, "paper", paperGid, "delete", rev, now);
                }
                Audit.Write(db, account.Id, deviceId, "set.delete", "set", gid, "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }

            return Results.Json(new
            {
                ok = true,
                gid,
                title = set.Title,
                deletedPapers = paperGids.Count,
                deletedQuestions = questionGids.Count,
                deletedAt = now,
            });
        });

        return app;
    }
}
