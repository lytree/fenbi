using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QBank.Rendering;

namespace QBank.Server.Endpoints.Support;

/// <summary>Persistent private study-export spool. Only authorized frozen preflight data can
/// enter this internal service. No client path is accepted. One host lease protects each spool;
/// jobs resume after process interruption, receipts persist beyond artifact expiry.</summary>
public sealed class StudyExportSpool : IDisposable
{
    private static readonly JsonSerializerOptions Json=JsonSerializerOptions.Web;
    private const long MaxFrozenBytes=100L*1024*1024;
    private const int MaxPages=500;
    private readonly string _root;
    private readonly RenderingOptions _options;
    private readonly IRendererProcess _process;
    private readonly TimeProvider _clock;
    private readonly TimeSpan _ttl;
    private readonly string _rendererIdentity;
    private readonly FileStream _lease;
    private readonly object _lock=new();
    private readonly Dictionary<Guid,Manifest> _jobs=[];
    private readonly CancellationTokenSource _stop=new();
    private readonly SemaphoreSlim _signal=new(0);
    private readonly Task _worker;
    private Guid? _running;
    private CancellationTokenSource? _runningCancel;
    private bool _disposed;

    private sealed record FrozenImage(string Reference,string Sha256,string Extension,long Bytes);
    private sealed record Artifact(string Sha256,long Bytes);
    private sealed class Manifest
    {
        public Guid Id {get;set;}
        public string Owner {get;set;}="";
        public string KeyHash {get;set;}="";
        public string RequestHash {get;set;}="";
        public string FrozenDigest {get;set;}="";
        public string PaperHash {get;set;}="";
        public string RendererIdentity {get;set;}="";
        public string Template {get;set;}="";
        public string TemplateVersion {get;set;}="";
        public string Status {get;set;}="queued";
        public long CreatedAt {get;set;}
        public long ExpiresAt {get;set;}
        public string? ErrorCode {get;set;}
        public FrozenImage[] Images {get;set;}=[];
        public Artifact? Pdf {get;set;}
        public Artifact[] Pages {get;set;}=[];
    }
    public sealed record View(Guid JobId,string Template,string TemplateVersion,string Status,long CreatedAt,
        long ExpiresAt,int? PageCount,string? ErrorCode,bool Replayed=false,string? PdfUrl=null,string? PageUrlTemplate=null);
    public sealed record Download(string Status,byte[]? Bytes=null,string? ContentType=null);

    public StudyExportSpool(RenderingOptions options,IRendererProcess process,TimeProvider? clock=null,TimeSpan? ttl=null)
    {
        _options=options;_process=process;_clock=clock??TimeProvider.System;_ttl=ttl??TimeSpan.FromHours(1);
        if(_ttl<=TimeSpan.Zero||_ttl>TimeSpan.FromDays(1))throw new ArgumentOutOfRangeException(nameof(ttl));
        _root=Path.GetFullPath(Path.Combine(options.CacheDirectory,"study-export-jobs-v1"));
        Directory.CreateDirectory(_root);
        RequireNoLinks(_root);
        var leaseFile=Path.Combine(_root,"spool.lock");
        if(File.Exists(leaseFile))RequireNoLinks(leaseFile);
        _lease=new FileStream(leaseFile,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);

        try
        {
            _rendererIdentity=RendererIdentity(options);
            Recover();
            _worker=Task.Run(RunAsync);
        }
        catch{_lease.Dispose();throw;}
    }

