using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Rendering;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Storage;

namespace QBank.Server.Endpoints.Support;

/// <summary>Independent M6 historical selection preflight. No registered endpoint, file write or job creation.
/// Every caller must authenticate owner before invocation. Failed preflight returns only indexed generic issues.</summary>
public sealed record StudyExportReference(string RecordGid,int RecordRev,int Position,string QuestionGid,
    int ContentRev,string SnapshotFingerprint,bool UseCurrentIfMissing=false);
public sealed record StudyExportIssue(int Index,string Code);
public sealed record FrozenStudyImage(string Reference,string Sha256,string ContentType,byte[] Bytes);
public sealed record StudyExportPreflightResult(PaperSource? Paper,IReadOnlyList<FrozenStudyImage> Images,IReadOnlyList<StudyExportIssue> Issues)
{
    public bool Ready => Paper is not null && Issues.Count==0;
}

public static class StudyExportPreflight
{
    const long MaxImageBytes=25L*1024*1024;
    const long MaxAllBytes=100L*1024*1024;
    static bool Hash(string? s)=>s is {Length:64}&&s.All(Uri.IsHexDigit);
    static bool EqualHash(string a,string b)=>string.Equals(a,b,StringComparison.OrdinalIgnoreCase);

    public static async Task<StudyExportPreflightResult> FreezeHistoricalAsync(QBankDbContext db,MediaStore store,
        string owner,IReadOnlyList<StudyExportReference> references,bool includeReview,CancellationToken ct=default)
    {
        if(string.IsNullOrWhiteSpace(owner)||references.Count is <1 or >1000)
            return new(null,[],[new(-1,"VALIDATION_FAILED")]);
        var issues=new List<StudyExportIssue>();
        var source=new List<StudyExportQuestion>();
        var images=new Dictionary<string,FrozenStudyImage>(StringComparer.Ordinal);
        var seen=new HashSet<(string,int)>();
        long totalBytes=0;
        // Owner-filter before retrieving snapshots; a foreign/nonexistent parent is indistinguishable.
        var gids=references.Where(r=>!string.IsNullOrWhiteSpace(r.RecordGid)).Select(r=>r.RecordGid).Distinct().ToArray();
        var parents=(await db.Records.AsNoTracking().Where(r=>r.AccountId==owner&&r.Status=="done"&&gids.Contains(r.Gid))
            .ToListAsync(ct)).ToDictionary(r=>r.Gid,StringComparer.Ordinal);
        var owned=parents.Keys.ToArray();
        var snapshots=(await db.RecordQuestionSnapshots.AsNoTracking().Where(s=>owned.Contains(s.RecordGid))
            .ToListAsync(ct)).ToLookup(s=>(s.RecordGid,s.QuestionGid,s.Position));
        for(int index=0;index<references.Count;index++)
        {
            ct.ThrowIfCancellationRequested();
            var r=references[index];
            void Issue(string code)=>issues.Add(new(index,code));
            if(string.IsNullOrWhiteSpace(r.RecordGid)||r.RecordRev<1||r.Position<0||r.Position>=10000||
                string.IsNullOrWhiteSpace(r.QuestionGid)||r.ContentRev<0||!Hash(r.SnapshotFingerprint)||!seen.Add((r.RecordGid,r.Position)))
            {Issue("VALIDATION_FAILED");continue;}
            if(!parents.TryGetValue(r.RecordGid,out var parent)){Issue("REFERENCE_UNAVAILABLE");continue;}
            if(parent.Rev!=r.RecordRev){Issue("REVISION_CHANGED");continue;}
            var saved=snapshots[(r.RecordGid,r.QuestionGid,r.Position)].SingleOrDefault();
            Question question;
            int contentRev;
            string fingerprint;
            try
            {
                if(saved is not null)
                {
                    if(saved.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion||!Hash(saved.ContentFingerprint))
                    {Issue("SNAPSHOT_UNAVAILABLE");continue;}
                    using var json=JsonDocument.Parse(saved.ContentJson);
                    if(json.RootElement.ValueKind!=JsonValueKind.Object||Api.Text(json.RootElement,"stem").Length==0)
                    {Issue("SNAPSHOT_UNAVAILABLE");continue;}
                    fingerprint=saved.ContentFingerprint;contentRev=saved.SourceQuestionRev;
                    question=new Question{Gid=r.QuestionGid,Position=r.Position};
                    ContentStore.FillQuestion(question,json.RootElement,0);
                }
                else
                {
                    // A missing historical occurrence cannot be silently filled from the current question.
                    if(!r.UseCurrentIfMissing){Issue("SNAPSHOT_UNAVAILABLE");continue;}
                    if(!await HasOccurrence(db,parent,r,ct)){Issue("REFERENCE_UNAVAILABLE");continue;}
                    var current=await ContentStore.LoadQuestionAsync(db,owner,r.QuestionGid);
                    if(current is null||current.Disabled!=0){Issue("REFERENCE_UNAVAILABLE");continue;}
                    question=current;contentRev=current.Rev;fingerprint=LessonScripts.QuestionFingerprint(current);
                }
            }
            catch(JsonException){Issue("SNAPSHOT_UNAVAILABLE");continue;}
            if(contentRev!=r.ContentRev||!EqualHash(fingerprint,r.SnapshotFingerprint))
            {Issue("REVISION_CHANGED");continue;}
            // Restrict resource resolution to owner data. Snapshot projection below separately enforces
            // the field whitelist and unsupported image syntax. Images are frozen as verified bytes now.
            var fields=new List<string>{question.Stem,question.Material};
            try
            {
                using var opt=JsonDocument.Parse(string.IsNullOrWhiteSpace(question.OptionsJson)?"[]":question.OptionsJson);
                if(opt.RootElement.ValueKind!=JsonValueKind.Array){Issue("SNAPSHOT_UNAVAILABLE");continue;}
                foreach(var option in opt.RootElement.EnumerateArray())
                {
                    if(option.ValueKind==JsonValueKind.String)fields.Add(option.GetString()!);
                    else if(option.ValueKind==JsonValueKind.Object)
                    {
                        if((option.TryGetProperty("text",out var text)||option.TryGetProperty("t",out text))&&text.ValueKind==JsonValueKind.String)fields.Add(text.GetString()!);
                    }
                }
            }
            catch(JsonException){Issue("SNAPSHOT_UNAVAILABLE");continue;}
            if(includeReview)fields.AddRange([question.Answer,question.Analysis]);
            var hashes=new Dictionary<string,string>(StringComparer.Ordinal);
            var failed=false;
            foreach(var reference in fields.SelectMany(MarkdownResourceScanner.ImageReferences).Distinct(StringComparer.Ordinal))
            {
                if(images.TryGetValue(reference,out var frozen)){hashes[reference]=frozen.Sha256;continue;}
                var mediaId=LocalId(reference);
                if(mediaId is null){failed=true;break;}
                var row=await db.MediaFiles.AsNoTracking().SingleOrDefaultAsync(m=>m.Id==mediaId&&m.AccountId==owner,ct);
                if(row is null||row.Bytes<=0||row.Bytes>MaxImageBytes||totalBytes+row.Bytes>MaxAllBytes||
                    !row.ContentType.StartsWith("image/",StringComparison.OrdinalIgnoreCase)||!Hash(row.Sha256))
                {failed=true;break;}
                try
                {
                    var root=Path.GetFullPath(store.Root).TrimEnd(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar)+Path.DirectorySeparatorChar;
                    var path=Path.GetFullPath(store.Resolve(row.StoragePath));
                    if(!path.StartsWith(root,OperatingSystem.IsWindows()?StringComparison.OrdinalIgnoreCase:StringComparison.Ordinal)||
                        HasLink(root,path)||!File.Exists(path)||new FileInfo(path).Length!=row.Bytes)
                    {failed=true;break;}
                    var bytes=await File.ReadAllBytesAsync(path,ct);
                    var digest=Convert.ToHexStringLower(SHA256.HashData(bytes));
                    if(bytes.LongLength!=row.Bytes||!EqualHash(digest,row.Sha256)){failed=true;break;}
                    images.Add(reference,new(reference,digest,row.ContentType,bytes));hashes[reference]=digest;totalBytes+=bytes.LongLength;
                }
                catch(IOException){failed=true;break;}
                catch(UnauthorizedAccessException){failed=true;break;}
            }
            if(failed){Issue("MEDIA_UNAVAILABLE");continue;}
            source.Add(new(r.RecordGid,r.Position,contentRev,fingerprint,new PaperSourceQuestion
            {
                Gid=r.QuestionGid,Position=r.Position,Type=question.Type,Stem=question.Stem,Material=question.Material,
                OptionsJson=question.OptionsJson,Answer=question.Answer,Analysis=question.Analysis,Score=question.Score,
                ResponseJson=question.ResponseJson,OptionLayout=question.OptionLayout,
            },hashes));
        }
        if(issues.Count>0)return new(null,[],issues); // any missing item blocks the whole preflight.
        try { return new(StudyExportProjection.CreatePaper(source,includeReview),images.Values.ToArray(),[]); }
        catch(ArgumentException){return new(null,[],[new(-1,"RENDER_PROJECTION_INVALID")]);}
    }
    static string? LocalId(string reference)
    {
        var id=reference.StartsWith("/v1/files/",StringComparison.Ordinal)?reference[10..]:
            reference.StartsWith("media://",StringComparison.Ordinal)?reference[8..]:"";
        return id.Length is >0 and <=128&&id.All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_')?id:null;
    }
    static bool HasLink(string root,string path)
    {
        var current=path;
        while(!string.Equals(current,root.TrimEnd(Path.DirectorySeparatorChar),OperatingSystem.IsWindows()?StringComparison.OrdinalIgnoreCase:StringComparison.Ordinal))
        {
            if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)return true;
            current=Path.GetDirectoryName(current)??throw new IOException("invalid path");
        }
        return false;
    }
    static async Task<bool> HasOccurrence(QBankDbContext db,RecordRow parent,StudyExportReference r,CancellationToken ct)
    {
        // Existing recorded selection captures actual ordered occurrence. Do not use qid-only fallback for repeated rows.
        try
        {
            if(!string.IsNullOrWhiteSpace(parent.SelectionJson))
            {
                using var json=JsonDocument.Parse(parent.SelectionJson);
                if(json.RootElement.TryGetProperty("questionGids",out var array)&&array.ValueKind==JsonValueKind.Array)
                    return r.Position<array.GetArrayLength()&&array[r.Position].ValueKind==JsonValueKind.String&&array[r.Position].GetString()==r.QuestionGid;
            }
        }
        catch(JsonException){return false;}
        return await db.RecordItems.AsNoTracking().AnyAsync(q=>q.RecordGid==r.RecordGid&&q.QuestionGid==r.QuestionGid&&q.Position==r.Position,ct)
            ||await db.RecordAnswers.AsNoTracking().AnyAsync(q=>q.RecordGid==r.RecordGid&&q.QuestionGid==r.QuestionGid&&q.Position==r.Position,ct);
    }
}
