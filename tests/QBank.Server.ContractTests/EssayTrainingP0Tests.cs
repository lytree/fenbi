using System.Buffers.Binary;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Storage;
using QBank.Server.Http;
using Xunit;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

/// <summary>P0 隔离试验：生产路由不开放此 API。真实 ASP.NET 收件、现有账号鉴权、独立私有目录、模拟本地模型。</summary>
public sealed class EssayTrainingP0Tests
{
    private const long Deadline = 1_800_000_000_000;
    private static C.Paper Sample() => new("qa-essay-paper", 1, 150,
        Enumerable.Range(1, 4).Select(i => new C.Material("m" + i, 1, "原创合成材料" + i, ["p1", "p2"])).ToArray(),
        [
            new("q1", 1, "summary", ["m1", "m3"], 0, 250, 2000, [new("p1", "采分要点", 2000)], ["合成参考"]),
            new("q2", 1, "countermeasure", ["m3", "m4"], 0, 300, 2000, [new("p1", "采分要点", 2000)], ["合成参考"]),
            new("q3", 1, "analysis", ["m2"], 0, 400, 2000, [new("p1", "采分要点", 2000)], ["合成参考"]),
            new("q4", 1, "essay", ["m1"], 800, 1200, 4000, [new("p1", "采分要点", 4000)], ["合成参考"]),
        ]);

    [Fact]
    public void Manual_configuration_and_strict_exam_rules_do_not_infer_old_questions()
    {
        var paper = Sample();
        Assert.Empty(C.Validate(paper));
        var invalid = paper.Questions[0] with { Kind = "", MaterialGids = ["missing"], Rubric = [], MaxWords = 0 };
        var issues = C.Validate(paper with { Questions = [invalid, .. paper.Questions.Skip(1)] });
        Assert.Equal(new[] { "kind", "materialGids", "wordLimit" }, issues.Select(x => x.Field));
        Assert.All(issues, x => Assert.Equal("q1", x.QuestionGid));
        // Optional references and scoring points independently accept absence and empty collections.
        foreach (var rubric in new C.Point[]?[] { null, [], paper.Questions[0].Rubric })
        foreach (var references in new string[]?[] { null, [], paper.Questions[0].ReferenceAnswers })
            Assert.Empty(C.Validate(paper with { Questions = [paper.Questions[0] with { Rubric = rubric, ReferenceAnswers = references }, ..paper.Questions.Skip(1)] }));
        Assert.Contains(C.Validate(paper with { Questions = [paper.Questions[0] with { Rubric = [new("p", "wrong score", 2001)] }, ..paper.Questions.Skip(1)] }), i => i.Field == "rubric");
        Assert.Contains(C.Validate(paper with { Questions = [paper.Questions[0] with { ReferenceAnswers = [" "] }, ..paper.Questions.Skip(1)] }), i => i.Field == "referenceAnswers");
        Assert.Empty(C.Validate(paper with { Questions = [paper.Questions[0] with { Rubric = [new("partial", "reference only", 1000)] }, ..paper.Questions.Skip(1)] }));
        Assert.Equal(new[] { "m1", "m3" }, C.DefaultGradeMaterials(paper, paper.Questions[0]));
        Assert.Equal(new[] { "m1", "m2", "m3", "m4" }, C.DefaultGradeMaterials(paper, paper.Questions[3]));
        Assert.Equal(new[] { "m1" }, paper.Questions[3].MaterialGids);
        Assert.Equal(5, C.CountWords("甲， A😀\r\n1\t"));
        Assert.True(C.CanReceive(C.Simulation, false, Deadline - 1, Deadline));
        Assert.False(C.CanReceive(C.Simulation, false, Deadline, Deadline));
        Assert.False(C.CanUseStudyTools(C.Simulation, false));
        Assert.True(C.CanUseStudyTools(C.Simulation, true));
        Assert.True(C.CanUseStudyTools(C.Practice, false));
        Assert.False(C.CanGrade(true, " ", 0));
        Assert.True(C.CanGrade(true, "", 3));
        Assert.False(C.CanGrade(false, "答案", 3));
    }

