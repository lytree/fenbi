using System.Collections.Concurrent;
using QBank.Rendering;

internal static class StudyExportJobProbe
{
    private sealed class Clock : TimeProvider
    {
        private DateTimeOffset _now = new(2026,12,26,0,0,0,TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => _now;
        public void Add(TimeSpan value) => _now += value;
    }

    internal static void Run()
    {
        var clock = new Clock();
        var jobs = new StudyExportJobs(clock, TimeSpan.FromMinutes(10),TimeSpan.FromHours(1));
        var request = new StudyExportJobRequest(StudyExportTemplate.RedoPaper,"study-redo-v1",new string('a',64),3,[]);
        int passes=0;
        void Check(bool result,string name)
        {
            if(!result) throw new Exception("job state: "+name);
            passes++;
            Console.WriteLine("PASS JOB "+name);
        }
        void Reject(Action action,string code)
        {
            try { action(); } catch(StudyExportJobException e) when(e.Code==code) { Check(true,code); return; }
            throw new Exception("Expected job error "+code);
        }
        Reject(()=>jobs.Submit("a","missing",request with { MissingReferences=["fixture-ref"] }),"PRECHECK_FAILED");
        Check(jobs.TryClaimNext() is null,"missing references create no job");
        var receipts = new ConcurrentBag<StudyExportJobReceipt>();
        Parallel.For(0,16,_=>receipts.Add(jobs.Submit("a","one-key",request)));
        var first=receipts.First().Job.JobId;
        Check(receipts.Count(r=>!r.Replayed)==1 && receipts.All(r=>r.Job.JobId==first),"16 concurrent same-key submissions create one job");
        Reject(()=>jobs.Submit("a","one-key",request with {FrozenDigest=new string('b',64)}),"IDEMPOTENCY_KEY_REUSED");
        Reject(()=>jobs.Submit("a","one-key",request with {Template=StudyExportTemplate.FoldMemorization}),"IDEMPOTENCY_KEY_REUSED");
        var other=jobs.Submit("b","one-key",request).Job.JobId;
        Check(other!=first && jobs.Read("b",first) is null && jobs.Read("a",other) is null && jobs.ReadReadyArtifact("b",first) is null && !jobs.Cancel("b",first),"owner status, artifact, cancel isolation and idempotency namespace");
        Check(jobs.Cancel("b",other) && jobs.Read("b",other)?.Status==StudyExportJobStatus.Cancelled,"queued cancel");
        var work=jobs.TryClaimNext()!;
        Check(work.JobId==first && jobs.Read("a",first)?.Status==StudyExportJobStatus.Rendering &&
            jobs.ReadReadyArtifact("a",first) is null && jobs.TryClaimNext() is null,"claim only queued once");
        Check(!jobs.TryComplete(work with { ClaimToken=Guid.NewGuid() },3),"forged worker cannot complete or publish");
        Check(jobs.TryComplete(work,3) && jobs.TryComplete(work,3) && !jobs.TryComplete(work,4) &&
            jobs.Read("a",first)?.PageCount==3 && jobs.ReadReadyArtifact("a",first)==work.ArtifactId &&
            jobs.ReadReadyArtifact("b",first) is null,"ready immutable result, same worker replay and owner-only read");
        Check(jobs.Submit("a","one-key",request).Job.Status==StudyExportJobStatus.Ready &&
            !jobs.Cancel("a",first),"receipt retains ready job; download cancel does not delete-ready");
        clock.Add(TimeSpan.FromMinutes(10));
        Check(jobs.Read("a",first)?.Status==StudyExportJobStatus.Expired && jobs.ReadReadyArtifact("a",first) is null &&
            jobs.Submit("a","one-key",request).Job.Status==StudyExportJobStatus.Expired,"expiry boundary denies artifact and retains same-key receipt");
        Check(jobs.CleanupCandidates().Single().ArtifactId==work.ArtifactId &&
            jobs.CleanupCandidates().Single().ArtifactId==work.ArtifactId && jobs.AcknowledgeCleanup(work.ArtifactId),"opaque expiry cleanup is retryable until acknowledged");
        Check(!jobs.TryComplete(work,3) && jobs.CleanupCandidates().Single().ArtifactId==work.ArtifactId,"late worker cannot restore expired artifact; requeues cleanup");
        jobs.AcknowledgeCleanup(work.ArtifactId);
        clock.Add(TimeSpan.FromHours(1));
        Check(jobs.Read("a",first) is null,"receipt expiry prunes cleaned tombstone");
        var pending=jobs.Submit("a","one-key",request);
        var late=jobs.TryClaimNext()!;
        Check(!pending.Replayed && pending.Job.JobId!=first && jobs.Cancel("a",late.JobId) &&
            jobs.ReadReadyArtifact("a",late.JobId) is null,"expired receipt permits new work; mid-render cancel denies access");
        Check(!jobs.TryComplete(late,2)&&jobs.CleanupCandidates().Any(x=>x.ArtifactId==late.ArtifactId),"cancelled late worker stages cleanup without restoring");
        var failed=jobs.Submit("a","marker-failed",request);
        var failureWork=jobs.TryClaimNext()!;
        Check(failureWork.JobId==failed.Job.JobId && jobs.TryFail(failureWork,"RENDERER_UNAVAILABLE") &&
            jobs.Read("a",failureWork.JobId)?.ErrorCode=="RENDERER_UNAVAILABLE" &&
            jobs.ReadReadyArtifact("a",failureWork.JobId) is null && jobs.CleanupCandidates().Any(x=>x.ArtifactId==failureWork.ArtifactId),"failed job stores code only and artifact inaccessible");
        var small=new StudyExportJobs(clock,perOwnerCapacity:1,globalCapacity:2);
        small.Submit("a","k",request);
        Check(small.Submit("a","k",request).Replayed,"receipt replay unaffected by capacity");
        Reject(()=>small.Submit("a","k2",request),"QUEUE_LIMIT");
        small.Submit("b","k",request);
        Reject(()=>small.Submit("c","k",request),"QUEUE_LIMIT");
        Console.WriteLine($"JOB CHECKS PASSED: {passes}");
    }
}
