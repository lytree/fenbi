using System.Data.Common;
using System.Net.Http;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class AiGradingWorkerStartupTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Recovery_is_completed_before_poller_and_later_hosted_services_start(bool releaseDefaults)
    {
        await Scenario(releaseDefaults, false);
    }

    [Fact]
    public async Task Recovery_failure_stops_startup_without_running_the_poller_or_later_services()
    {
        await Scenario(true, true);
    }

    private static async Task Scenario(bool releaseDefaults, bool fail)
    {
        var dir = Directory.CreateTempSubdirectory("qbank-ai-startup-order-");
        try
        {
            var gate = new RecoveryGate(fail);
            var observer = new NextServiceState();
            var network = new DisabledNetwork();
            var builder = WebApplication.CreateBuilder();
            if (releaseDefaults) ImplementedFeatureDefaults.Apply(builder.Configuration);
            builder.Configuration["Training:EnableEssayStudyAiDispatch"] = "false";
            builder.Logging.ClearProviders();
            builder.WebHost.UseTestServer();
            builder.Services.AddDbContextPool<QBankDbContext>(o => o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"synthetic.sqlite")};Pooling=False")
                .AddInterceptors(new SqlitePragmaInterceptor(), gate), poolSize: 8);
            builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(() => network);
            builder.Services.AddHostedService<AiGradingWorker>();
            builder.Services.AddSingleton(observer);
            builder.Services.AddHostedService<NextService>();
            builder.Services.AddHostedService<EssayAttemptExpiryWorker>();
            builder.Services.AddHostedService<MathTimedExpiryWorker>();
            await using var app = builder.Build();
            Assert.False(app.Services.GetRequiredService<IOptions<HostOptions>>().Value.ServicesStartConcurrently);
            using (var scope = app.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                DatabaseSetup.Initialize(db);
                db.Accounts.Add(new Account { Id = "owner", Identifier = "synthetic-startup-owner" });
                db.AiGradingJobItems.AddRange(Job("from-queued", "queued", 0), Job("from-running", "running", 2), Job("finished", "success", 3));
                await db.SaveChangesAsync();
            }
            var worker = app.Services.GetServices<IHostedService>().OfType<AiGradingWorker>().Single();
            gate.Armed = true;
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var startup = app.StartAsync(cts.Token);
            try
            {
                await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(12));
                Assert.False(startup.IsCompleted);
                // The recovery SQL has not completed yet. The poller and later hosted service must not run.
                Assert.Null(worker.ExecuteTask);
                Assert.False(observer.Started);
                Assert.Equal(0, network.Calls);
                gate.Release.TrySetResult(true);
                if (fail)
                {
                    await Assert.ThrowsAsync<InvalidOperationException>(async () => await startup);
                    Assert.Null(worker.ExecuteTask);
                    Assert.False(observer.Started);
                    Assert.Equal(0, network.Calls);
                    using var scope = app.Services.CreateScope();
                    var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                    var rows = await db.AiGradingJobItems.AsNoTracking().OrderBy(x => x.Id).ToListAsync();
                    Assert.Equal("queued", rows.Single(x => x.Id == "from-queued").State);
                    Assert.Equal("running", rows.Single(x => x.Id == "from-running").State);
                    Assert.Equal("success", rows.Single(x => x.Id == "finished").State);
                }
                else
                {
                    await startup;
                    Assert.NotNull(worker.ExecuteTask);
                    Assert.True(observer.Started);
                    Assert.True(observer.RecoveredBeforeStart);
                    Assert.Equal(0, network.Calls);
                }
            }
            finally
            {
                gate.Release.TrySetResult(true);
                cts.Cancel();
                if (!startup.IsCompleted)
                {
                    try { await startup; } catch { /* original assertion/exception is retained */ }
                }
                await app.StopAsync();
            }
        }
        finally { dir.Delete(true); }
    }

    private static AiGradingJobItem Job(string id, string state, int attempts) => new()
    {
        Id = id, JobId = "synthetic-job", AccountId = "owner", RecordGid = "synthetic-record",
        QuestionGid = id, State = state, Attempts = attempts, UpdatedAt = 1
    };

    private sealed class RecoveryGate(bool fail) : DbCommandInterceptor
    {
        public bool Armed { get; set; }
        public TaskCompletionSource<bool> Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource<bool> Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Armed && command.CommandText.Contains("UPDATE \"ai_grading_job_items\"", StringComparison.OrdinalIgnoreCase))
            {
                Entered.TrySetResult(true);
                await Release.Task.WaitAsync(cancellationToken);
                if (fail) throw new InvalidOperationException("Synthetic recovery gate failure");
            }
            return result;
        }
    }

    private sealed class NextServiceState { public bool Started, RecoveredBeforeStart; }
    private sealed class NextService(IServiceScopeFactory scopes, NextServiceState state) : IHostedService
    {
        public async Task StartAsync(CancellationToken cancellationToken)
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var rows = await db.AiGradingJobItems.AsNoTracking().ToListAsync(cancellationToken);
            var queued = rows.Single(x => x.Id == "from-queued");
            var running = rows.Single(x => x.Id == "from-running");
            var finished = rows.Single(x => x.Id == "finished");
            state.RecoveredBeforeStart = rows.Count == 3 && queued.State == "interrupted" && queued.ErrorCode == "SERVER_RESTART" && queued.Attempts == 0 &&
                running.State == "interrupted" && running.ErrorCode == "SERVER_RESTART" && running.Attempts == 2 &&
                finished.State == "success" && finished.ErrorCode == "" && finished.Attempts == 3 && finished.UpdatedAt == 1;
            state.Started = true;
        }
        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private sealed class DisabledNetwork : HttpMessageHandler
    {
        public int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            throw new InvalidOperationException("Synthetic startup test must not dispatch models");
        }
    }
}
