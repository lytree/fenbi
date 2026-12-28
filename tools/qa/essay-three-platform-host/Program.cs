using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using C=QBank.Server.Contracts.EssayTrainingContract;
var root=Path.GetFullPath(args[0]);
var temp=Path.GetFullPath(Path.GetTempPath());
if(Path.GetFileName(root)!="data"||!root.StartsWith(temp,StringComparison.OrdinalIgnoreCase)||
   !Path.GetFileName(Path.GetDirectoryName(root))!.StartsWith("FenbiEssayThreeQA-",StringComparison.Ordinal)||
   File.Exists(Path.Combine(root,"web-desktop.sqlite")))
    throw new InvalidOperationException("fresh synthetic QA data directory only");
Directory.CreateDirectory(root);
var options=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite($"Data Source={Path.Combine(root,"web-desktop.sqlite")};Foreign Keys=True;Pooling=False").Options;
await using var db=new QBankDbContext(options);
DatabaseSetup.Initialize(db);
db.Accounts.Add(new Account{Id="qa-three-owner",Identifier="合成学习账号"});
db.Libraries.Add(new Library{Gid="lib",AccountId="qa-three-owner",Name="合成申论库"});
db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib",Title="合成训练"});
db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="社区阅读 · 合成专项",DurationMin=1,TotalScore=40,Profile="SHENLUN",ContentRev=1});
db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Score=20,Stem="根据材料概括公共阅读空间改进措施。"},new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Score=20,Stem="分析志愿服务作用。"});
await db.SaveChangesAsync();
var p=await db.Papers.SingleAsync();var q=await db.Questions.OrderBy(x=>x.Position).ToListAsync();
var spec=new C.Paper("paper",p.ContentRev,1,[new("m1",1,"公共阅读",["p1","p2"],[new("p1","社区改造闲置房间为阅读室。"),new("p2","志愿者提供阅读服务并延长开放时间。")])],q.Select(x=>new C.Question(x.Gid,x.Rev,"summary",["m1"],0,300,2000,null,["PRIVATE_SCORING_REFERENCE"])).ToArray());
var json=JsonSerializer.Serialize(new{configuration=spec,questions=q.Select(x=>new{x.Gid,x.Rev,x.Position,x.Type,x.Score,x.Stem})},JsonSerializerOptions.Web);
db.EssayConfigurationVersions.Add(new(){AccountId="qa-three-owner",PaperGid="paper",Revision=1,PaperRev=p.Rev,PaperContentRev=p.ContentRev,SnapshotJson=json,SnapshotHash=ContentVersioning.Sha256(json),PublishedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()});
await db.SaveChangesAsync();
Console.WriteLine("isolated seed ready");
