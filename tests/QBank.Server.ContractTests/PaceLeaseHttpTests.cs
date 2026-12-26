using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PaceLeaseHttpTests
{
    [Fact]
    public async Task Takeover_atomically_changes_both_revisions_and_rejects_old_draft_checkpoint_and_record()
    {
        await using var connection=new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var builder=WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(connection));
        await using var app=builder.Build();
        app.MapWebStateEndpoints();app.MapSyncEndpoints();
        await app.StartAsync();
        const string owner="pace-lease-qa",id="web:qa",draftKey="learn:exam:"+id,paceKey="learn:pace:"+id,journalKey="learn:pace-submit:"+id;
        string token;
        using(var scope=app.Services.CreateScope()){
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Database.EnsureCreatedAsync();DatabaseSetup.Initialize(db);
            db.Accounts.Add(new Account{Id=owner,Identifier=owner});
            await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,owner,1000,253402300799999L-1000)).AccessToken;
        }
        using var client=app.GetTestClient();
        client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        async Task<HttpResponseMessage> Save(string key,int rev,object value)=>await client.PostAsJsonAsync("/v1/web-state",new {key,baseRev=rev,value=JsonSerializer.Serialize(value)});
        async Task<JsonElement> Read(string key){
            var rows=await client.GetFromJsonAsync<JsonElement>("/v1/web-state?key="+Uri.EscapeDataString(key));
            Assert.Equal(1,rows.GetArrayLength());return rows[0];
        }
        object Draft(string writer,int version,string answer,bool frozen=false)=>new {sessionId=id,paceWriterId=writer,paceTakeoverVersion=version,submissionFrozen=frozen,answers=new {answer}};
        object Pace(string writer,int version,int draftVersion)=>new{sessionId=id,writerId=writer,takeoverVersion=version,draftVersion,checkpoint=new{navigationMs=800}};
        Assert.Equal(HttpStatusCode.OK,(await Save(paceKey,0,Pace("A",1,0))).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await Save(draftKey,0,Draft("A",1,"original"))).StatusCode);
        var move=await client.PostAsJsonAsync("/v1/web-state/pace-takeover",new{sessionId=id,baseRev=1,paceBaseRev=1,writerId="B"});
        Assert.Equal(HttpStatusCode.OK,move.StatusCode);
        var moved=await move.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(2,moved.GetProperty("draft").GetProperty("rev").GetInt32());
        Assert.Equal(2,moved.GetProperty("pace").GetProperty("rev").GetInt32());
        var a=await Save(draftKey,2,Draft("A",1,"late"));
        Assert.Equal(HttpStatusCode.Conflict,a.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Save(paceKey,2,Pace("A",1,2))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync("/v1/sync/push",new{items=new[]{new{entity="record",gid="web-qa",baseRev=0,op="upsert",payload=new{session=new{clientSessionId=id,paceWriterId="A",paceTakeoverVersion=1}}}}})).StatusCode);
        var current=await Read(draftKey);
        Assert.Contains("original",current.GetProperty("value").GetString());
        Assert.DoesNotContain("late",current.GetProperty("value").GetString());
        Assert.Equal(HttpStatusCode.OK,(await Save(draftKey,2,Draft("B",2,"new"))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync("/v1/web-state/pace-takeover",new{sessionId=id,baseRev=2,paceBaseRev=2,writerId="C"})).StatusCode);
        Assert.Equal(3,(await Read(draftKey)).GetProperty("rev").GetInt32());
        Assert.Equal(2,(await Read(paceKey)).GetProperty("rev").GetInt32());
        Assert.Equal(HttpStatusCode.OK,(await Save(draftKey,3,Draft("B",2,"new",true))).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await Save(paceKey,2,Pace("B",2,4))).StatusCode);
        var journal=new{sessionId=id,writerId="B",takeoverVersion=2,gid="fixed",recordCandidate="web-qa",state="waiting",payload=new{activeMs=800}};
        Assert.Equal(HttpStatusCode.OK,(await Save(journalKey,0,journal)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Save(draftKey,4,Draft("B",2,"changed",true))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Save(journalKey,1,new{sessionId=id,writerId="B",takeoverVersion=2,gid="fixed",recordCandidate="web-qa",state="waiting",payload=new{activeMs=801}})).StatusCode);
        // Resume a frozen job explicitly: move only the lease and preserve the frozen draft/result.
        Assert.Equal(HttpStatusCode.OK,(await client.PostAsJsonAsync("/v1/web-state/pace-takeover",new{sessionId=id,baseRev=4,paceBaseRev=3,writerId="C"})).StatusCode);
        var frozen=JsonDocument.Parse((await Read(journalKey)).GetProperty("value").GetString()!).RootElement;
        Assert.Equal("C",frozen.GetProperty("writerId").GetString());
        Assert.Equal(3,frozen.GetProperty("takeoverVersion").GetInt32());
        Assert.Equal(800,frozen.GetProperty("payload").GetProperty("activeMs").GetInt32());
    }
}
