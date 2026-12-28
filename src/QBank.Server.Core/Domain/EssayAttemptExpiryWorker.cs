using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using System.Data;

namespace QBank.Server.Domain;

/// <summary>Opt-in S2 expiry sweep so a disconnected client cannot postpone deadline submission.</summary>
public sealed class EssayAttemptExpiryWorker(IServiceScopeFactory scopes, IConfiguration config,
    ILogger<EssayAttemptExpiryWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));
        while (!stoppingToken.IsCancellationRequested)
        {
            if (EssayAttemptSubmission.Enabled(config))
            {
                try { await SweepAsync(scopes, Api.Now(), stoppingToken); }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
                catch (Exception e) { logger.LogWarning("Essay expiry sweep failed ({ErrorType}); retry scheduled", e.GetType().Name); }
            }
            try { if (!await timer.WaitForNextTickAsync(stoppingToken)) break; }
            catch (OperationCanceledException) { break; }
        }
    }

    // Exposed as a deterministic isolated acceptance entry; production always passes server time.
    public static async Task<int> SweepAsync(IServiceScopeFactory scopes,long serverNow,CancellationToken ct=default)
    {
        List<(string Owner,string Record)> due;
        using(var scope=scopes.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var rows=await db.EssayAttempts.AsNoTracking().Where(a=>a.Mode=="simulation"&&a.DeadlineAt>0&&a.DeadlineAt<=serverNow
                &&(a.State==EssayAttemptClock.Active||a.State==EssayAttemptClock.Locked))
                .OrderBy(a=>a.DeadlineAt).Take(50).Select(a=>new{a.AccountId,a.RecordGid}).ToListAsync(ct);
            due=rows.Select(x=>(x.AccountId,x.RecordGid)).ToList();
        }
        int completed=0;
        foreach(var (owner,record) in due)
        {
            ct.ThrowIfCancellationRequested();
            using var scope=scopes.CreateScope();
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            try
            {
                await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable,ct);
                await StudySync.LockOwnerAsync(db,owner);
                var row=await db.EssayAttempts.SingleOrDefaultAsync(a=>a.AccountId==owner&&a.RecordGid==record,ct);
                if(row is null||!EssayAttemptSubmission.IsDue(row,serverNow))continue;
                await EssayAttemptSubmission.FinalizeAsync(db,row,serverNow,false);
                await tx.CommitAsync(ct);completed++;
            }
            // A conflicting/corrupt attempt does not block every other owner. It remains unsubmitted for retry.
            catch(PrivatePageException){}
            catch(DbUpdateException){}
            catch(Npgsql.PostgresException e) when(e.SqlState is "40001" or "40P01"){}
            catch(Microsoft.Data.Sqlite.SqliteException e) when(e.SqliteErrorCode is 5 or 6){}
        }
        return completed;
    }
}