    private static string Hash(byte[] data)=>Convert.ToHexStringLower(SHA256.HashData(data));
    private static string HashText(string data)=>Hash(Encoding.UTF8.GetBytes(data));
    private static string FileHash(string path){using var stream=File.OpenRead(path);return Convert.ToHexStringLower(SHA256.HashData(stream));}
    public static string RequestDigest<T>(T request)=>Hash(JsonSerializer.SerializeToUtf8Bytes(request,Json));
    private static string RendererIdentity(RenderingOptions options)
    {
        var typst=RendererPaths.Resolve("typst",options.TypstPath,"typst"+RendererPaths.ExeSuffix);
        var ratex=RendererPaths.Resolve("ratex",options.RatexSvgPath,"render-svg"+RendererPaths.ExeSuffix);
        var fonts=RendererPaths.FindFontsDirectory(options);
        var templates=options.TemplatesDirectory??RendererPaths.FindTemplatesDirectory();
        object Entries(string? path,string pattern)=>path is not null&&Directory.Exists(path)
            ?Directory.GetFiles(path,pattern).OrderBy(Path.GetFileName,StringComparer.Ordinal)
                .Select(f=>new{File=Path.GetFileName(f),Hash=FileHash(f)}).ToArray():Array.Empty<object>();
        return RequestDigest(new{Typst=File.Exists(typst)?FileHash(typst):"missing",
            Ratex=File.Exists(ratex)?FileHash(ratex):"missing",Fonts=Entries(fonts,"*.*"),Templates=Entries(templates,"*.typ"),
            FormulaContract.RendererVersion,PaperRenderModel.CurrentTemplateVersion,StudyExportProjection.TemplateVersion,FoldVersion=StudyFoldPreflight.TemplateVersion});
    }
    public bool Available=>File.Exists(RendererPaths.Resolve("typst",_options.TypstPath,"typst"+RendererPaths.ExeSuffix));
    private long Now()=>_clock.GetUtcNow().ToUnixTimeMilliseconds();
    private string DirectoryFor(Guid id)=>Path.Combine(_root,id.ToString("N"));
    private static bool IsHash(string? s)=>s is {Length:64}&&s.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f');
    private static bool ValidKey(string? s)=>s is {Length:>0 and <=200}&&s.All(c=>!char.IsControl(c)&&!char.IsWhiteSpace(c));
    public static bool IsTemplate(string? template)=>template is "redo-paper" or "review-book" or "fold-memorization";
    public static string Version(string template)=>template=="fold-memorization"?StudyFoldPreflight.TemplateVersion:StudyExportProjection.TemplateVersion;

