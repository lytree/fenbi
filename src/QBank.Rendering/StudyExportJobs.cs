namespace QBank.Rendering;

/// <summary>独立 M6 作业生命周期原型。未注册 API 或服务，也未接入真实资料；调用者负责冻结内容和账号权限。</summary>
public enum StudyExportTemplate { RedoPaper, ReviewBook, FoldMemorization }
public enum StudyExportJobStatus { Queued, Rendering, Ready, Failed, Cancelled, Expired }

/// <summary>
/// FrozenDigest 必须由受信任服务端从已授权的有序引用、快照、资源、选项、字体与渲染版本生成，
/// 不能直接信任客户端传入的摘要。MissingReferences 是预检未通过的合成条目，不创建作业。
/// </summary>
public sealed record StudyExportJobRequest(
    StudyExportTemplate Template, string TemplateVersion, string FrozenDigest, int ItemCount,
    IReadOnlyList<string> MissingReferences);

public sealed record StudyExportJobView(Guid JobId, StudyExportTemplate Template, string TemplateVersion,
    StudyExportJobStatus Status, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt, int? PageCount, string? ErrorCode);
public sealed record StudyExportJobReceipt(StudyExportJobView Job, bool Replayed);
public sealed record StudyExportWork(Guid JobId, Guid ClaimToken, Guid ArtifactId, string Owner,
    StudyExportTemplate Template, string TemplateVersion, string FrozenDigest);
public sealed record StudyExportArtifactCleanup(Guid ArtifactId);
public sealed class StudyExportJobException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// 仅内存状态机；真实 HTTP 接入前需持久化作业、冻结模型和清理账本，并建立实际并发/配额、用时及文件校验。
/// 不接受本机路径，不对文件系统执行删除。ArtifactId 由本状态机生成，供受控文件存储层映射；旧 worker 无法恢复过期或取消的作业。
/// </summary>
public sealed class StudyExportJobs
{
    private readonly object _gate = new();
    private readonly Dictionary<Guid, Entry> _entries = [];
    private readonly Dictionary<(string owner, string key), Guid> _receipts = [];
    private readonly HashSet<Guid> _cleanup = [];
    private readonly TimeProvider _clock;
    private readonly TimeSpan _ttl;
    private readonly TimeSpan _receiptRetention;
    private readonly int _perOwnerCapacity;
    private readonly int _globalCapacity;

    public StudyExportJobs(TimeProvider? clock = null, TimeSpan? ttl = null, TimeSpan? receiptRetention = null,
        int perOwnerCapacity = 200, int globalCapacity = 5000)
    {
        _clock = clock ?? TimeProvider.System;
        _ttl = ttl ?? TimeSpan.FromHours(1);
        _receiptRetention = receiptRetention ?? TimeSpan.FromDays(1);
        if (_ttl <= TimeSpan.Zero || _receiptRetention < TimeSpan.Zero ||
            perOwnerCapacity <= 0 || globalCapacity < perOwnerCapacity)
            throw new ArgumentOutOfRangeException(nameof(perOwnerCapacity));
        _perOwnerCapacity = perOwnerCapacity;
        _globalCapacity = globalCapacity;
    }

    public StudyExportJobReceipt Submit(string owner, string idempotencyKey, StudyExportJobRequest request)
    {
        if (!ValidString(owner, 256) || !ValidString(idempotencyKey, 200) ||
            !Enum.IsDefined(request.Template) || !ValidVersion(request.TemplateVersion) || !ValidDigest(request.FrozenDigest) ||
            request.ItemCount is < 1 or > 1000 || request.MissingReferences is null)
            throw new StudyExportJobException("VALIDATION_FAILED", "无效学习导出参数");
        if (request.MissingReferences.Count > 0)
            throw new StudyExportJobException("PRECHECK_FAILED", "存在缺失快照、媒体或无权访问的引用");
        var digest = request.FrozenDigest.ToLowerInvariant();
        lock (_gate)
        {
            var now = _clock.GetUtcNow();
            Sweep(now);
            if (_receipts.TryGetValue((owner,idempotencyKey), out var previousId))
            {
                var entry = _entries[previousId];
                if (entry.Template != request.Template || entry.Version != request.TemplateVersion ||
                    entry.Digest != digest || entry.ItemCount != request.ItemCount)
                    throw new StudyExportJobException("IDEMPOTENCY_KEY_REUSED", "同一幂等键不能用于不同冻结内容");
                return new(entry.View(), true);
            }
            if (_entries.Count >= _globalCapacity || _entries.Values.Count(e=>e.Owner==owner) >= _perOwnerCapacity)
                throw new StudyExportJobException("QUEUE_LIMIT", "导出作业或收据已达到容量上限");
            var id = Guid.NewGuid();
            var next = new Entry
            {
                Id=id, Owner=owner, Key=idempotencyKey, Template=request.Template, Version=request.TemplateVersion,
                Digest=digest, ItemCount=request.ItemCount, CreatedAt=now, ExpiresAt=now+_ttl,
            };
            _entries.Add(id,next);
            _receipts.Add((owner,idempotencyKey),id);
            return new(next.View(), false);
        }
    }