    [Fact]
    public void Fixed_vectors_match_server_policy()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName,"tools","contracts","essay-training-vectors.json"))) dir=dir.Parent;
        Assert.NotNull(dir);
        using var doc=JsonDocument.Parse(File.ReadAllText(Path.Combine(dir!.FullName,"tools","contracts","essay-training-vectors.json")));
        var root=doc.RootElement;
        Assert.Equal(C.SchemaVersion,root.GetProperty("schemaVersion").GetInt32());
        var paper=root.GetProperty("configuration").Deserialize<C.Paper>(JsonSerializerOptions.Web)!;
        Assert.Empty(C.Validate(paper));
        foreach(var v in root.GetProperty("wordCounts").EnumerateArray())
            Assert.Equal(v.GetProperty("expected").GetInt32(),C.CountWords(v.GetProperty("text").GetString()!));
        foreach(var v in root.GetProperty("receipt").EnumerateArray())
            Assert.Equal(v.GetProperty("expected").GetBoolean(),C.CanReceive(v.GetProperty("mode").GetString()!,v.GetProperty("submitted").GetBoolean(),v.GetProperty("now").GetInt64(),v.GetProperty("deadline").GetInt64()));
        foreach(var v in root.GetProperty("tools").EnumerateArray())
            Assert.Equal(v.GetProperty("expected").GetBoolean(),C.CanUseStudyTools(v.GetProperty("mode").GetString()!,v.GetProperty("submitted").GetBoolean()));
        foreach(var v in root.GetProperty("grade").EnumerateArray())
            Assert.Equal(v.GetProperty("expected").GetBoolean(),C.CanGrade(v.GetProperty("submitted").GetBoolean(),v.GetProperty("text").GetString(),v.GetProperty("frozenPageCount").GetInt32()));
        foreach(var v in root.GetProperty("materialDefaults").EnumerateArray())
            Assert.Equal(v.GetProperty("expected").EnumerateArray().Select(x=>x.GetString()),C.DefaultGradeMaterials(paper,paper.Questions.Single(q=>q.Gid==v.GetProperty("qid").GetString())));
    }
    [Fact]
    public void External_consent_is_bound_to_exact_payload_and_only_one_use_wins()
    {
        var binding = new EssayModelDispatchBinding("a","attempt","q4",1,2,"external-service","model-a",
            ["111","222","333"],["m1@1","m3@2"]);
        Assert.Null(EssayDispatchGrant.Approve(binding,false));
        var grant=EssayDispatchGrant.Approve(binding,true)!;
        Assert.False(grant.TryConsume(binding with {Owner="b"}));
        Assert.False(grant.TryConsume(binding with {AnswerRevision=2}));
        Assert.False(grant.TryConsume(binding with {RubricRevision=3}));
        Assert.False(grant.TryConsume(binding with {TargetService="other-service"}));
        Assert.False(grant.TryConsume(binding with {Model="model-b"}));
        Assert.False(grant.TryConsume(binding with {OrderedPageHashes=["222","111","333"]}));
        Assert.False(grant.TryConsume(binding with {OrderedMaterialRefs=["m1@1"]}));
        int successes=0;
        Parallel.For(0,20,_=>{if(grant.TryConsume(binding)) Interlocked.Increment(ref successes);});
        Assert.Equal(1,successes);
        Assert.False(grant.TryConsume(binding));
        Assert.True(EssayDispatchGrant.Approve(binding,true)!.TryConsume(binding));
    }

    // PNG writer for three original pages, valid IHDR/IDAT/IEND and independent hashes; not a real answer.
    private static byte[] Page(int number)
    {
        using var file = new MemoryStream();
        file.Write(new byte[] {137,80,78,71,13,10,26,10});
        void Chunk(string kind, byte[] payload)
        {
            var name = Encoding.ASCII.GetBytes(kind);
            Span<byte> size = stackalloc byte[4];
            BinaryPrimitives.WriteInt32BigEndian(size, payload.Length);
            file.Write(size); file.Write(name); file.Write(payload);
            uint crc = 0xffffffff;
            foreach(var value in name.Concat(payload))
            {
                crc ^= value;
                for(int bit=0;bit<8;bit++) crc=(crc&1)!=0?(crc>>1)^0xedb88320:crc>>1;
            }
            BinaryPrimitives.WriteUInt32BigEndian(size, ~crc); file.Write(size);
        }
        byte[] header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(0,4), 96);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4,4), 128);
        header[8]=8; header[9]=0;
        Chunk("IHDR", header);
        using var packed = new MemoryStream();
        using(var zip = new ZLibStream(packed, CompressionLevel.SmallestSize, true))
        {
            for(int y=0;y<128;y++)
            {
                byte[] line = new byte[97]; line[0]=0;
                for(int x=0;x<96;x++) line[x+1]=(byte)((x > 8 && x < 88 && y % (10+number)==0) ? 20 : 245);
                zip.Write(line);
            }
        }
        Chunk("IDAT", packed.ToArray()); Chunk("IEND", []);
        return file.ToArray();
    }

    public sealed record PageReceipt(string Id, string QuestionGid, int PageOrder, string Sha256, int Bytes, long ReceivedAt);
    public sealed record FrozenReceipt(string AttemptGid, long SubmittedAt, PageReceipt[] Pages);
    public sealed record MockSuggestion(int SuggestedCentipoints, bool AdvisoryOnly, string[] PageHashes);

    private sealed class ReceiptProbe(string owner, string root, string attempt, long deadline)
    {
        readonly object _gate = new();
        readonly Dictionary<string,(string Fingerprint,PageReceipt Receipt)> _requests = new(StringComparer.Ordinal);
        readonly Dictionary<(string,int),PageReceipt> _pages = new();
        FrozenReceipt? _frozen;
        public long Now = Deadline - 1_000;
        public int LocalModelCalls;
        public string[] LastModelPageHashes = [];
        public string Owner => owner;
        public string PathOf(string id) => Path.Combine(root,id + ".png");
        public string Root => root;

        public async Task<IResult> Receive(HttpRequest request, string qid, int order)
        {
            if (!Sample().Questions.Any(q=>q.Gid==qid) || order is < 0 or >= C.MaxAttemptPages)
                return Results.BadRequest();
            var key = request.Headers["Idempotency-Key"].ToString();
            if (string.IsNullOrWhiteSpace(key) || key.Length > 160
                || request.ContentType != "image/png") return Results.BadRequest();
            if (request.ContentLength > C.MaxPageBytes) return Results.StatusCode(413);
            var id=Guid.NewGuid().ToString("N");
            Directory.CreateDirectory(root);
            var stage=Path.Combine(root,id + ".upload");
            try
            {
                using var sha=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                int length=0;
                using(var file=new FileStream(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true))
                {
                    var buffer=new byte[65536]; int read;
                    while((read=await request.Body.ReadAsync(buffer, request.HttpContext.RequestAborted))>0)
                    {
                        length+=read;
                        if(length>C.MaxPageBytes) return Results.StatusCode(413);
                        sha.AppendData(buffer.AsSpan(0,read)); await file.WriteAsync(buffer.AsMemory(0,read),request.HttpContext.RequestAborted);
                    }
                }
                // P0 checks signature. Production S2 must add full image decode, dimensions and quotas.
                var signature=new byte[8];
                using(var f=File.OpenRead(stage))
                {
                    if(f.Read(signature)!=8 || !signature.SequenceEqual(new byte[]{137,80,78,71,13,10,26,10}))
                        return Results.BadRequest();
                }
                var hash=Convert.ToHexStringLower(sha.GetHashAndReset());
                var fingerprint=qid+":"+order+":"+hash;
                lock(_gate)
                {
                    if(_requests.TryGetValue(key,out var previous))
                        return previous.Fingerprint==fingerprint ? Results.Json(previous.Receipt) : Results.Conflict();
                    if(_pages.TryGetValue((qid,order),out var same))
                    {
                        if(same.Sha256!=hash) return Results.Conflict();
                        _requests.Add(key,(fingerprint,same)); return Results.Json(same);
                    }
                    if(!C.CanReceive(C.Simulation,_frozen!=null,Now,deadline))
                    {
                        Freeze(); return Results.Conflict(new {code="ANSWER_FROZEN"});
                    }
                    if(_pages.Count>=C.MaxAttemptPages || _pages.Values.Sum(p=>(long)p.Bytes)+length>C.MaxAttemptBytes)
                        return Results.StatusCode(413);
                    // Move before associating; both happen within the same in-process critical section in P0.
                    // S2 requires persistent DB transaction with verified staged-file promotion and recovery.
                    File.Move(stage,PathOf(id));
                    var receipt=new PageReceipt(id,qid,order,hash,length,Now);
                    _pages.Add((qid,order),receipt); _requests.Add(key,(fingerprint,receipt));
                    return Results.Json(receipt);
                }
            }
            finally { if(File.Exists(stage)) File.Delete(stage); }
        }

        private FrozenReceipt Freeze() => _frozen ??= new(attempt,Math.Min(Now,deadline),
            _pages.Values.OrderBy(p=>p.QuestionGid,StringComparer.Ordinal).ThenBy(p=>p.PageOrder).ToArray());
        public FrozenReceipt Submit() { lock(_gate) return Freeze(); }
        public PageReceipt? Read(string id) { lock(_gate) return _pages.Values.FirstOrDefault(p=>p.Id==id); }
        public IResult Grade(string qid)
        {
            lock(_gate)
            {
                if(_frozen is null) return Results.Conflict(new {code="ANSWER_NOT_FROZEN"});
                var pages=_frozen.Pages.Where(p=>p.QuestionGid==qid).OrderBy(p=>p.PageOrder).ToArray();
                if(!C.CanGrade(true,"",pages.Length)) return Results.UnprocessableEntity(new {code="AI_EMPTY_ANSWER"});
                // Test substitute for local multimodal input: verify all original ordered page bytes are read.
                LastModelPageHashes=pages.Select(p=>Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(PathOf(p.Id))))).ToArray();
                LocalModelCalls++;
                return Results.Json(new MockSuggestion(1400,true,LastModelPageHashes));
            }
        }
    }

    private static async Task<WebApplication> Launch(SqliteConnection sql, string publicRoot, ReceiptProbe probe)
    {
        var builder=WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        builder.Services.AddSingleton(new MediaStore(publicRoot));
        var app=builder.Build();
        app.MapFileReadEndpoints();
        var prefix="/qa/essay";
        app.MapPost(prefix+"/{question}/pages/{order:int}", async Task<IResult> (HttpRequest request,QBankDbContext db,string question,int order) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null ? Results.Unauthorized() : account.Id!=probe.Owner ? Results.NotFound()
                : await probe.Receive(request,question,order);
        });
        app.MapGet(prefix+"/assets/{id}", async Task<IResult> (HttpRequest request,HttpResponse response,QBankDbContext db,string id) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            if(account is null) return Results.Unauthorized();
            if(account.Id!=probe.Owner || probe.Read(id) is null) return Results.NotFound();
            response.Headers.CacheControl="private, no-store";
            response.Headers["X-Content-Type-Options"]="nosniff";
            return Results.File(probe.PathOf(id),"image/png");
        });
        app.MapPost(prefix+"/submit", async Task<IResult> (HttpRequest request,QBankDbContext db) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null ? Results.Unauthorized() : account.Id!=probe.Owner ? Results.NotFound() : Results.Json(probe.Submit());
        });
        app.MapPost(prefix+"/grade/{question}", async Task<IResult> (HttpRequest request,QBankDbContext db,string question) =>
        {
            var account=await Api.Auth(request,db,Api.Now());
            return account is null ? Results.Unauthorized() : account.Id!=probe.Owner ? Results.NotFound() : probe.Grade(question);
        });
        await app.StartAsync();
        return app;
    }
    private static async Task<(string Owner,string Other)> Seed(WebApplication app)
    {
        using var scope=app.Services.CreateScope();
        var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id="owner",Identifier="essay-owner"},new Account{Id="other",Identifier="essay-other"});
        await db.SaveChangesAsync();
        return ((await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken,
            (await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken);
    }
    private static async Task<HttpResponseMessage> Upload(HttpClient c,int page,byte[] bytes,string key,string qid="q4")
    {
        using var req=new HttpRequestMessage(HttpMethod.Post,$"/qa/essay/{qid}/pages/{page}"){Content=new ByteArrayContent(bytes)};
        req.Content.Headers.ContentType=new("image/png");
        req.Headers.Add("Idempotency-Key",key);
        return await c.SendAsync(req);
    }
    private static async Task<PageReceipt> Accepted(HttpClient c,int page,byte[] bytes,string key)
    {
        using var response=await Upload(c,page,bytes,key);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<PageReceipt>())!;
    }
    private static async Task<FrozenReceipt> Submit(HttpClient c)
    {
        using var response=await c.PostAsync("/qa/essay/submit",null);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<FrozenReceipt>())!;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Private_http_pages_freeze_at_deadline_and_only_frozen_originals_reach_mock_model(bool thirdBeforeDeadline)
    {
        var root=Path.Combine(Path.GetTempPath(),"Fenbi-Essay-P0-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var probe=new ReceiptProbe("owner",Path.Combine(root,"private-answer-assets"),"qa-attempt",Deadline);
            await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
            await sql.OpenAsync();
            await using var app=await Launch(sql,Path.Combine(root,"public-media"),probe);
            var (token,otherToken)=await Seed(app);
            using var owner=app.GetTestClient(); using var other=app.GetTestClient(); using var anonymous=app.GetTestClient();
            owner.DefaultRequestHeaders.Authorization=new("Bearer",token);
            other.DefaultRequestHeaders.Authorization=new("Bearer",otherToken);
            var page1=Page(1);var page2=Page(2);var page3=Page(3);
            Assert.Equal(HttpStatusCode.Unauthorized,(await Upload(anonymous,0,page1,"anon")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await Upload(other,0,page1,"other")).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest,(await Upload(owner,0,page1,"wrong-question","unknown")).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest,(await Upload(owner,0,[1,2,3],"invalid-image")).StatusCode);
            var p2=await Accepted(owner,1,page2,"second-received-first");
            var p1=await Accepted(owner,0,page1,"first");
            Assert.Equal(p1,await Accepted(owner,0,page1,"first"));
            Assert.Equal(p1,await Accepted(owner,0,page1,"same-content-new-key"));
            Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,0,page2,"first")).StatusCode);
            var privateUrl="/qa/essay/assets/"+p1.Id;
            Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(privateUrl)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(privateUrl)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await anonymous.GetAsync("/v1/files/"+p1.Id)).StatusCode);
            using(var response=await owner.GetAsync(privateUrl))
            {
                response.EnsureSuccessStatusCode(); Assert.True(response.Headers.CacheControl!.NoStore);
                Assert.Equal(page1,await response.Content.ReadAsByteArrayAsync());
            }
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsync("/qa/essay/grade/q4",null)).StatusCode);
            Assert.Equal(0,probe.LocalModelCalls);
            if(thirdBeforeDeadline)
            {
                probe.Now=Deadline-1;
                await Accepted(owner,2,page3,"third");
            }
            probe.Now=Deadline;
            if(!thirdBeforeDeadline)
                Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,2,page3,"third")).StatusCode);
            var frozen=await Submit(owner);
            Assert.Equal(Deadline,frozen.SubmittedAt);
            Assert.Equal(thirdBeforeDeadline?3:2,frozen.Pages.Length);
            Assert.Equal(p1,frozen.Pages[0]);Assert.Equal(p2,frozen.Pages[1]);
            Assert.Equal(p1,await Accepted(owner,0,page1,"first")); // lost response recovery after freeze
            Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,3,page3,"late")).StatusCode);
            Assert.Equal(frozen.Pages,(await Submit(owner)).Pages);
            Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PostAsync("/qa/essay/grade/q1",null)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsync("/qa/essay/grade/q4",null)).StatusCode);
            using var grade=await owner.PostAsync("/qa/essay/grade/q4",null);
            grade.EnsureSuccessStatusCode();
            var suggestion=(await grade.Content.ReadFromJsonAsync<MockSuggestion>())!;
            Assert.True(suggestion.AdvisoryOnly);Assert.Equal(1400,suggestion.SuggestedCentipoints);
            Assert.Equal(frozen.Pages.Select(x=>x.Sha256),suggestion.PageHashes);
            Assert.Equal(1,probe.LocalModelCalls);
            Assert.Equal(thirdBeforeDeadline?3:2,Directory.GetFiles(probe.Root).Length);
            Assert.Empty(Directory.GetFiles(Path.Combine(root,"public-media")));
            using var scope=app.Services.CreateScope();
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(0,await db.MediaFiles.CountAsync()); Assert.Equal(0,await db.Records.CountAsync());
        }
        finally { if(Directory.Exists(root)) Directory.Delete(root,true); }
    }
}