    private void RequireNoLinks(string path)
    {
        var full=Path.GetFullPath(path);
        var cmp=OperatingSystem.IsWindows()?StringComparison.OrdinalIgnoreCase:StringComparison.Ordinal;
        if(!full.Equals(_root,cmp)&&!full.StartsWith(_root+Path.DirectorySeparatorChar,cmp))
            throw new IOException("Path outside study spool");
        var current=full;
        while(true)
        {
            if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)throw new IOException("Unsafe spool link");
            if(current.Equals(_root,cmp))break;
            current=Path.GetDirectoryName(current)??throw new IOException("Invalid spool path");
        }
    }
    private static void WriteAtomic(string filename,byte[] bytes)
    {
        var pending=filename+"."+Guid.NewGuid().ToString("N")+".pending";
        try
        {
            using(var stream=new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {stream.Write(bytes);stream.Flush(true);}
            File.Move(pending,filename,true);
        }
        finally{if(File.Exists(pending))File.Delete(pending);}
    }
    private void Persist(Manifest item)
    {
        var dir=DirectoryFor(item.Id);RequireNoLinks(dir);
        WriteAtomic(Path.Combine(dir,"manifest.json"),JsonSerializer.SerializeToUtf8Bytes(item,Json));
    }
    private void Recover()
    {
        foreach(var dir in Directory.GetDirectories(_root))
        {
            if(!Guid.TryParseExact(Path.GetFileName(dir),"N",out var id))continue;
            try
            {
                RequireNoLinks(dir);var file=Path.Combine(dir,"manifest.json");
                if(!File.Exists(file))continue;
                RequireNoLinks(file);
                if(new FileInfo(file).Length>1_000_000)continue;
                var m=JsonSerializer.Deserialize<Manifest>(File.ReadAllBytes(file),Json);
                if(m is null||m.Id!=id||string.IsNullOrWhiteSpace(m.Owner)||!IsHash(m.KeyHash)||
                    !IsHash(m.RequestHash)||!IsHash(m.FrozenDigest)||!IsTemplate(m.Template)||
                    m.TemplateVersion!=Version(m.Template)||m.ExpiresAt<=m.CreatedAt||
                    m.Status is not ("queued" or "rendering" or "ready" or "failed" or "cancelled" or "expired"))continue;
                if(m.Status=="rendering"){m.Status="queued";Persist(m);}
                _jobs[id]=m;
            }
            catch(Exception e) when(e is IOException or UnauthorizedAccessException or JsonException){}
        }
        Sweep();
    }
    private View ToView(Manifest m,bool replayed=false)=>new(m.Id,m.Template,m.TemplateVersion,m.Status,m.CreatedAt,m.ExpiresAt,
        m.Status=="ready"?m.Pages.Length:null,m.ErrorCode,replayed,
        m.Status=="ready"?$"/v1/study/exports/{m.Id:D}/pdf":null,
        m.Status=="ready"?$"/v1/study/exports/{m.Id:D}/pages/{{page}}":null);

    public View? Replay(string owner,string key,string requestHash)
    {
        if(!ValidKey(key)||!IsHash(requestHash))throw new StudyExportJobException("VALIDATION_FAILED","无效幂等键");
        lock(_lock)
        {
            Sweep();
            var m=_jobs.Values.FirstOrDefault(j=>j.Owner==owner&&j.KeyHash==HashText(key));
            if(m is null)return null;
            if(m.RequestHash!=requestHash)throw new StudyExportJobException("IDEMPOTENCY_KEY_REUSED","同一幂等键不能用于不同请求");
            return ToView(m,true);
        }
    }

    public View Submit(string owner,string key,string requestHash,string template,StudyExportPreflightResult frozen) =>
        SubmitFrozen(owner,key,requestHash,template,frozen.Ready&&template!="fold-memorization",frozen.Paper,frozen.Images);
    public View SubmitFold(string owner,string key,string requestHash,StudyFoldFrozen frozen)=>
        SubmitFrozen(owner,key,requestHash,"fold-memorization",frozen.Ready,frozen.Document,frozen.Images);
    private View SubmitFrozen(string owner,string key,string requestHash,string template,bool ready,object? input,IReadOnlyList<FrozenStudyImage> frozenImages)
    {
        if(!ValidKey(key)||!IsHash(requestHash)||!IsTemplate(template)||string.IsNullOrWhiteSpace(owner)||!ready)
            throw new StudyExportJobException("VALIDATION_FAILED","无效冻结选材");
        lock(_lock)
        {
            var existing=Replay(owner,key,requestHash);if(existing is not null)return existing;
            if(!Available)throw new StudyExportJobException("RENDERER_UNAVAILABLE","排版工具不可用");
            if(_jobs.Values.Count(j=>j.Owner==owner)>=32||_jobs.Count>=512||
                _jobs.Values.Count(j=>j.Status is "queued" or "rendering")>=16)
                throw new StudyExportJobException("QUEUE_LIMIT","导出作业已达容量上限");
            var imageDescriptors=new List<FrozenImage>();
            long total=0;
            foreach(var image in frozenImages)
            {
                var ext=ImageExtension(image);
                if(ext is null||Hash(image.Bytes)!=image.Sha256||image.Bytes.LongLength==0||
                    (total+=image.Bytes.LongLength)>MaxFrozenBytes)
                    throw new StudyExportJobException("MEDIA_UNAVAILABLE","媒体格式不受支持或内容失效");
                imageDescriptors.Add(new(image.Reference,image.Sha256,ext,image.Bytes.LongLength));
            }
            var paperBytes=JsonSerializer.SerializeToUtf8Bytes(input,Json);
            if(paperBytes.LongLength>16*1024*1024)
                throw new StudyExportJobException("VALIDATION_FAILED","冻结内容过大");
            // Keep renderer input and output budgets bounded across all live jobs.
            if(_jobs.Values.Where(j=>j.Status is "queued" or "rendering" or "ready")
                .Sum(j=>j.Images.Sum(i=>i.Bytes)+(j.Pdf?.Bytes??0)+j.Pages.Sum(p=>p.Bytes)) + total > 512L*1024*1024)
                throw new StudyExportJobException("QUEUE_LIMIT","导出缓存容量已满");
            var id=Guid.NewGuid();var now=Now();
            var manifest=new Manifest{Id=id,Owner=owner,KeyHash=HashText(key),RequestHash=requestHash,
                PaperHash=Hash(paperBytes),RendererIdentity=_rendererIdentity,Template=template,
                TemplateVersion=Version(template),CreatedAt=now,
                ExpiresAt=now+(long)_ttl.TotalMilliseconds,Images=imageDescriptors.ToArray(),
                FrozenDigest=RequestDigest(new{owner,template,requestHash,PaperHash=Hash(paperBytes),
                    Renderer=_rendererIdentity,Images=imageDescriptors})};
            var dir=DirectoryFor(id);
            Directory.CreateDirectory(dir);RequireNoLinks(dir);
            Directory.CreateDirectory(Path.Combine(dir,"input"));
            try
            {
                WriteAtomic(Path.Combine(dir,"input","paper.json"),paperBytes);
                for(int i=0;i<frozenImages.Count;i++)
                    WriteAtomic(ImagePath(manifest,imageDescriptors[i]),frozenImages[i].Bytes);
                Persist(manifest);_jobs.Add(id,manifest);_signal.Release();return ToView(manifest);
            }
            catch{TryPurge(dir,true);throw;}
        }
    }
    private string ImagePath(Manifest m,FrozenImage image)
    {
        if(!IsHash(image.Sha256)||image.Extension is not (".png" or ".jpg" or ".gif" or ".webp" or ".svg"))
            throw new IOException("Invalid frozen image descriptor");
        return Path.Combine(DirectoryFor(m.Id),"input",HashText(image.Reference)+image.Extension);
    }
    public static string? MediaIssue(StudyExportPreflightResult result)
    {
        if(!result.Ready)return null;
        long total=0;
        return result.Images.Any(i=>ImageExtension(i) is null||Hash(i.Bytes)!=i.Sha256||
            i.Bytes.LongLength==0||(total+=i.Bytes.LongLength)>MaxFrozenBytes)?"MEDIA_UNAVAILABLE":null;
    }
    internal static string? ImageExtension(FrozenStudyImage image)
    {
        var b=image.Bytes;return image.ContentType.ToLowerInvariant() switch
        {
            "image/png" when b.AsSpan().StartsWith(new byte[]{137,80,78,71,13,10,26,10})=>".png",
            "image/jpeg" when b.AsSpan().StartsWith(new byte[]{255,216,255})=>".jpg",
            "image/gif" when b.AsSpan().StartsWith("GIF87a"u8)||b.AsSpan().StartsWith("GIF89a"u8)=>".gif",
            "image/webp" when b.Length>=12&&b.AsSpan()[..4].SequenceEqual("RIFF"u8)&&b.AsSpan()[8..12].SequenceEqual("WEBP"u8)=>".webp",
            "image/svg+xml" when SvgSafety.IsSafe(Encoding.UTF8.GetString(b))=>".svg",
            _=>null
        };
    }
    public View? Read(string owner,Guid id)
    {
        lock(_lock){Sweep();return _jobs.TryGetValue(id,out var m)&&m.Owner==owner?ToView(m):null;}
    }
    public View? Cancel(string owner,Guid id)
    {
        lock(_lock)
        {
            Sweep();if(!_jobs.TryGetValue(id,out var m)||m.Owner!=owner)return null;
            if(m.Status is "queued" or "rendering")
            {m.Status="cancelled";Persist(m);if(_running==id)_runningCancel?.Cancel();else Cleanup(m);}
            return ToView(m);
        }
    }
    public Download ReadFile(string owner,Guid id,int? page)
    {
        lock(_lock)
        {
            Sweep();if(!_jobs.TryGetValue(id,out var m)||m.Owner!=owner)return new("not-found");
            if(m.Status=="expired")return new("expired");
            if(m.Status!="ready")return new("not-ready");
            if(page is not null&&(page<1||page>m.Pages.Length))return new("not-found");
            var descriptor=page is null?m.Pdf:m.Pages[page.Value-1];
            var path=Path.Combine(DirectoryFor(id),"result",page is null?"paper.pdf":$"page-{page:D4}.svg");
            try
            {
                if(descriptor is null)return new("not-found");
                RequireNoLinks(path);
                if(new FileInfo(path).Length!=descriptor.Bytes||descriptor.Bytes>_options.MaxArtifactBytes)
                    return new("not-found");
                var bytes=File.ReadAllBytes(path);
                if(Hash(bytes)!=descriptor.Sha256)return new("not-found");
                return new("ready",bytes,page is null?"application/pdf":"image/svg+xml");
            }
            catch(IOException){return new("not-found");}
            catch(UnauthorizedAccessException){return new("not-found");}
        }
    }

    private async Task RunAsync()
    {
        while(!_stop.IsCancellationRequested)
        {
            Manifest? job;
            CancellationTokenSource? cancel=null;
            lock(_lock)
            {
                Sweep();job=_jobs.Values.Where(j=>j.Status=="queued").OrderBy(j=>j.CreatedAt).ThenBy(j=>j.Id).FirstOrDefault();
                if(job is not null)
                {
                    job.Status="rendering";Persist(job);_running=job.Id;
                    _runningCancel=cancel=CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                }
            }
            if(job is null){try{await _signal.WaitAsync(TimeSpan.FromSeconds(1),_stop.Token);}catch(OperationCanceledException){}continue;}
            try{await RenderAsync(job,cancel!.Token);}
            catch(Exception e)
            {
                lock(_lock)
                {
                    if(job.Status=="rendering")
                    {
                        if(_stop.IsCancellationRequested)job.Status="queued";
                        else {job.Status="failed";job.ErrorCode=e is RenderingUnavailableException?"RENDERER_UNAVAILABLE":
                            e is StudyExportJobException failure?failure.Code:"EXPORT_FAILED";}
                        Persist(job);
                    }
                }
            }
            finally
            {
                lock(_lock)
                {
                    _running=null;_runningCancel=null;cancel?.Dispose();
                    if(job.Status is "cancelled" or "expired" or "failed")Cleanup(job);
                    else if(job.Status=="ready")TryPurge(Path.Combine(DirectoryFor(job.Id),"input"),true);
                }
            }
        }
    }

    private async Task RenderAsync(Manifest m,CancellationToken ct)
    {
        if(m.RendererIdentity!=_rendererIdentity)throw new StudyExportJobException("RENDERER_VERSION_CHANGED","排版工具版本已变化");
        var dir=DirectoryFor(m.Id);var input=Path.Combine(dir,"input","paper.json");
        RequireNoLinks(input);
        if(new FileInfo(input).Length>16*1024*1024)throw new IOException("Invalid staged source");
        var bytes=await File.ReadAllBytesAsync(input,ct);
        if(Hash(bytes)!=m.PaperHash)throw new IOException("Invalid staged source hash");

        var images=new Dictionary<string,string>(StringComparer.Ordinal);
        foreach(var image in m.Images)
        {
            var path=ImagePath(m,image);RequireNoLinks(path);
            if(new FileInfo(path).Length!=image.Bytes||FileHash(path)!=image.Sha256)throw new IOException("Invalid staged image");
            images.Add(image.Reference,path);
        }
        // One independent cache per frozen job; never delete or reuse an existing ordinary paper artifact.
        var cache=Path.Combine(dir,"render-cache");if(!TryPurge(cache,true))throw new IOException("Unsafe renderer cache");
        var options=new RenderingOptions{CacheDirectory=cache,RatexSvgPath=_options.RatexSvgPath,TypstPath=_options.TypstPath,
            UnicodeFontPath=_options.UnicodeFontPath,FontsDirectory=_options.FontsDirectory,TemplatesDirectory=_options.TemplatesDirectory,
            TimeoutSeconds=_options.TimeoutSeconds,TypstTimeoutSeconds=_options.TypstTimeoutSeconds,MaxConcurrency=1,
            BatchSize=_options.BatchSize,MaxSvgBytes=_options.MaxSvgBytes,MaxArtifactBytes=_options.MaxArtifactBytes};
        PaperArtifact artifact;
        if(m.Template=="fold-memorization")artifact=await StudyFoldRenderer.RenderAsync(options,_process,bytes,images,ct);
        else
        {
        var paper=JsonSerializer.Deserialize<PaperSource>(bytes,Json)??throw new IOException("Missing staged source");
        var formulas=new RatexFormulaRenderer(options,_process,new FileFormulaCache(options));
        var fingerprint=new PaperFingerprint();var builder=new PaperRenderModelBuilder();
        var renderer=new TypstPaperRenderer(options,_process,formulas,fingerprint,builder);
        var mode=m.Template=="review-book"?AnswerModes.Practice:AnswerModes.Student;
        var model=builder.Build(paper,mode,fingerprint.Compute(paper));
        if(!model.Images.ToHashSet(StringComparer.Ordinal).SetEquals(images.Keys))throw new IOException("Unresolved frozen media");
        artifact=await renderer.RenderAsync(m.Owner,paper,mode,ct,
            (_,reference,_)=>Task.FromResult(images.GetValueOrDefault(reference)));
        }
        if(artifact.PageCount<1||artifact.PageCount>MaxPages||artifact.PagePaths.Count!=artifact.PageCount)
            throw new StudyExportJobException("ARTIFACT_LIMIT","导出页面数量超限");
        var result=Path.Combine(dir,"result");if(!TryPurge(result,true))throw new IOException("Unsafe artifact directory");Directory.CreateDirectory(result);
        long total=0;
        Artifact Copy(string from,string name)
        {
            RequireNoLinks(from);
            var info=new FileInfo(from);if(info.Length<=0||(total+=info.Length)>_options.MaxArtifactBytes)
                throw new StudyExportJobException("ARTIFACT_LIMIT","导出文件过大");
            var dest=Path.Combine(result,name);File.Copy(from,dest,true);return new(FileHash(dest),info.Length);
        }
        var pdf=Copy(artifact.PdfPath,"paper.pdf");
        var pages=artifact.PagePaths.Select((p,i)=>Copy(p,$"page-{i+1:D4}.svg")).ToArray();
        lock(_lock)
        {
            Sweep();if(m.Status!="rendering")return;
            m.Pdf=pdf;m.Pages=pages;m.Status="ready";Persist(m);
        }
        TryPurge(cache,true);
    }

    private void Sweep()
    {
        var now=Now();
        foreach(var item in _jobs.Values.ToArray())
        {
            if(item.Status!="expired"&&now>=item.ExpiresAt)
            {
                item.Status="expired";item.Pages=[];item.Pdf=null;item.ErrorCode=null;Persist(item);
                if(_running==item.Id)_runningCancel?.Cancel();else Cleanup(item);
            }
            if(item.Status is "expired" or "failed" or "cancelled" && _running!=item.Id)Cleanup(item);
            if(item.Status=="expired"&&_running!=item.Id&&now-item.ExpiresAt>TimeSpan.FromDays(1).TotalMilliseconds
                &&TryPurge(DirectoryFor(item.Id),true))_jobs.Remove(item.Id);
        }
    }
    private void Cleanup(Manifest m)
    {
        var dir=DirectoryFor(m.Id);
        foreach(var name in new[]{"input","render-cache","result"})TryPurge(Path.Combine(dir,name),true);
    }
    private bool TryPurge(string directory,bool recursive)
    {
        if(!Directory.Exists(directory))return true;
        try
        {
            RequireNoLinks(directory);
            // Never traverse links or reparse points, even inside a host-controlled spool.
            foreach(var child in Directory.GetFileSystemEntries(directory))
            {
                RequireNoLinks(child);
                if(Directory.Exists(child)){if(!recursive||!TryPurge(child,true))return false;}
                else File.Delete(child);
            }
            Directory.Delete(directory,false);return true;
        }
        catch(IOException){return false;}
        catch(UnauthorizedAccessException){return false;}
    }
    public void Dispose()
    {
        lock(_lock){if(_disposed)return;_disposed=true;_stop.Cancel();_runningCancel?.Cancel();}
        try{_worker.GetAwaiter().GetResult();}finally{_signal.Dispose();_stop.Dispose();_lease.Dispose();}
    }
}
