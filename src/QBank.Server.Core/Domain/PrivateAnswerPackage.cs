using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

public sealed record PrivateAnswerArchive(int SchemaVersion,string ArchiveType,string AccountId,string RecordGid,
    string QuestionGid,PrivateAnswerManifest Frozen);
public sealed record PrivateAnswerArchivePreview(string PackageSha256,string RecordGid,string QuestionGid,
    int ExpectedPages,int[] MissingPages,int PageCount,long TotalBytes,int RestorablePages,int ExistingPages);

/// <summary>
/// Offline private package restores only bytes against independently trusted frozen commitments.
/// A package is not evidence of a historical submission, a migration of the account, or a grade update.
/// </summary>
public static class PrivateAnswerPackage
{
    public const string ArchiveType="fenbi-private-answer-pages";
    public const int SchemaVersion=1;
    public const int MaxManifestBytes=64*1024;
    public const long MaxArchiveBytes=PrivateAnswerPages.MaxBytesPerAttempt+1024*1024;
    private static readonly JsonSerializerOptions Json=new(JsonSerializerOptions.Web)
    {
        UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,
        MaxDepth=16
    };
    private static PrivatePageException Invalid()=>new(400,"PRIVATE_PACKAGE_INVALID","无效或超过限制的私有原稿交换包");
    private static PrivatePageException Conflict()=>new(409,"PRIVATE_PACKAGE_BINDING_CONFLICT","历史答卷、冻结原稿承诺或已有原稿不匹配；未进行恢复");
    private static string EntryName(int order)=>$"pages/{order:D2}.bin";
    public sealed record Parsed(PrivateAnswerArchive Manifest,IReadOnlyList<PrivateAnswerPageContent> Pages,string Sha256);