    // 查不到与其他账号的 jobId 同样返回 null，避免作业存在性泄露。
    public StudyExportJobView? Read(string owner, Guid jobId)
    {
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            return _entries.TryGetValue(jobId, out var e) && e.Owner == owner ? e.View() : null;
        }
    }

    public Guid? ReadReadyArtifact(string owner, Guid jobId)
    {
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            return _entries.TryGetValue(jobId, out var e) && e.Owner==owner &&
                e.Status==StudyExportJobStatus.Ready ? e.Artifact : null;
        }
    }

    // 内部 renderer worker 使用，不是用户可调用的查询接口。
    public StudyExportWork? TryClaimNext()
    {
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            var e = _entries.Values.Where(x=>x.Status==StudyExportJobStatus.Queued)
                .OrderBy(x=>x.CreatedAt).ThenBy(x=>x.Id).FirstOrDefault();
            if (e is null) return null;
            e.Claim=Guid.NewGuid();
            e.Artifact=Guid.NewGuid();
            e.Status=StudyExportJobStatus.Rendering;
            return new(e.Id,e.Claim.Value,e.Artifact.Value,e.Owner,e.Template,e.Version,e.Digest);
        }
    }

    public bool TryComplete(StudyExportWork work, int pageCount)
    {
        if (pageCount is < 1 or > 10000) throw new ArgumentOutOfRangeException(nameof(pageCount));
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            var e = MatchWork(work);
            if (e is null) return false;
            if (e.Status==StudyExportJobStatus.Ready) return e.PageCount==pageCount;
            if (e.Status!=StudyExportJobStatus.Rendering)
            {
                // 可能过期/取消后 worker 才完成资源写入；再次登记清理，不能暴露成品。
                QueueCleanup(e);
                return false;
            }
            e.Status=StudyExportJobStatus.Ready;
            e.PageCount=pageCount;
            return true;
        }
    }

    public bool TryFail(StudyExportWork work, string errorCode)
    {
        // 仅内部代码，不将 renderer stderr、路径或敏感内容写入可公开状态。
        if (!ValidError(errorCode)) throw new ArgumentException("无效失败代码",nameof(errorCode));
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            var e = MatchWork(work);
            if (e is null) return false;
            if (e.Status!=StudyExportJobStatus.Rendering)
            {
                if (e.Status!=StudyExportJobStatus.Ready) QueueCleanup(e);
                return false;
            }
            e.Status=StudyExportJobStatus.Failed;
            e.ErrorCode=errorCode;
            QueueCleanup(e);
            return true;
        }
    }

    public bool Cancel(string owner, Guid jobId)
    {
        lock (_gate)
        {
            Sweep(_clock.GetUtcNow());
            if (!_entries.TryGetValue(jobId,out var e) || e.Owner!=owner ||
                e.Status is not (StudyExportJobStatus.Queued or StudyExportJobStatus.Rendering))
                return false;
            e.Status=StudyExportJobStatus.Cancelled;
            QueueCleanup(e);
            return true;
        }
    }

    /// <summary>返回待清理的内部制品标识。成功删除后的确认前可重试；本状态机不直接删除任何路径。</summary>
    public IReadOnlyList<StudyExportArtifactCleanup> CleanupCandidates()
    {
        lock(_gate)
        {
            Sweep(_clock.GetUtcNow());
            return _cleanup.Order().Select(id=>new StudyExportArtifactCleanup(id)).ToArray();
        }
    }

    public bool AcknowledgeCleanup(Guid artifactId)
    {
        lock(_gate) return _cleanup.Remove(artifactId);
    }

    private Entry? MatchWork(StudyExportWork work) =>
        _entries.TryGetValue(work.JobId,out var e) && e.Owner==work.Owner &&
        e.Claim==work.ClaimToken && e.Artifact==work.ArtifactId &&
        e.Template==work.Template && e.Version==work.TemplateVersion && e.Digest==work.FrozenDigest ? e : null;

    private void QueueCleanup(Entry e)
    {
        if(e.Artifact is Guid id) _cleanup.Add(id);
    }

    private void Sweep(DateTimeOffset now)
    {
        foreach(var e in _entries.Values)
        {
            if(e.Status!=StudyExportJobStatus.Expired && now>=e.ExpiresAt)
            {
                QueueCleanup(e);
                e.Status=StudyExportJobStatus.Expired;
                e.PageCount=null;
                e.ErrorCode=null;
            }
        }
        var purge = _entries.Values.Where(e=> e.Status==StudyExportJobStatus.Expired &&
            now-e.ExpiresAt>=_receiptRetention &&
            (e.Artifact is not Guid id || !_cleanup.Contains(id))).ToArray();
        foreach(var e in purge)
        {
            _entries.Remove(e.Id);
            _receipts.Remove((e.Owner,e.Key));
        }
    }

    private static bool ValidString(string? s,int max) => !string.IsNullOrWhiteSpace(s) && s.Length<=max &&
        s.All(c=>!char.IsWhiteSpace(c)&&!char.IsControl(c));
    private static bool ValidVersion(string? s) => ValidString(s,80) &&
        s!.All(c=>char.IsAsciiLetterOrDigit(c)||c is '.' or '-' or '_');
    private static bool ValidDigest(string? s) => s is {Length:64} && s.All(char.IsAsciiHexDigit);
    private static bool ValidError(string? s) => ValidString(s,64) &&
        s!.All(c=>c=='_'||c is >= 'A' and <= 'Z'||char.IsAsciiDigit(c));

    private sealed class Entry
    {
        public required Guid Id { get; init; }
        public required string Owner { get; init; }
        public required string Key { get; init; }
        public StudyExportTemplate Template { get; init; }
        public required string Version { get; init; }
        public required string Digest { get; init; }
        public int ItemCount { get; init; }
        public DateTimeOffset CreatedAt { get; init; }
        public DateTimeOffset ExpiresAt { get; init; }
        public StudyExportJobStatus Status { get; set; } = StudyExportJobStatus.Queued;
        public Guid? Claim { get; set; }
        public Guid? Artifact { get; set; }
        public int? PageCount { get; set; }
        public string? ErrorCode { get; set; }
        public StudyExportJobView View() => new(Id,Template,Version,Status,CreatedAt,ExpiresAt,PageCount,ErrorCode);
    }
}
