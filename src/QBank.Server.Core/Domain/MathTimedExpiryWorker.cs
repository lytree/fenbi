using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace QBank.Server.Domain;

/// <summary>Deadline freeze remains server-owned even when every client disconnects.</summary>
public sealed class MathTimedExpiryWorker(IServiceScopeFactory scopes,ILogger<MathTimedExpiryWorker> logger,TimeProvider? clock=null):BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer=new PeriodicTimer(TimeSpan.FromSeconds(2));
        while(!ct.IsCancellationRequested)
        {
            // Admission may be paused; already-started attempts must still freeze at T.
            try{await SweepAsync(scopes,(clock??TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds(),ct);}catch(OperationCanceledException)when(ct.IsCancellationRequested){break;}catch(Exception e){logger.LogWarning("Math receipt expiry sweep failed ({ErrorType})",e.GetType().Name);}
            try{if(!await timer.WaitForNextTickAsync(ct))break;}catch(OperationCanceledException){break;}
        }
    }
    public static async Task<int> SweepAsync(IServiceScopeFactory scopes,long now,CancellationToken ct=default)
    {
        List<(string Owner,string Record)> due;
        using(var scope=scopes.CreateScope()){
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var rows=await db.MathTimedAttempts.AsNoTracking().Where(a=>a.SubmittedAt==0&&a.DeadlineAt<=now).OrderBy(a=>a.DeadlineAt).Take(50).Select(a=>new{a.AccountId,a.RecordGid}).ToListAsync(ct);due=rows.Select(x=>(x.AccountId,x.RecordGid)).ToList();}
        var completed=0;
        foreach(var (owner,record) in due)
        {
            ct.ThrowIfCancellationRequested();using var scope=scopes.CreateScope();var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            try{await using var tx=await db.Database.BeginTransactionAsync(IsolationLevel.Serializable,ct);await StudySync.LockOwnerAsync(db,owner);var row=await db.MathTimedAttempts.SingleOrDefaultAsync(a=>a.AccountId==owner&&a.RecordGid==record,ct);if(row is null||row.SubmittedAt!=0||row.DeadlineAt>now)continue;await MathTimedReceipt.FinalizeAsync(db,row,now,false);await tx.CommitAsync(ct);completed++;}
            catch(PrivatePageException){}catch(DbUpdateException){}catch(Npgsql.PostgresException e)when(e.SqlState is "40001" or "40P01"){}catch(Microsoft.Data.Sqlite.SqliteException e)when(e.SqliteErrorCode is 5 or 6){}
        }
        return completed;
    }
}
