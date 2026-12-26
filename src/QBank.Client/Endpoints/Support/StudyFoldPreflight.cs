using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QBank.Rendering;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Support;

public sealed record StudyFoldReference(string Source,string GroupGid,long ContentRev,string ContentHash,string WordId);
public sealed record StudyFoldBlock(string Type,string? Text=null,string? Path=null,string? Id=null);
public sealed record StudyFoldRow(StudyFoldBlock[] Left,StudyFoldBlock[] Right);
public sealed record StudyFoldDocument(string Title,StudyFoldRow[] Rows);
public sealed record StudyFoldFrozen(StudyFoldDocument? Document,IReadOnlyList<FrozenStudyImage> Images,IReadOnlyList<StudyExportIssue> Issues)
{
    public bool Ready=>Document is not null&&Issues.Count==0;
}

public static partial class StudyFoldPreflight
{
    public const string TemplateVersion="study-fold-v1";
    private const long MaxImage=25L*1024*1024;
    private const long MaxTotal=100L*1024*1024;
    public static bool Valid(StudyFoldReference? r)=>r is not null&&r.Source is "legacy" or "workspace"&&
        Guid.TryParseExact(r.GroupGid,"D",out _)&&Guid.TryParseExact(r.WordId,"D",out _)&&r.ContentRev>=0&&
        r.ContentHash is {Length:64}&&r.ContentHash.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f');
    [GeneratedRegex(@"!\[[^\]]*\]\((?:<)?([^)\s>]+)(?:>)?(?:\s+[""'][^""']*[""'])?\)",RegexOptions.CultureInvariant)]
    private static partial Regex MarkdownImage();
    public static async Task<StudyFoldFrozen> FreezeAsync(QBankDbContext db,MediaStore media,string owner,
        IReadOnlyList<StudyFoldReference> refs,CancellationToken ct)
    {
        if(refs.Count is <1 or >1000||refs.Any(r=>!Valid(r)))return new(null,[],[new(-1,"VALIDATION_FAILED")]);
        var key=await StudyContrastKeyStore.LoadAsync(db,ct);
        // Reuse the authorized same-source catalog projection and its transactional cursor check;
        // clients submit only references, never arbitrary words or old snapshot payloads.
        var catalog=await StudyContrastGroups.ReadLearningAsync(db,StudyContrastProof.SpaceId(key),owner,ct);
        if(catalog.Status!="ready")return new(null,[],[new(-1,catalog.Status=="stale"?"REVISION_CHANGED":"REFERENCE_UNAVAILABLE")]);
        var groups=catalog.Groups.Select(g=>g.Group).ToDictionary(g=>g.GroupGid,StringComparer.Ordinal);
        var rows=new List<StudyFoldRow>();var issues=new List<StudyExportIssue>();
        var images=new Dictionary<string,FrozenStudyImage>(StringComparer.Ordinal);long total=0;
        foreach(var (r,index) in refs.Select((r,i)=>(r,i)))
        {
            if(catalog.Source!=r.Source||!groups.TryGetValue(r.GroupGid,out var group))
            {issues.Add(new(index,"REFERENCE_UNAVAILABLE"));continue;}
            if(group.ContentRev!=r.ContentRev||group.ContentHash!=r.ContentHash)
            {issues.Add(new(index,"REVISION_CHANGED"));continue;}
            var member=group.Members.SingleOrDefault(m=>m.WordId==r.WordId);
            if(member is null){issues.Add(new(index,"REFERENCE_UNAVAILABLE"));continue;}
            var left=await Blocks(member.Word);
            var right=await Blocks(string.Join("\n\n",new[]{member.Meaning,
                string.IsNullOrWhiteSpace(member.Comparison)?"":"辨析："+member.Comparison,
                string.IsNullOrWhiteSpace(member.Collocation)?"":"搭配："+member.Collocation,
                string.IsNullOrWhiteSpace(member.Example)?"":"例句："+member.Example}.Where(v=>v.Length>0)));
            if(left is null||right is null){issues.Add(new(index,"MEDIA_UNAVAILABLE"));continue;}
            rows.Add(new(left,right));
        }
        return issues.Count>0?new(null,[],issues):new(new("词组折页背诵",rows.ToArray()),images.Values.ToArray(),[]);

        async Task<StudyFoldBlock[]?> Blocks(string text)
        {
            var blocks=new List<StudyFoldBlock>();var cursor=0;
            foreach(Match match in MarkdownImage().Matches(text))
            {
                var part=text[cursor..match.Index];
                // Malformed macros or HTML images are not silently treated as present media.
                if(Unsupported(part))return null;
                if(part.Length>0)blocks.Add(new("text",part));
                var reference=match.Groups[1].Value;
                if(!images.TryGetValue(reference,out var image))
                {
                    image=await ReadImage(db,media,owner,reference,MaxTotal-total,ct);
                    if(image is null)return null;
                    images.Add(reference,image);total+=image.Bytes.LongLength;
                }
                var extension=StudyExportSpool.ImageExtension(image);
                if(extension is null or ".gif")return null;
                blocks.Add(new("image",Path:"assets/"+image.Sha256+extension,Id:image.Sha256));
                cursor=match.Index+match.Length;
            }
            var remainder=text[cursor..];if(Unsupported(remainder))return null;
            if(remainder.Length>0)blocks.Add(new("text",remainder));
            return blocks.ToArray();
        }
    }
    private static bool Unsupported(string text)=>text.Contains("![",StringComparison.Ordinal)||
        text.Contains("<img",StringComparison.OrdinalIgnoreCase);
    private static async Task<FrozenStudyImage?> ReadImage(QBankDbContext db,MediaStore media,string owner,
        string reference,long remaining,CancellationToken ct)
    {
        var id=reference.StartsWith("/v1/files/",StringComparison.Ordinal)?reference[10..]:
            reference.StartsWith("media://",StringComparison.Ordinal)?reference[8..]:"";
        if(id.Length is <1 or >128||!id.All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_'))return null;
        var row=await db.MediaFiles.AsNoTracking().SingleOrDefaultAsync(r=>r.Id==id&&r.AccountId==owner,ct);
        if(row is null||row.Bytes<=0||row.Bytes>MaxImage||row.Bytes>remaining||row.Sha256 is not {Length:64})return null;
        try
        {
            var root=Path.GetFullPath(media.Root).TrimEnd(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar);
            var file=Path.GetFullPath(media.Resolve(row.StoragePath));
            var cmp=OperatingSystem.IsWindows()?StringComparison.OrdinalIgnoreCase:StringComparison.Ordinal;
            if(!file.StartsWith(root+Path.DirectorySeparatorChar,cmp)||!File.Exists(file)||new FileInfo(file).Length!=row.Bytes)return null;
            for(var p=file;;p=Path.GetDirectoryName(p)??throw new IOException())
            {
                if((File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)return null;
                if(p.Equals(root,cmp))break;
            }
            var bytes=await File.ReadAllBytesAsync(file,ct);
            var hash=Convert.ToHexStringLower(SHA256.HashData(bytes));
            if(bytes.LongLength!=row.Bytes||!string.Equals(row.Sha256,hash,StringComparison.OrdinalIgnoreCase))return null;
            var image=new FrozenStudyImage(reference,hash,row.ContentType,bytes);
            return StudyExportSpool.ImageExtension(image) is null or ".gif"?null:image;
        }
        catch(IOException){return null;}catch(UnauthorizedAccessException){return null;}
    }
}
