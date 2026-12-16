using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

internal static class PaperVisibility
{
    // 编辑器仍由调用方按题库归属限定，学习端不接受 includeDisabled 放宽发布条件。
    internal static IQueryable<Paper> VisiblePapers(this QBankDbContext db, HttpRequest request) =>
        request.Path.StartsWithSegments("/v1/editor")
            ? db.Papers
            : db.Papers.Where(p => p.Published && p.AllowDownload && p.Disabled == 0);

    internal static Task<Paper?> ReadPaperAsync(this QBankDbContext db, HttpRequest request, string accountId, string gid) =>
        db.VisiblePapers(request).AsNoTracking().FirstOrDefaultAsync(p => p.Gid == gid &&
            db.PaperSets.Any(s => s.Gid == p.SetGid &&
                db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == accountId)));
}