    public static async Task<byte[]> ExportAsync(QBankDbContext db,string owner,string recordGid,string questionGid,CancellationToken ct)
    {
        var frozen=await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,recordGid,questionGid,ct);
        if(frozen is null||frozen.Pages.Count==0)throw Conflict();
        var content=await PrivateAnswerPages.LoadFrozenContentAsync(db,owner,recordGid,questionGid,frozen,ct)??throw Conflict();
        var manifest=JsonSerializer.SerializeToUtf8Bytes(new PrivateAnswerArchive(SchemaVersion,ArchiveType,owner,recordGid,questionGid,frozen),Json);
        return await CreateAsync(manifest,content,ct);
    }

    internal static async Task<byte[]> CreateAsync(byte[] manifest,IReadOnlyList<PrivateAnswerPageContent> content,CancellationToken ct)
    {
        using var output=new MemoryStream();
        using(var zip=new ZipArchive(output,ZipArchiveMode.Create,true))
        {
            if(manifest.Length>MaxManifestBytes)throw Invalid();
            await Write(zip,"manifest.json",manifest,ct);
            foreach(var page in content)await Write(zip,EntryName(page.Metadata.Order),page.Bytes,ct);
        }
        if(output.Length>MaxArchiveBytes)throw Invalid();
        return output.ToArray();
    }

    private static async Task Write(ZipArchive zip,string name,byte[] data,CancellationToken ct)
    {
        var entry=zip.CreateEntry(name,CompressionLevel.NoCompression);
        // Deterministic output contains no local filenames or workstation clock.
        entry.LastWriteTime=new DateTimeOffset(1980,1,1,0,0,0,TimeSpan.Zero);
        using var stream=entry.Open();
        await stream.WriteAsync(data,ct);
    }

    // Limit central directory count before ZipArchive parses the file, disallow comments, spanned and ZIP64 archives.
    private static int StrictEntryCount(byte[] bytes)
    {
        if(bytes.Length<22||bytes.LongLength>MaxArchiveBytes)throw Invalid();
        var e=bytes.AsSpan(bytes.Length-22);
        if(BinaryPrimitives.ReadUInt32LittleEndian(e)!=0x06054b50||
           BinaryPrimitives.ReadUInt16LittleEndian(e[4..])!=0||
           BinaryPrimitives.ReadUInt16LittleEndian(e[6..])!=0||
           BinaryPrimitives.ReadUInt16LittleEndian(e[20..])!=0)throw Invalid();
        var count=BinaryPrimitives.ReadUInt16LittleEndian(e[10..]);
        if(count is <2 or >PrivateAnswerPages.MaxPagesPerAttempt+1||
           BinaryPrimitives.ReadUInt16LittleEndian(e[8..])!=count)throw Invalid();
        var size=BinaryPrimitives.ReadUInt32LittleEndian(e[12..]);
        var offset=BinaryPrimitives.ReadUInt32LittleEndian(e[16..]);
        if((long)size+offset!=bytes.Length-22||size>64*1024||offset==0)throw Invalid();
        // Do not trust the EOCD count alone: walk every actual central entry and require stored/unencrypted data.
        long cursor=offset,expectedLocalOffset=0;
        for(var i=0;i<count;i++)
        {
            if(cursor+46>bytes.Length-22)throw Invalid();
            var c=bytes.AsSpan((int)cursor,46);
            var flags=BinaryPrimitives.ReadUInt16LittleEndian(c[8..]);
            var compression=BinaryPrimitives.ReadUInt16LittleEndian(c[10..]);
            var compressed=BinaryPrimitives.ReadUInt32LittleEndian(c[20..]);
            var uncompressed=BinaryPrimitives.ReadUInt32LittleEndian(c[24..]);
            if(BinaryPrimitives.ReadUInt32LittleEndian(c)!=0x02014b50||
               (flags&1)!=0||compression!=0||compressed!=uncompressed||
               uncompressed>PrivateAnswerImage.MaximumBytes||
               BinaryPrimitives.ReadUInt16LittleEndian(c[34..])!=0)throw Invalid();
            var nameLength=BinaryPrimitives.ReadUInt16LittleEndian(c[28..]);
            var extraLength=BinaryPrimitives.ReadUInt16LittleEndian(c[30..]);
            var commentLength=BinaryPrimitives.ReadUInt16LittleEndian(c[32..]);
            var localOffset=BinaryPrimitives.ReadUInt32LittleEndian(c[42..]);
            // Canonical seekable v1 ZIP: stored, no data descriptors, no hidden entries, no local-name aliases.
            if(nameLength is <1 or >32||extraLength!=0||commentLength!=0||(flags&~0x0800)!=0||
                cursor+46+nameLength>bytes.Length-22||localOffset!=expectedLocalOffset||localOffset+30L>offset)throw Invalid();
            var local=bytes.AsSpan((int)localOffset,30);
            if(BinaryPrimitives.ReadUInt32LittleEndian(local)!=0x04034b50||
               BinaryPrimitives.ReadUInt16LittleEndian(local[6..])!=flags||
               BinaryPrimitives.ReadUInt16LittleEndian(local[8..])!=0||
               BinaryPrimitives.ReadUInt32LittleEndian(local[14..])!=BinaryPrimitives.ReadUInt32LittleEndian(c[16..])||
               BinaryPrimitives.ReadUInt32LittleEndian(local[18..])!=compressed||
               BinaryPrimitives.ReadUInt32LittleEndian(local[22..])!=uncompressed||
               BinaryPrimitives.ReadUInt16LittleEndian(local[26..])!=nameLength||
               BinaryPrimitives.ReadUInt16LittleEndian(local[28..])!=0||
               localOffset+30L+nameLength+uncompressed>offset||
               !bytes.AsSpan((int)localOffset+30,nameLength).SequenceEqual(bytes.AsSpan((int)cursor+46,nameLength)))throw Invalid();
            expectedLocalOffset=localOffset+30L+nameLength+uncompressed;
            cursor+=46+nameLength;
        }
        if(cursor!=bytes.Length-22||expectedLocalOffset!=offset)throw Invalid();
        return count;
    }

    public static Task<Parsed> ParseAsync(byte[] bytes,string owner,CancellationToken ct)=>ParseAsync(bytes,manifest=>
    {
        var archive=JsonSerializer.Deserialize<PrivateAnswerArchive>(manifest,Json)??throw Invalid();
        if(archive.AccountId!=owner)throw new PrivatePageException(403,"PRIVATE_PACKAGE_ACCOUNT_MISMATCH","交换包不属于当前账号");
        return archive;
    },ct);

    internal static async Task<Parsed> ParseAsync(byte[] bytes,Func<byte[],PrivateAnswerArchive> authenticate,CancellationToken ct)
    {
        var count=StrictEntryCount(bytes);
        try
        {
            using var input=new MemoryStream(bytes,false);
            using var zip=new ZipArchive(input,ZipArchiveMode.Read,false);
            if(zip.Entries.Count!=count||zip.Entries.Select(e=>e.FullName).Distinct(StringComparer.Ordinal).Count()!=count)throw Invalid();
            var manifestEntry=zip.GetEntry("manifest.json")??throw Invalid();
            var manifestBytes=await Read(manifestEntry,MaxManifestBytes,ct);
            using(var document=JsonDocument.Parse(manifestBytes,new(){MaxDepth=16}))
                CheckUniqueProperties(document.RootElement);
            var archive=authenticate(manifestBytes);
            if(archive.SchemaVersion!=SchemaVersion||archive.ArchiveType!=ArchiveType||!ValidId(archive.RecordGid)||!ValidId(archive.QuestionGid))throw Invalid();
            var m=archive.Frozen;
            if(m is null||m.Revision<=0||m.FrozenAt<=0||m.FrozenAnswerRev<=0||!ValidHash(m.AnswerFingerprint)||!ValidHash(m.QuestionFingerprint)||
               m.ExpectedPages is <1 or >PrivateAnswerPages.MaxPagesPerAttempt||m.Pages is null||m.MissingPages is null||
               m.Pages.Count==0||m.Pages.Count>m.ExpectedPages||m.Pages.Count+1!=count||
               m.Pages.Any(p=>p is null||!PrivateAnswerPages.IsPageId(p.PageId)||p.Order<1||p.Order>m.ExpectedPages||
                   !ValidHash(p.Sha256)||p.ByteLength is <1 or >PrivateAnswerImage.MaximumBytes||
                   p.ContentType is not ("image/png" or "image/jpeg")||p.ReceivedAt<=0||p.ReceivedAt>m.FrozenAt)||
               m.Pages.Select(p=>p.PageId).Distinct(StringComparer.Ordinal).Count()!=m.Pages.Count||
               !m.Pages.Select(p=>p.Order).SequenceEqual(m.Pages.Select(p=>p.Order).Distinct().Order())||
               !m.MissingPages.SequenceEqual(Enumerable.Range(1,m.ExpectedPages).Except(m.Pages.Select(p=>p.Order)))||
               m.Pages.Sum(p=>p.ByteLength)>PrivateAnswerPages.MaxBytesPerAttempt)throw Invalid();
            var result=new List<PrivateAnswerPageContent>();
            foreach(var page in m.Pages)
            {
                var entry=zip.GetEntry(EntryName(page.Order))??throw Invalid();
                if(entry.Length!=page.ByteLength)throw Invalid();
                var raw=await Read(entry,PrivateAnswerImage.MaximumBytes,ct);
                if(PrivateAnswerPages.Fingerprint(raw)!=page.Sha256||!await PrivateAnswerImage.ValidateAsync(raw,page.ContentType,ct))throw Invalid();
                result.Add(new(page,raw));
            }
            // No unknown entry can exist: exact canonical names account for count.
            return new(archive,result,PrivateAnswerPages.Fingerprint(bytes));
        }
        catch(InvalidDataException){throw Invalid();}
        catch(JsonException){throw Invalid();}
        catch(NotSupportedException){throw Invalid();}
        catch(OverflowException){throw Invalid();}
    }

    internal static bool ValidId(string? id)=>id is {Length:>0 and <=160}&&id.All(c=>!char.IsControl(c));
    internal static bool ValidHash(string? value)=>value is {Length:64}&&value.All(char.IsAsciiHexDigitLower);
    internal static void CheckUniqueProperties(JsonElement node)
    {
        if(node.ValueKind==JsonValueKind.Array){foreach(var child in node.EnumerateArray())CheckUniqueProperties(child);return;}
        if(node.ValueKind!=JsonValueKind.Object)return;
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var p in node.EnumerateObject()){if(!names.Add(p.Name))throw Invalid();CheckUniqueProperties(p.Value);}
    }
    private static async Task<byte[]> Read(ZipArchiveEntry entry,int cap,CancellationToken ct)
    {
        if(entry.Length is <1||entry.Length>cap||entry.CompressedLength!=entry.Length)throw Invalid();
        using var stream=entry.Open();
        var result=new byte[(int)entry.Length];
        await stream.ReadExactlyAsync(result,ct);
        if(stream.ReadByte()!=-1)throw Invalid();
        return result;
    }

    /// <summary>Caller holds owner transaction lock. No rows, records, scores or frozen metadata are created.</summary>
    public static async Task<PrivateAnswerArchivePreview> RestoreAsync(QBankDbContext db,string owner,Parsed parsed,bool commit,CancellationToken ct)
    {
        var a=parsed.Manifest;
        if(a.AccountId!=owner)throw Conflict();
        var current=await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,a.RecordGid,a.QuestionGid,ct);
        var expected=a.Frozen;
        if(current is null||current.Revision!=expected.Revision||current.ExpectedPages!=expected.ExpectedPages||
            current.FrozenAt!=expected.FrozenAt||current.FrozenAnswerRev!=expected.FrozenAnswerRev||
            current.AnswerFingerprint!=expected.AnswerFingerprint||current.QuestionFingerprint!=expected.QuestionFingerprint||
            !current.Pages.SequenceEqual(expected.Pages)||!current.MissingPages.SequenceEqual(expected.MissingPages))throw Conflict();
        var totalAttempt= db.PrivateAnswerPages.AsNoTracking().Where(p=>p.AccountId==owner&&p.RecordGid==a.RecordGid&&p.RemovedAt==0);
        var totalOwner=db.PrivateAnswerPages.AsNoTracking().Where(p=>p.AccountId==owner&&p.RemovedAt==0);
        // Immutable pledged metadata is already counted, so restoration creates no new quota allocation.
        if(await totalAttempt.CountAsync(ct)>PrivateAnswerPages.MaxPagesPerAttempt||
            (await totalAttempt.SumAsync(p=>(long?)p.ByteLength,ct)??0)>PrivateAnswerPages.MaxBytesPerAttempt||
            (await totalOwner.SumAsync(p=>(long?)p.ByteLength,ct)??0)>PrivateAnswerPages.MaxBytesPerOwner)throw Conflict();
        int restorable=0,existing=0;
        foreach(var page in parsed.Pages)
        {
            var row=await db.PrivateAnswerPages.SingleOrDefaultAsync(p=>p.AccountId==owner&&p.RecordGid==a.RecordGid&&
                p.QuestionGid==a.QuestionGid&&p.PageId==page.Metadata.PageId&&p.RemovedAt==0,ct)??throw Conflict();
            if(row.Original.Length==0)
            {
                restorable++;
                if(commit)row.Original=page.Bytes;
            }
            else
            {
                if(!row.Original.AsSpan().SequenceEqual(page.Bytes))throw Conflict();
                existing++;
            }
        }
        if(commit)await db.SaveChangesAsync(ct);
        return new(parsed.Sha256,a.RecordGid,a.QuestionGid,expected.ExpectedPages,expected.MissingPages,expected.Pages.Count,
            expected.Pages.Sum(p=>p.ByteLength),restorable,existing);
    }
}
