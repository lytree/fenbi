using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using static QBank.Server.Domain.StudyContrastGroups;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyContrastGroupTests
{
    private const string Owner="editor";
    private const string Other="learner";
    private const string Scope="fixture-host";
    private static async Task SeedAsync(QBankDbContext db)
    {
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id=Owner,Identifier=Owner},new Account{Id=Other,Identifier=Other});
        foreach(var account in new[]{Owner,Other})
        {
            void Add(string subject,string json)=>db.ReciteDocs.Add(new ReciteDocRow{
                AccountId=account,Subject=subject,PayloadJson=json,Rev=1});
            Add("words","""
              {"words":[
                {"id":1,"text":"甲词","category":"word","tag":"示例","meaning":"甲义","example":"甲例"},
                {"id":2,"text":"乙词","category":"word","tag":"示例","meaning":"乙义","example":"乙例"},
                {"id":3,"text":"丙词","category":"word","tag":"示例","meaning":"丙义","example":"丙例"}
              ]}
              """);
            Add("common","""{"categories":[],"cards":[]}""");
            Add("library","""{"tags":[],"items":[]}""");
            Add("mindmap","""{"sections":[]}""");
        }
        await db.SaveChangesAsync();
        await ReciteMigration.ImportAsync(db,Owner);
        await ReciteMigration.ImportAsync(db,Other);
    }

    private static Task<string> Workspace(QBankDbContext db,string account)=>db.Database.SqlQuery<string>(
        $"SELECT id AS \"Value\" FROM recite_workspaces WHERE account_id={account} AND kind='words'").SingleAsync();
    private static Task<long> RowCount(QBankDbContext db)=>db.Database.SqlQueryRaw<long>(
        "SELECT count(*) AS \"Value\" FROM study_contrast_groups").SingleAsync();

    private static Definition Build(EditorCatalog catalog)
    {
        var members=catalog.ChooseMembers.OrderBy(x=>x.Word).Select(x=>x.SourceItemId).ToArray();
        return new(Guid.NewGuid().ToString("D"),catalog.Workspace!.Id,"人工辨析组",
            catalog.Folders.Single().Id,catalog.Labels.Select(x=>x.Id).ToArray(),members,
            [new(Guid.NewGuid().ToString("D"),"应该选择哪个词？",members.Take(2).ToArray(),members[0],"人工确认原因",false)]);
    }
    private static Edit Request(Definition d,long cursor,long rev=0)=>new("upsert",d.GroupGid,d.WorkspaceId,cursor,rev,d);
    private static Definition Confirm(Definition d,Preview p)=>d with {Choices=d.Choices.Select(c=>c with
    {
        Confirmed=true,
        ConfirmationHash=p.Proposed!.ConfirmationOptions!.Single(v=>v.ChoiceId==c.ChoiceId).Fingerprint
    }).ToArray()};

    [Fact]
    public async Task Preview_is_read_only_commit_uses_workspace_cursor_and_reconfirmation_on_content_edit()
    {
        await using var db=new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite("Data Source=:memory:;Foreign Keys=True").Options);
        await db.Database.OpenConnectionAsync();
        await SeedAsync(db);
        var workspace=await Workspace(db,Owner);
        Assert.Equal("unavailable",(await ReadEditorAsync(db,Scope,Owner,workspace)).Status);
        Assert.Empty((await ReadLearningAsync(db,Scope,Owner)).Groups);
        await EnsureSchemaAsync(db);
        await EnsureSchemaAsync(db);
        var editor=await ReadEditorAsync(db,Scope,Owner,workspace);
        Assert.Equal("ready",editor.Status);
        Assert.Equal(1,editor.Cursor);
        Assert.Equal(3,editor.ChooseMembers.Count);
        var def=Build(editor);
        var draft=Request(def,editor.Cursor);
        var initial=await PreviewAsync(db,Scope,Owner,draft);
        Assert.Equal("needs-confirmation",initial.Status);
        Assert.Empty(initial.Proposed!.Questions);
        Assert.Single(initial.Proposed.ConfirmationOptions!);
        Assert.Equal(0,await RowCount(db));
        var rejected=await SaveAsync(db,Scope,Owner,draft);
        Assert.Equal("needs-confirmation",rejected.Status);
        Assert.False(rejected.Committed);
        Assert.Equal(0,await RowCount(db));
        Assert.Equal(1,(await ReadEditorAsync(db,Scope,Owner,workspace)).Cursor);

        def=Confirm(def,initial);
        var validated=await PreviewAsync(db,Scope,Owner,Request(def,1));
        Assert.Equal("ready",validated.Status);
        Assert.Single(validated.Proposed!.Questions);
        var saved=await SaveAsync(db,Scope,Owner,Request(def,1));
        Assert.True(saved.Committed);
        Assert.Equal(2,saved.Cursor);
        Assert.Equal(2,saved.GroupRev);
        Assert.Equal(1,await RowCount(db));
        var learned=Assert.Single((await ReadLearningAsync(db,Scope,Owner)).Groups);
        Assert.True(learned.Explicit);
        Assert.Equal(def.GroupGid,learned.Group.GroupGid);
        Assert.Equal(2,learned.Group.ContentRev);
        var frozen=Assert.Single(learned.Questions).Snapshot;
        Assert.Equal(def.Choices[0].OptionMemberIds.Select(id=>learned.Group.Members.Single(m=>m.SourceItemId==id).WordId),
            frozen.Options.Select(o=>o.WordId));

        var stale=await SaveAsync(db,Scope,Owner,Request(def with {Title="过期草稿"},1));
        Assert.Equal("stale",stale.Status);
        Assert.Equal(def.Title,stale.Current!.Title);
        Assert.Equal(2,stale.Cursor);
        Assert.Equal(2,stale.GroupRev);
        Assert.False(stale.Committed);
        Assert.Equal("contrast_group",await db.Database.SqlQueryRaw<string>(
            "SELECT operation AS Value FROM recite_changes WHERE account_id='editor' AND seq=2").SingleAsync());

        // Change real current source member content through the existing workspace version model.
        var changedId=def.Choices[0].OptionMemberIds[0];
        var body="""{"category":"word","meaning":"修订义","text":"甲词"}""";
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE recite_items SET body_json={body},rev={3} WHERE account_id={Owner} AND id={changedId}");
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({Owner},{3},'item',{changedId})");
        var changed=Assert.Single((await ReadLearningAsync(db,Scope,Owner)).Groups);
        Assert.Equal(3,changed.Group.ContentRev);
        Assert.Empty(changed.Questions);
        Assert.NotEqual(learned.Group.ContentHash,changed.Group.ContentHash);
        Assert.Equal(2,frozen.ContentRev);
        Assert.Equal(2,frozen.Options.Count);
        var confirmAgain=await PreviewAsync(db,Scope,Owner,Request(def,3,2));
        Assert.Equal("needs-confirmation",confirmAgain.Status);
        Assert.NotEqual(def.Choices[0].ConfirmationHash,confirmAgain.Proposed!.ConfirmationOptions![0].Fingerprint);

        // After a member is hidden, valid remaining group members stay available for
        // self-assessment but that question is no longer offered.
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({Owner},{4},'hide',{changedId})");
        var reduced=Assert.Single((await ReadLearningAsync(db,Scope,Owner)).Groups);
        Assert.Equal(2,reduced.Group.Members.Count);
        Assert.DoesNotContain(reduced.Group.Members,m=>m.SourceItemId==changedId);
        Assert.Empty(reduced.Questions);
        await db.Database.ExecuteSqlInterpolatedAsync($"INSERT INTO recite_changes VALUES({Owner},{5},'hide',{def.MemberIds[1]})");
        Assert.Empty((await ReadLearningAsync(db,Scope,Owner)).Groups);
        Assert.Equal("invalid",(await PreviewAsync(db,Scope,Owner,Request(def,5,2))).Status);

        var deletion=new Edit("delete",def.GroupGid,workspace,5,2,ConfirmDelete:true);
        Assert.Equal("ready",(await PreviewAsync(db,Scope,Owner,deletion)).Status);
        var deleted=await SaveAsync(db,Scope,Owner,deletion);
        Assert.True(deleted.Committed);
        Assert.Equal(6,deleted.Cursor);
        Assert.Equal("deleted",(await SaveAsync(db,Scope,Owner,Request(def,6,6))).Status);
        Assert.Empty((await ReadLearningAsync(db,Scope,Owner)).Groups);
    }

    [Fact]
    public async Task Explicit_group_editor_and_learning_http_routes_are_opt_in_and_authorization_scoped()
    {
        await using var connection=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await connection.OpenAsync();
        var builder=WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.Configuration["Study:EnableContrast"]="true";
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(connection));
        var app=builder.Build();
        await using(app)
        {
            var fixtureKey=System.Security.Cryptography.RandomNumberGenerator.GetBytes(32);
            app.MapStudyContrastLearningReads((_,_)=>Task.FromResult(fixtureKey));
            app.MapStudyContrastEditor((_,_)=>Task.FromResult(fixtureKey),(_,account)=>account.Id==Owner);
            app.MapRoleAliases();
            await app.StartAsync();
            string ownerToken,otherToken,workspace,otherWorkspace;
            Definition def;
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                await SeedAsync(db);
                await EnsureSchemaAsync(db);
                workspace=await Workspace(db,Owner);
                otherWorkspace=await Workspace(db,Other);
                ownerToken=(await Accounts.IssueTokenAsync(db,Owner,Api.Now())).AccessToken;
                otherToken=(await Accounts.IssueTokenAsync(db,Other,Api.Now())).AccessToken;
                def=Build(await ReadEditorAsync(db,Scope,Owner,workspace));
                var otherCatalog=await ReadEditorAsync(db,Scope,Other,otherWorkspace);
                var foreign=def with {MemberIds=[def.MemberIds[0],otherCatalog.ChooseMembers[0].SourceItemId]};
                Assert.Equal("invalid",(await PreviewAsync(db,Scope,Owner,Request(foreign,1))).Status);
                Assert.Equal("not-found",(await PreviewAsync(db,Scope,Owner,Request(def with {WorkspaceId=otherWorkspace},1))).Status);
            }
            using var client=app.GetTestClient();
            const string read="/v1/study/contrast/groups";
            const string editor="/v1/editor/study/contrast/configurations?workspaceId=";
            Assert.Equal(HttpStatusCode.Unauthorized,(await client.GetAsync(read)).StatusCode);
            client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
            Assert.Equal(HttpStatusCode.Forbidden,(await client.GetAsync(editor+workspace)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync("/v1/client/study/contrast/configurations?workspaceId="+workspace)).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden,(await client.PostAsJsonAsync("/v1/editor/study/contrast/save",Request(def,1))).StatusCode);
            var otherRead=JsonNode.Parse(await client.GetStringAsync(read))!;
            Assert.Empty(otherRead["groups"]!.AsArray());

            client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
            Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync(editor+otherWorkspace)).StatusCode);
            var response=await client.PostAsJsonAsync("/v1/editor/study/contrast/preview",Request(def,1));
            Assert.Equal(HttpStatusCode.OK,response.StatusCode);
            var preview=(await response.Content.ReadFromJsonAsync<Preview>())!;
            Assert.Equal("needs-confirmation",preview.Status);
            Assert.True(response.Headers.CacheControl!.Private);
            Assert.True(response.Headers.CacheControl!.NoStore);
            def=Confirm(def,preview);
            var saved=await client.PostAsJsonAsync("/v1/editor/study/contrast/save",Request(def,1));
            Assert.Equal(HttpStatusCode.OK,saved.StatusCode);
            Assert.True((await saved.Content.ReadFromJsonAsync<EditResult>())!.Committed);
            Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync("/v1/editor/study/contrast/save",Request(def,1))).StatusCode);
            var ownerRead=JsonNode.Parse(await client.GetStringAsync(read))!;
            Assert.Equal(2,ownerRead["contentRev"]!.GetValue<int>());
            Assert.Single(ownerRead["groups"]!.AsArray());
            Assert.Equal(3,ownerRead["groups"]![0]!["memberProofs"]!.AsObject().Count);
            Assert.Equal(64,ownerRead["groups"]![0]!["questions"]![0]!["proof"]!.GetValue<string>().Length);
            Assert.Single(JsonNode.Parse(await client.GetStringAsync("/v1/client/study/contrast/groups"))!["groups"]!.AsArray());
            Assert.Single(JsonNode.Parse(await client.GetStringAsync("/v1/editor/study/contrast/groups"))!["groups"]!.AsArray());
            client.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
            Assert.Empty(JsonNode.Parse(await client.GetStringAsync(read))!["groups"]!.AsArray());
        }
    }
}
