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
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public class TeachingMergeTests
{
    [Fact]
    public async Task TwoClasses_StudentSubmission_TeacherGrade_AndPrivateLibraryIsolation()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(connection));
        await using var app = builder.Build();
        app.UseMiddleware<TeachingAccessMiddleware>();
        app.MapRecordEndpoints(); app.MapSyncEndpoints(); app.MapLibraryReadEndpoints(); app.MapLibraryEndpoints(); app.MapManagementEndpoints();
        app.MapRoleAliases();
        await app.StartAsync();
        using var scope=app.Services.CreateScope();
        var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        DatabaseSetup.Initialize(db); DatabaseSetup.Initialize(db);
        db.Accounts.AddRange(new Account{Id="t1",Identifier="teacher1",Role="teacher"},new Account{Id="t2",Identifier="teacher2",Role="teacher"},new Account{Id="s1",Identifier="student1",Role="student",ClassId="c1"},new Account{Id="s2",Identifier="student2",Role="student",ClassId="c2"});
        db.Classes.AddRange(new ClassRoom{Id="c1",Name="Class 1",TeacherId="t1"},new ClassRoom{Id="c2",Name="Class 2",TeacherId="t2"});
        db.Libraries.AddRange(new Library{Gid="shared",Name="Shared",Visibility="teaching",AccountId="t1"},new Library{Gid="private",Name="Private",Visibility="private",AccountId="t1"});
        await db.SaveChangesAsync();
        var tokens=new Dictionary<string,string>();
        foreach(var id in new[]{"s1","s2","t1","t2"}) tokens[id]=(await Accounts.IssueTokenAsync(db,id,Api.Now())).AccessToken;
        using var client=app.GetTestClient();
        void Login(string id)=>client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",tokens[id]);
        Login("s1");
        var libs=await client.GetFromJsonAsync<JsonElement>("/v1/libraries");
        Assert.Equal(new[]{"shared"},libs.GetProperty("libraries").EnumerateArray().Select(x=>x.GetProperty("gid").GetString()).ToArray());
        Assert.Equal(HttpStatusCode.Forbidden,(await client.PostAsJsonAsync("/v1/client/libraries",new{name="forbidden"})).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await client.GetAsync("/v1/editor/libraries")).StatusCode);
        var head=await client.PostAsJsonAsync("/v1/sync/push",new {items=new[]{new{entity="record",gid="r1",op="upsert",baseRev=0,payload=new{clientSessionId="client1",name="Exam",status="done",submittedAt=1000,score=0,fullScore=5}}}});
        Assert.Equal("applied",(await head.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("status").GetString());
        var ans=await client.PostAsJsonAsync("/v1/sync/push",new {items=new[]{new{entity="record_answer",gid="q1",op="upsert",baseRev=0,payload=new{recordGid="r1",questionGid="q1",userAnswer="answer",earned=0,full=5,pendingReview=true}}}});
        Assert.Equal("applied",(await ans.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("status").GetString());
        Login("t2");
        Assert.Empty((await client.GetFromJsonAsync<JsonElement>("/v1/records")).GetProperty("records").EnumerateArray());
        Assert.Equal(HttpStatusCode.Forbidden,(await client.GetAsync("/v1/records/r1")).StatusCode);
        var body=new {finalize=true,comment="teacher summary",answers=new[]{new {questionGid="q1",earned=4,correct=false,pendingReview=false,teacherComment="teacher feedback"}}};
        Assert.Equal(HttpStatusCode.Forbidden,(await client.PutAsJsonAsync("/v1/records/r1/grading",body)).StatusCode);
        Login("t1");
        var list=await client.GetFromJsonAsync<JsonElement>("/v1/records?classId=c1"); Assert.Equal(1,list.GetProperty("total").GetInt32());
        Assert.Equal(HttpStatusCode.OK,(await client.PutAsJsonAsync("/v1/records/r1/grading",body)).StatusCode);
        Login("s1");
        var detail=await client.GetFromJsonAsync<JsonElement>("/v1/records/r1");
        Assert.Equal(4,detail.GetProperty("score").GetDouble());
        Assert.Equal("teacher feedback",detail.GetProperty("answers")[0].GetProperty("teacherComment").GetString());
        var changes=await client.GetFromJsonAsync<JsonElement>("/v1/sync/changes?expand=1");
        Assert.Contains(changes.GetProperty("changes").EnumerateArray(),c=>c.GetProperty("entity").GetString()=="record_answer" && c.TryGetProperty("payload",out var p) && p.ValueKind==JsonValueKind.Object && p.TryGetProperty("teacherComment",out var v) && v.GetString()=="teacher feedback");
        Login("s2"); Assert.Equal(HttpStatusCode.Forbidden,(await client.GetAsync("/v1/records/r1")).StatusCode);
        Login("t2"); Assert.Equal(HttpStatusCode.NotFound,(await client.PutAsJsonAsync("/v1/libraries/private/teaching-visibility",new{visibility="teaching"})).StatusCode);
        Login("t1"); Assert.Equal(HttpStatusCode.OK,(await client.PutAsJsonAsync("/v1/libraries/private/teaching-visibility",new{visibility="teaching"})).StatusCode);
        Login("s1"); Assert.Equal(2,(await client.GetFromJsonAsync<JsonElement>("/v1/libraries")).GetProperty("libraries").GetArrayLength());
        Assert.Equal(HttpStatusCode.Forbidden,(await client.PutAsJsonAsync("/v1/libraries/private/teaching-visibility",new{visibility="private"})).StatusCode);
        Login("t1"); Assert.Equal(HttpStatusCode.OK,(await client.PutAsJsonAsync("/v1/libraries/private/teaching-visibility",new{visibility="private"})).StatusCode);
        Login("s1"); Assert.Single((await client.GetFromJsonAsync<JsonElement>("/v1/libraries")).GetProperty("libraries").EnumerateArray());
    }
}
