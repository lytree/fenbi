using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class LibraryPackage
{
    const string Format="qbank-library-v1";
    const long Limit=1024L*1024*1024;
    sealed record Catalog(string Format,List<Library> Libraries,List<PaperSet> Sets,List<Paper> Papers,
        List<Question> Questions,List<LessonScriptRow> Lessons,List<LessonAnnotationRow> Annotations,
        List<PaperVersion> Versions,List<ReciteDocRow> Recite,List<MediaFile> Media);

    static FileStream Temp()=>new(Path.Combine(Path.GetTempPath(),Path.GetRandomFileName()),FileMode.CreateNew,
        FileAccess.ReadWrite,FileShare.None,81920,FileOptions.Asynchronous|FileOptions.DeleteOnClose);

    public static void MapLibraryPackage(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/library-package",Export);
        app.MapPost("/v1/library-package",Import);
    }

    static async Task<IResult> Export(HttpRequest request,QBankDbContext db,MediaStore store)
    {
        var account=await Api.Auth(request,db,Api.Now());
        if(account==null)return Api.Unauthorized();
        var owner=account.Id;
        await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var libraries=db.Libraries.AsNoTracking().Where(l=>l.AccountId==owner);
        var sets=db.PaperSets.AsNoTracking().Where(s=>libraries.Any(l=>l.Gid==s.LibraryGid));
        var papers=db.Papers.AsNoTracking().Where(p=>sets.Any(s=>s.Gid==p.SetGid));
        var questions=db.Questions.AsNoTracking().Where(q=>papers.Any(p=>p.Gid==q.PaperGid));
        var catalog=new Catalog(Format,await libraries.ToListAsync(),await sets.ToListAsync(),await papers.ToListAsync(),
            await questions.ToListAsync(),await db.LessonScripts.AsNoTracking().Where(l=>l.AccountId==owner&&questions.Any(q=>q.Gid==l.QuestionGid)).ToListAsync(),
            await db.LessonAnnotations.AsNoTracking().Where(a=>a.AccountId==owner&&papers.Any(p=>p.Gid==a.PaperGid)).ToListAsync(),
            await db.PaperVersions.AsNoTracking().Where(v=>v.AccountId==owner&&papers.Any(p=>p.Gid==v.PaperGid)).ToListAsync(),
            await db.ReciteDocs.AsNoTracking().Where(d=>d.AccountId==owner).ToListAsync(),
            await db.MediaFiles.AsNoTracking().Where(m=>m.AccountId==owner).ToListAsync());
        await tx.CommitAsync();
        var output=Temp();
        try{
            using(var zip=new ZipArchive(output,ZipArchiveMode.Create,true)){
                foreach(var media in catalog.Media){
                    var path=store.Resolve(media.StoragePath);
                    if(!File.Exists(path)||new FileInfo(path).Length!=media.Bytes||await Api.HashFileAsync(path)!=media.Sha256)
                        throw new InvalidDataException("媒体缺失或校验失败");
                    media.StoragePath="";
                    await using var source=File.OpenRead(path);
                    await using var target=zip.CreateEntry("media/"+media.Id,CompressionLevel.NoCompression).Open();
                    await source.CopyToAsync(target,request.HttpContext.RequestAborted);
                }
                var manifest=JsonSerializer.SerializeToUtf8Bytes(catalog,JsonSerializerOptions.Web);
                await using var json=zip.CreateEntry("catalog.json").Open();
                await json.WriteAsync(manifest);
                if(manifest.Length>Limit/4||catalog.Media.Sum(m=>m.Bytes)+manifest.Length>Limit)
                    throw new InvalidDataException("题库超过导入容量");
            }
            output.Position=0;
            return Results.File(output,"application/zip","qbank-library.zip");
        }catch(InvalidDataException e){await output.DisposeAsync();return Api.Error(422,"INVALID",e.Message);}
        catch{await output.DisposeAsync();throw;}
    }

    static async Task<IResult> Import(HttpRequest request,QBankDbContext db,MediaStore store,bool? apply)
    {
        var account=await Api.Auth(request,db,Api.Now());
        if(account==null)return Api.Unauthorized();
        if(request.ContentLength is not >0 or >Limit+10485760)return Api.Error(413,"SIZE","题库包大小不正确");
        var written=new List<string>();
        try{
            await using var input=Temp();
            await request.Body.CopyToAsync(input,request.HttpContext.RequestAborted);
            input.Position=0;
            using var zip=new ZipArchive(input,ZipArchiveMode.Read);
            var manifest=zip.GetEntry("catalog.json")??throw new InvalidDataException();
            if(manifest.Length>Limit/4||zip.Entries.Sum(e=>e.Length)>Limit)throw new InvalidDataException();
            await using var stream=manifest.Open();
            var c=await JsonSerializer.DeserializeAsync<Catalog>(stream,JsonSerializerOptions.Web);
            if(c?.Format!=Format||c.Media.Count+1!=zip.Entries.Count)throw new InvalidDataException();
            var owner=account.Id;
            await using var tx=await db.Database.BeginTransactionAsync();
            await StudySync.LockOwnerAsync(db,owner);
            var libs=c.Libraries.ToDictionary(x=>x.Gid);
            var sets=c.Sets.ToDictionary(x=>x.Gid);
            var papers=c.Papers.ToDictionary(x=>x.Gid);
            var questions=c.Questions.ToDictionary(x=>x.Gid);
            var existing=(await db.Libraries.IgnoreQueryFilters().Where(x=>x.AccountId==owner).Select(x=>x.Gid).ToListAsync()).ToHashSet();
            var added=0;
            var skipped=0;
            bool Include(string key){
                if(!libs.ContainsKey(key))throw new InvalidDataException();
                if(!existing.Contains(key))return true;
                skipped++;return false;
            }
            string Root(string paper)=>sets[papers[paper].SetGid].LibraryGid;
            void Track(string entity,string gid,int rev){
                if(string.IsNullOrWhiteSpace(gid)||rev<1)throw new InvalidDataException();
                Accounts.RecordChange(db,owner,entity,gid,"upsert",rev,Api.Now());added++;
            }
            foreach(var l in c.Libraries)if(Include(l.Gid)){
                l.AccountId=owner;l.Visibility="private";l.DeletedAt=0;db.Libraries.Add(l);Track("library",l.Gid,l.Rev);
            }
            foreach(var s in c.Sets)if(Include(s.LibraryGid)){
                var seen=new HashSet<string>();
                for(var parent=s;!string.IsNullOrEmpty(parent.ParentGid);){
                    parent=sets[parent.ParentGid];
                    if(parent.LibraryGid!=s.LibraryGid||!seen.Add(parent.Gid))throw new InvalidDataException();
                }
                s.DeletedAt=0;db.PaperSets.Add(s);Track("set",s.Gid,s.Rev);
            }
            foreach(var p in c.Papers)if(Include(Root(p.Gid))){
                p.DeletedAt=0;db.Papers.Add(p);Track("paper",p.Gid,p.Rev);
            }
            foreach(var q in c.Questions)if(Include(Root(q.PaperGid))){
                q.DeletedAt=0;db.Questions.Add(q);Track("question",q.Gid,q.Rev);
            }
            foreach(var l in c.Lessons)if(Include(Root(questions[l.QuestionGid].PaperGid))){
                l.AccountId=owner;db.LessonScripts.Add(l);added++;
            }
            foreach(var a in c.Annotations)if(Include(Root(a.PaperGid))){
                a.AccountId=owner;db.LessonAnnotations.Add(a);added++;
            }
            foreach(var v in c.Versions)if(Include(Root(v.PaperGid))){
                v.AccountId=owner;v.Id=0;db.PaperVersions.Add(v);added++;
            }
            foreach(var d in c.Recite){
                if(await db.ReciteDocs.IgnoreQueryFilters().AnyAsync(r=>r.AccountId==owner&&r.Subject==d.Subject)){skipped++;continue;}
                d.AccountId=owner;db.ReciteDocs.Add(d);added++;
            }
            foreach(var m in c.Media){
                var entry=zip.GetEntry("media/"+m.Id)??throw new InvalidDataException();
                if(!Guid.TryParseExact(m.Id,"D",out _)||entry.Length!=m.Bytes||m.Bytes<=0||
                   !(m.ContentType.StartsWith("image/")||m.ContentType.StartsWith("audio/")||m.ContentType.StartsWith("video/")||m.ContentType=="application/octet-stream"))
                    throw new InvalidDataException();
                m.Kind=Api.MediaKind(m.ContentType,m.Name)??throw new InvalidDataException();
                await using var content=entry.Open();
                var hash=Convert.ToHexStringLower(await SHA256.HashDataAsync(content));
                if(hash!=m.Sha256)throw new InvalidDataException();
                var old=await db.MediaFiles.IgnoreQueryFilters().SingleOrDefaultAsync(f=>f.Id==m.Id);
                if(old!=null){
                    if(old.AccountId!=owner||old.Sha256!=hash||old.DeletedAt!=0)throw new InvalidDataException();
                    skipped++;continue;
                }
                m.AccountId=owner;m.DeletedAt=0;m.StoragePath=Path.Combine(m.Id[..2],Guid.NewGuid().ToString("N")+".bin");
                if(apply==true){
                    var path=store.Resolve(m.StoragePath);
                    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    await using var dest=new FileStream(path,FileMode.CreateNew,FileAccess.Write);
                    written.Add(m.StoragePath);
                    await using var source=entry.Open();
                    await source.CopyToAsync(dest);
                }
                db.MediaFiles.Add(m);added++;
            }
            await db.SaveChangesAsync();
            if(apply==true){await tx.CommitAsync();written.Clear();}
            else await tx.RollbackAsync();
            return Results.Json(new {added,skipped,committed=apply==true,questions=c.Questions.Count,media=c.Media.Count});
        }catch(Exception e)when(e is InvalidDataException or JsonException or ArgumentException or KeyNotFoundException or DbUpdateException or InvalidOperationException or NullReferenceException or OverflowException){
            return Api.Error(422,"INVALID","题库结构、标识冲突或媒体校验失败，未导入");
        }finally{foreach(var path in written)store.Delete(path);}
    }
}
