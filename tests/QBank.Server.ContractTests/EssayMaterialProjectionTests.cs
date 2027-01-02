using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssayMaterialProjectionTests
{
    [Fact] public async Task Kestrel_ordered_frozen_materials_remain_exact_after_republish_and_submit()
    {
        var dir=Directory.CreateTempSubdirectory("qbank-essay-material-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [StudyPostgresFact] public async Task Postgres_ordered_frozen_materials_same_http_contract()
    {
        var c=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false,SearchPath="essay_material_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(c.ConnectionString);await pg.OpenAsync();await using(var create=new NpgsqlCommand($"CREATE SCHEMA {c.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(c.ConnectionString),true);}finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {c.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var opts=new DbContextOptionsBuilder<QBankDbContext>();configure(opts);string token,foreign;int rev;C.Question[] questions;
        await using(var db=new QBankDbContext(opts.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="synthetic-material"},new Account{Id="other",Identifier="synthetic-other"});db.Libraries.Add(new(){Gid="lib",AccountId="owner",Name="fixture"});db.PaperSets.Add(new(){Gid="set",LibraryGid="lib"});
            db.Papers.Add(new(){Gid="paper",SetGid="set",Name="three material fixture",Profile="SHENLUN",DurationMin=3,TotalScore=40,ContentRev=1});db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Score=20,Stem="Synthetic first"},new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Score=20,Stem="Synthetic second"});await db.SaveChangesAsync();rev=(await db.Papers.SingleAsync()).ContentRev;
            questions=(await db.Questions.OrderBy(q=>q.Position).ToListAsync()).Select(q=>new C.Question(q.Gid,q.Rev,"summary",q.Position==0?["m2","m1"]:["m3"],0,300,2000,[new("rubric","PRIVATE_RUBRIC",100)],["PRIVATE_REFERENCE"])).ToArray();
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;foreign=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var b=WebApplication.CreateBuilder();b.WebHost.UseKestrel(k=>k.Listen(IPAddress.Loopback,0));b.Logging.ClearProviders();b.Services.AddDbContext<QBankDbContext>(configure);
        foreach(var n in new[]{"EnableEssayConfigurationStorage","EnablePrivateAnswerPages","EnableEssayAttemptClock","EnableEssaySubmissionPreview","EnableEssayCatalogPreview","EnableEssayStudyPreview","EnableEssayGradingPreview","EnableEssayRecitationPreview","EnableEssayLearning"})b.Configuration["Training:"+n]="true";
        await using var app=b.Build();app.MapEssayLearningEndpoints();app.MapEssayConfigurationStorageEndpoints();app.MapEssayAttemptClockEndpoints();await app.StartAsync();
        HttpClient Client(string t){var c=new HttpClient{BaseAddress=new Uri(app.Urls.Single())};c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",t);return c;}
        using var owner=Client(token);using var other=Client(foreign);
        const string editor="/v1/editor/papers/paper/essay",root="/v1/client/essay-attempts";
        async Task<JsonNode> Read(HttpResponseMessage r){using(r){var raw=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,raw);return JsonNode.Parse(raw)!;}}
        var before=new[]{new C.Material("m1",1,"Repeated title",["p1"],[new("p1","first body 字")]),new C.Material("m2",1,"Repeated title",["p1","p2"],[new("p1","second body"),new("p2","line\nbreak")]),new C.Material("m3",1,"Third private-to-question",["z"],[new("z","only second question")])};
        async Task<int> Publish(C.Material[] materials){var s=await Read(await owner.GetAsync(editor+"/configuration"));var p=new C.Paper("paper",rev,3,materials,questions);await Read(await owner.PutAsJsonAsync(editor+"/configuration",new{schemaVersion=1,baseRev=s["paperRev"]!.GetValue<int>(),baseDraftRev=s["draftRev"]!.GetValue<int>(),configuration=p}));var saved=await Read(await owner.GetAsync(editor+"/configuration"));Assert.True(saved["readyToPublish"]!.GetValue<bool>());await Read(await owner.PostAsJsonAsync(editor+"/publish",new{schemaVersion=1,baseRev=saved["paperRev"]!.GetValue<int>(),baseDraftRev=saved["draftRev"]!.GetValue<int>()}));return (await Read(await owner.GetAsync(editor+"/configuration")))["publishedRevision"]!.GetValue<int>();}
        var catalog=await Read(await owner.GetAsync(root+"/catalog"));Assert.Empty(catalog["papers"]!.AsArray());var v1=await Publish(before);catalog=await Read(await owner.GetAsync(root+"/catalog"));Assert.DoesNotContain("first body",catalog.ToJsonString());Assert.DoesNotContain("PRIVATE_REFERENCE",catalog.ToJsonString());
        async Task<string> Start(int version)=> (await Read(await owner.PostAsJsonAsync(root,new{paperGid="paper",publishedRevision=version,clientStartId=Guid.NewGuid().ToString("D"),mode="practice",questionGids=new[]{"q1","q2"}})))["recordGid"]!.GetValue<string>();
        var record=await Start(v1);string Drafts(string id)=>root+"/"+id+"/drafts";
        var initial=await Read(await owner.GetAsync(Drafts(record)));var a=initial["questions"]![0]!;var materials=a["materials"]!.AsArray();Assert.Equal(new[]{"m2","m1"},materials.Select(m=>m!["gid"]!.GetValue<string>()));Assert.Equal(new[]{"p1","p2"},materials[0]!["paragraphs"]!.AsArray().Select(p=>p!["id"]!.GetValue<string>()));Assert.Equal("Repeated title\nsecond body\nline\nbreak\n\nRepeated title\nfirst body 字",a["material"]!.GetValue<string>());Assert.Single(initial["questions"]![1]!["materials"]!.AsArray());Assert.DoesNotContain("PRIVATE_RUBRIC",initial.ToJsonString());Assert.DoesNotContain("PRIVATE_REFERENCE",initial.ToJsonString());Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(Drafts(record))).StatusCode);
        var v2=await Publish([before[0] with{Revision=2,Title="NEW TITLE",Paragraphs=[new("p1","new body")]},before[1],before[2]]);Assert.True(v2>v1);var changed=await Start(v2);var fresh=await Read(await owner.GetAsync(Drafts(changed)));Assert.Contains("NEW TITLE",fresh["questions"]![0]!["material"]!.GetValue<string>());Assert.True(JsonNode.DeepEquals(a,(await Read(await owner.GetAsync(Drafts(record))))["questions"]![0]));
        await Read(await owner.PutAsJsonAsync(Drafts(record)+"/q1",new{baseAttemptRev=1,baseRev=0,text="saved original"}));await Read(await owner.PostAsJsonAsync(root+"/"+record+"/submit",new{baseAttemptRev=1}));var after=await Read(await owner.GetAsync(Drafts(record)));Assert.True(after["attempt"]!["submitted"]!.GetValue<bool>());Assert.True(JsonNode.DeepEquals(a,after["questions"]![0]));Assert.Equal("saved original",after["drafts"]![0]!["text"]!.GetValue<string>());
        // Simulate a historical flat snapshot that cannot prove its segment boundaries. It is displayed exactly as stored, not guessed from the version.
        await using(var db=new QBankDbContext(opts.Options)){var row=await db.RecordQuestionSnapshots.SingleAsync(q=>q.RecordGid==changed&&q.QuestionGid=="q1");var content=JsonNode.Parse(row.ContentJson)!.AsObject();content["material"]="Legacy flat text unchanged";row.ContentJson=content.ToJsonString();await db.SaveChangesAsync();}
        var fallback=await Read(await owner.GetAsync(Drafts(changed)));Assert.Equal("Legacy flat text unchanged",fallback["questions"]![0]!["material"]!.GetValue<string>());Assert.Null(fallback["questions"]![0]!["materials"]);
    }
}
