using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;
public sealed class MaterialEvidenceHttpTests
{
    [Fact]
    public async Task EditorMaterialRevisionWarnsButAllowsVersionAndPendingRecovery()
    {
        await using var connection=new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var host=await new HostBuilder().ConfigureWebHost(web=>{
            web.UseTestServer();
            web.ConfigureServices(services=>{
                services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(connection));
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(),"qbank-evidence-test-media")));
                services.AddRouting();
            });
            web.Configure(app=>{app.UseRouting();app.UseEndpoints(e=>e.MapEditorEndpoints());});
        }).StartAsync();
        using var scope=host.Services.CreateScope();
        var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();db.EnsureExtraSchema();
        const string material="首段。\n次段：原文。\n第三段。";
        db.Accounts.Add(new Account{Id="author",Identifier="author"});
        db.Libraries.Add(new Library{Gid="l",AccountId="author",Name="语文"});
        db.PaperSets.Add(new PaperSet{Gid="s",LibraryGid="l",Title="阅读"});
        db.Papers.Add(new Paper{Gid="p",SetGid="s",Name="材料依据",TotalScore=5,Profile="CHINESE"});
        db.Questions.Add(new Question{Gid="q",PaperGid="p",Position=0,Type="subjective",Stem="回答",Material=material,Score=5,Rev=1});
        await db.SaveChangesAsync();
        using var client=host.GetTestClient();
        client.DefaultRequestHeaders.Authorization=new("Bearer",(await Accounts.IssueTokenAsync(db,"author",Api.Now())).AccessToken);
        int start=material.IndexOf("原文",StringComparison.Ordinal),end=start+2;
        var anchor=new {version=1,state="linked",materialSha256=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(material))).ToLowerInvariant(),start,end,quote=material[start..end]};
        var grading=new{mode="manual",future="kept",materialEvidence=anchor};
        var save=await client.PutAsJsonAsync("/v1/questions/q/spec",new {baseRev=1,payload=new{gradingSpec=grading}});
        save.EnsureSuccessStatusCode();
        var updated=await client.PutAsJsonAsync("/v1/questions/q",new {baseRev=2,payload=new{type="subjective",stem="回答",material=material+"变更",score=5,gradingSpec=grading}});
        updated.EnsureSuccessStatusCode();
        var check=await client.GetFromJsonAsync<JsonElement>("/v1/papers/p/completeness");
        Assert.Equal(0,check.GetProperty("errors").GetInt32());
        Assert.Contains(check.GetProperty("items")[0].GetProperty("issues").EnumerateArray(),i=>i.GetProperty("code").GetString()=="MATERIAL_EVIDENCE_STALE");
        var pending=await client.PutAsJsonAsync("/v1/questions/q/spec",new {baseRev=3,payload=new{gradingSpec=new{mode="manual",future="kept",materialEvidence=new{version=1,state="pending"}}}});
        pending.EnsureSuccessStatusCode();
        var version=await client.PostAsync("/v1/papers/p/versions",null);version.EnsureSuccessStatusCode();
        var id=(await version.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("version").GetProperty("id").GetString();
        var saved=await client.GetFromJsonAsync<JsonElement>("/v1/papers/p/versions/"+id);
        var persisted=saved.GetProperty("questions")[0].GetProperty("gradingJson");
        Assert.Equal("pending",persisted.GetProperty("materialEvidence").GetProperty("state").GetString());
        Assert.Equal("kept",persisted.GetProperty("future").GetString());
    }
}
