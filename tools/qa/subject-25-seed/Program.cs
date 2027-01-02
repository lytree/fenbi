using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;

var root=Path.GetFullPath(args.Single());
var container=Path.GetDirectoryName(root)!;
var temp=Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar);
if(Path.GetFileName(root)!="data" || !string.Equals(Path.GetDirectoryName(container),temp,StringComparison.OrdinalIgnoreCase) ||
   !Path.GetFileName(container).StartsWith("FenbiSubject25QA-",StringComparison.Ordinal) || Directory.Exists(root))
    throw new InvalidOperationException("fresh synthetic QA data directory only");
Directory.CreateDirectory(root);
var file=Path.Combine(root,"web-desktop.sqlite");
var opts=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite($"Data Source={file};Foreign Keys=True;Pooling=False").Options;
await using var db=new QBankDbContext(opts);
DatabaseSetup.Initialize(db);
var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
var account=new Account{Id="qa-subject-owner",Identifier="qa-subject",PasswordHash=Accounts.HashPassword("subject-only-QA-2027!"),CreatedAt=now};
db.Accounts.Add(account);
db.Libraries.Add(new Library{Gid="subject-qa-lib",AccountId=account.Id,Name="25题专项合成题库",Visibility="private",ContentRev=1,UpdatedAt=now});
db.PaperSets.Add(new PaperSet{Gid="subject-qa-set",LibraryGid="subject-qa-lib",Title="25题专项合成套卷",ContentRev=1,UpdatedAt=now});
foreach(var (profile,label,score) in new[]{("SHENLUN","申论",60),("CHINESE","语文",44),("MATH","数学",44),("ENGLISH","英语",30)})
    db.Papers.Add(new Paper{Gid="subject-qa-"+profile.ToLowerInvariant(),SetGid="subject-qa-set",Name="25题专项 · "+label,Profile=profile,Mode="exam",DurationMin=30,
        TotalScore=score,ContentRev=1,Published=false,AllowDownload=false,UpdatedAt=now,ConfigJson="{\"materialLayout\":\"split\",\"calculator\":true,\"scratch\":true}"});
await db.SaveChangesAsync();
if(await db.Questions.CountAsync()!=0) throw new InvalidOperationException("seed must not preload questions");
Console.WriteLine("EMPTY_FOUR_SUBJECT_PAPERS_READY");