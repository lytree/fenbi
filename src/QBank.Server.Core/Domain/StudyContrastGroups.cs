using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using static QBank.Server.Domain.StudyContrastContent;

namespace QBank.Server.Domain;

/// <summary>Explicit M5 word groups over current workspace IDs. No editor or sync route is enabled here.</summary>
public static class StudyContrastGroups
{
    public const string Table = "study_contrast_groups";
    private static readonly JsonSerializerOptions Json = JsonSerializerOptions.Web;
    // Provision only after the existing recite workspace schema exists; M5 activation must
    // wire this upgrade for previously migrated accounts too. Never run DDL on learning GET.
    private const string Schema = """
        CREATE TABLE IF NOT EXISTS study_contrast_groups(
            account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            workspace_id TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            rev BIGINT NOT NULL,
            deleted_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY(account_id,id),
            FOREIGN KEY(account_id,workspace_id) REFERENCES recite_workspaces(account_id,id) ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS ix_study_contrast_groups_workspace
            ON study_contrast_groups(account_id,workspace_id,deleted_at);
        """;

    public sealed record ChoiceDefinition(string ChoiceId, string Stem, string[] OptionMemberIds,
        string CorrectMemberId, string Explanation, bool Confirmed, string? ConfirmationHash = null);
    public sealed record Definition(string GroupGid, string WorkspaceId, string Title, string? DirectoryId,
        string[] TagIds, string[] MemberIds, ChoiceDefinition[] Choices);
    public sealed record Edit(string Action, string GroupGid, string WorkspaceId, long ExpectedCursor,
        long ExpectedGroupRev, Definition? Definition = null, bool ConfirmDelete = false);
    public sealed record StoredRow(string Id, string WorkspaceId, string Body, long Rev, long DeletedAt);
    public sealed record Issue(string Code, string? ItemId = null);
    public sealed record Question(string ChoiceId, ChoiceSnapshot Snapshot, string ConfirmationHash, string? Proof = null);
    public sealed record Confirmation(string ChoiceId, string Fingerprint, ChoiceSnapshot Candidate);
    public sealed record Projection(Group? Group, IReadOnlyList<Question> Questions, IReadOnlyList<Issue> Issues,
        IReadOnlyList<Confirmation>? ConfirmationOptions = null);
    public sealed record Preview(string Status, long Cursor, long GroupRev, Definition? Current, Projection? Proposed);
    public sealed record EditResult(string Status, long Cursor, long GroupRev, Definition? Current,
        Projection? Proposed, bool Committed = false);
    public sealed record WorkspaceData(WorkspaceInfo Space, IReadOnlyList<FolderInfo> Folders,
        IReadOnlyList<LabelInfo> Labels, IReadOnlyList<EntryInfo> Entries);
    public sealed record EditorRow(string GroupGid, long Rev, Definition? Definition, Projection? Projection);
    public sealed record EditorCatalog(string Status, long Cursor, WorkspaceInfo? Workspace,
        IReadOnlyList<FolderInfo> Folders, IReadOnlyList<LabelInfo> Labels,
        IReadOnlyList<Member> ChooseMembers, IReadOnlyList<EditorRow> Groups);
    public sealed record LearningGroup(Group Group, IReadOnlyList<Question> Questions, bool Explicit,
        IReadOnlyDictionary<string,string>? MemberProofs = null);
    public sealed record LearningCatalog(string Source, long ContentRev, string Status, IReadOnlyList<LearningGroup> Groups,
        int UnmappedCount);

    public static Task EnsureSchemaAsync(QBankDbContext db, CancellationToken ct = default) =>
        db.Database.ExecuteSqlRawAsync(Schema, ct);

    private static bool Text(string? value, int max, bool empty = false) =>
        value is not null && value.Length <= max && (empty || !string.IsNullOrWhiteSpace(value));
    private static bool Gid(string? value) => Guid.TryParseExact(value, "D", out var id) &&
        id != Guid.Empty && id.ToString("D") == value;
    private static bool UniqueIds(string[]? ids, int min, int max) => ids is not null &&
        ids.Length >= min && ids.Length <= max && ids.All(id => Text(id, 160)) &&
        ids.Distinct(StringComparer.Ordinal).Count() == ids.Length;

    private static Definition? StoredDefinition(string body)
    {
        try { return JsonSerializer.Deserialize<Definition>(body, Json); }
        catch (JsonException) { return null; }
    }

    private static string[]? Path(WorkspaceData data, string? directoryId)
    {
        if (directoryId is null) return [];
        var folders = data.Folders.ToDictionary(f => f.Id, StringComparer.Ordinal);
        var path = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        while (directoryId is not null)
        {
            if (!seen.Add(directoryId) || !folders.TryGetValue(directoryId, out var folder) ||
                folder.WorkspaceId != data.Space.Id) return null;
            path.Add(folder.Name);
            directoryId = folder.ParentId;
        }
        path.Reverse();
        return path.ToArray();
    }

    /// <summary>Read-only preview/validation. Stale memberships are filtered in a learning read,
    /// while an editor must resolve every issue before an explicit save can be committed.</summary>
    public static Projection Project(string spaceId, string accountId, long cursor,
        WorkspaceData data, Definition definition)
    {
        var issues = new List<Issue>();
        Projection Invalid(string code) => new(null, [], [new(code)]);
        if (definition is null || !Gid(definition.GroupGid) || definition.WorkspaceId != data.Space.Id ||
            data.Space.Kind != "words" || data.Space.Archived || !Text(definition.Title,160) ||
            !UniqueIds(definition.MemberIds,2,100) || !UniqueIds(definition.TagIds,0,100) ||
            definition.Choices is null || definition.Choices.Length > 100)
            return Invalid("INVALID_GROUP");

        var path = Path(data, definition.DirectoryId);
        if (path is null) return Invalid("DIRECTORY_UNAVAILABLE");
        if (definition.TagIds.Any(id => !data.Labels.Any(t=>t.Id==id && t.WorkspaceId==data.Space.Id)))
            return Invalid("TAG_UNAVAILABLE");

        var memberMap = data.Entries.Where(e=>e.WorkspaceId==data.Space.Id)
            .Select(e=>ProjectWorkspaceMember(spaceId,accountId,e)).OfType<Member>()
            .ToDictionary(m=>m.SourceItemId,StringComparer.Ordinal);
        var members = new List<Member>();
        foreach (var id in definition.MemberIds)
            if (memberMap.TryGetValue(id,out var member)) members.Add(member);
            else issues.Add(new("MEMBER_UNAVAILABLE",id));
        if (members.Count<2) return new(null,[],issues.Append(new("TOO_FEW_MEMBERS")).ToArray());
        var memberIds = members.ToDictionary(m=>m.SourceItemId,m=>m.WordId,StringComparer.Ordinal);
        // Fingerprint spans metadata, selected member order, frozen displayed dictionary text,
        // and human-authored questions. Workspace cursor is the monotonically revised counter.
        var fullPath = path.Append(definition.Title.Trim()).ToArray();
        var hash = ContentVersioning.DocumentHash(JsonSerializer.Serialize(
            new { Definition=definition, Library=data.Space.Name, Path=fullPath, Members=members },Json));
        var group = new Group(definition.GroupGid,cursor,hash,"workspace",data.Space.Name,
            Array.AsReadOnly(fullPath),members.AsReadOnly());
        var questions = new List<Question>();
        var confirmationOptions = new List<Confirmation>();
        var choiceIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var choice in definition.Choices)
        {
            if (choice is null || !Gid(choice.ChoiceId) || !choiceIds.Add(choice.ChoiceId) ||
                !Text(choice.Stem,4096) || !Text(choice.Explanation,4096,true) ||
                !UniqueIds(choice.OptionMemberIds,2,8) || !Text(choice.CorrectMemberId,160))
            {
                issues.Add(new("INVALID_CHOICE",choice?.ChoiceId));
                continue;
            }

            if (!choice.OptionMemberIds.All(memberIds.ContainsKey) ||
                !choice.OptionMemberIds.Contains(choice.CorrectMemberId,StringComparer.Ordinal))
            {
                issues.Add(new("CHOICE_MEMBER_UNAVAILABLE",choice.ChoiceId)); continue;
            }
            try
            {
                var snapshot = FreezeChoice(group,choice.Stem,
                    choice.OptionMemberIds.Select(id=>memberIds[id]).ToArray(),
                    memberIds[choice.CorrectMemberId],choice.Explanation,true);
                // Human confirmation is bound to the exact stem, order, solution and
                // currently displayed word meanings. An edit/hide cannot silently create
                // a new human-confirmed question; the editor must preview and reconfirm.
                var confirmation=ContentVersioning.DocumentHash(JsonSerializer.Serialize(new
                {
                    choice.ChoiceId,choice.Stem,choice.Explanation,choice.CorrectMemberId,
                    Members=choice.OptionMemberIds.Select(id=>memberMap[id]).ToArray()
                },Json));
                if (!choice.Confirmed || choice.ConfirmationHash!=confirmation)
                {
                    issues.Add(new("CONFIRMATION_REQUIRED",choice.ChoiceId));
                    confirmationOptions.Add(new(choice.ChoiceId,confirmation,snapshot));
                }
                else questions.Add(new(choice.ChoiceId,snapshot,confirmation));
            }
            catch(ArgumentException)
            {
                issues.Add(new("CHOICE_AMBIGUOUS_OR_LEAKS_ANSWER",choice.ChoiceId));
            }
        }
        return new(group,questions.AsReadOnly(),issues.AsReadOnly(),confirmationOptions.AsReadOnly());
    }

    private static async Task<bool> HasTableAsync(QBankDbContext db,string table,CancellationToken ct)
    {
        // Whitelist known internal names; name is a value, not injectable SQL.
        if (table is not (Table or "recite_migrations")) throw new ArgumentException(nameof(table));
        var query = db.Database.IsSqlite()
            ? db.Database.SqlQuery<long>($"SELECT count(*) AS \"Value\" FROM sqlite_master WHERE type='table' AND name={table}")
            : db.Database.SqlQuery<long>($"SELECT count(*) AS \"Value\" FROM pg_catalog.pg_class WHERE oid=to_regclass({table})");
        return await query.SingleAsync(ct)>0;
    }

    private static async Task<bool> MigratedAsync(QBankDbContext db,string owner,CancellationToken ct) =>
        await HasTableAsync(db,"recite_migrations",ct) &&
        await db.Database.SqlQuery<int>($"SELECT 1 AS \"Value\" FROM recite_migrations WHERE account_id={owner} AND source='v2'").AnyAsync(ct);
    private static Task<long> CursorAsync(QBankDbContext db,string owner,CancellationToken ct) =>
        db.Database.SqlQuery<long>($"SELECT COALESCE(MAX(seq),0) AS \"Value\" FROM recite_changes WHERE account_id={owner}").SingleAsync(ct);

    private static Task<StoredRow?> FindAsync(QBankDbContext db,string owner,string gid,CancellationToken ct) =>
        db.Database.SqlQuery<StoredRow>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",payload_json AS "Body",rev AS "Rev",deleted_at AS "DeletedAt"
            FROM study_contrast_groups WHERE account_id={owner} AND id={gid}
            """).SingleOrDefaultAsync(ct);

    private static Task<List<StoredRow>> RowsAsync(QBankDbContext db,string owner,string? workspace,CancellationToken ct) =>
        workspace is null
        ? db.Database.SqlQuery<StoredRow>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",payload_json AS "Body",rev AS "Rev",deleted_at AS "DeletedAt"
            FROM study_contrast_groups WHERE account_id={owner} ORDER BY id
            """).ToListAsync(ct)
        : db.Database.SqlQuery<StoredRow>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",payload_json AS "Body",rev AS "Rev",deleted_at AS "DeletedAt"
            FROM study_contrast_groups WHERE account_id={owner} AND workspace_id={workspace} ORDER BY id
            """).ToListAsync(ct);

    private static async Task<WorkspaceData?> WorkspaceAsync(QBankDbContext db,string owner,string workspace,CancellationToken ct)
    {
        var space=await db.Database.SqlQuery<WorkspaceInfo>($"""
            SELECT w.id AS "Id",w.kind AS "Kind",w.name AS "Name",
              COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=w.account_id
                AND c.entity_id=w.id AND c.operation IN ('archive','restore') ORDER BY seq DESC LIMIT 1),'')='archive' AS "Archived"
            FROM recite_workspaces w WHERE w.account_id={owner} AND w.id={workspace} AND w.kind='words'
            """).SingleOrDefaultAsync(ct);
        if(space is null) return null;
        var folders=await db.Database.SqlQuery<FolderInfo>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",parent_id AS "ParentId",name AS "Name"
            FROM recite_directories WHERE account_id={owner} AND workspace_id={workspace} ORDER BY position,id
            """).ToListAsync(ct);
        var labels=await db.Database.SqlQuery<LabelInfo>($"""
            SELECT id AS "Id",workspace_id AS "WorkspaceId",name AS "Name"
            FROM recite_tags WHERE account_id={owner} AND workspace_id={workspace} ORDER BY position,id
            """).ToListAsync(ct);
        var entries=await db.Database.SqlQuery<EntryInfo>($"""
            SELECT i.id AS "Id",i.workspace_id AS "WorkspaceId",i.directory_id AS "DirectoryId",
              i.title AS "Title",i.body_json AS "Body",
              COALESCE((SELECT operation FROM recite_changes c WHERE c.account_id=i.account_id
                AND c.entity_id=i.id AND c.operation IN ('hide','show') ORDER BY seq DESC LIMIT 1),'')='hide' AS "Hidden"
            FROM recite_items i WHERE i.account_id={owner} AND i.workspace_id={workspace} ORDER BY position,id
            """).ToListAsync(ct);
        return new(space,folders,labels,entries);
    }

    private static async Task<Preview> CheckAsync(QBankDbContext db,string spaceId,string owner,
        Edit edit,CancellationToken ct)
    {
        if (!Gid(edit.GroupGid) || !Text(edit.WorkspaceId,160) || edit.ExpectedCursor<0 ||
            edit.ExpectedGroupRev<0 || edit.Action is not ("upsert" or "delete"))
            return new("invalid",0,0,null,null);
        if (!await MigratedAsync(db,owner,ct) || !await HasTableAsync(db,Table,ct))
            return new("unavailable",0,0,null,null);

        var cursor=await CursorAsync(db,owner,ct);
        var current=await FindAsync(db,owner,edit.GroupGid,ct);
        if(current is not null && current.WorkspaceId!=edit.WorkspaceId)
            return new("not-found",cursor,0,null,null);
        var definition=current is not null ? StoredDefinition(current.Body):null;
        var rev=current?.Rev??0;
        var data=await WorkspaceAsync(db,owner,edit.WorkspaceId,ct);
        if (data is null) return new("not-found",cursor,0,null,null);
        if (cursor!=edit.ExpectedCursor || rev!=edit.ExpectedGroupRev)
            return new("stale",cursor,rev,definition,null);
        if (current?.DeletedAt>0)
            return new("deleted",cursor,rev,definition,null);

        if(edit.Action=="delete")
            return current is null || !edit.ConfirmDelete
                ? new("invalid",cursor,rev,definition,null)
                : new("ready",cursor,rev,definition,null);
        if (edit.Definition is not { } proposed || proposed.GroupGid!=edit.GroupGid ||
            proposed.WorkspaceId!=edit.WorkspaceId)
            return new("invalid",cursor,rev,definition,null);
        var projection=Project(spaceId,owner,cursor,data,proposed);
        var status=projection.Group is null ? "invalid" : projection.Issues.Count==0 ? "ready" :
            projection.Issues.All(i=>i.Code=="CONFIRMATION_REQUIRED") ? "needs-confirmation":"invalid";
        return new(status,
            cursor,rev,definition,projection);
    }

    public static async Task<Preview> PreviewAsync(QBankDbContext db,string spaceId,string owner,Edit edit,
        CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(spaceId);
        ArgumentException.ThrowIfNullOrWhiteSpace(owner);
        await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable,ct);
        var preview=await CheckAsync(db,spaceId,owner,edit,ct);
        // No inserts/update/cursor changes in a preview.
        await tx.RollbackAsync(ct);
        return preview;
    }

    public static async Task<EditResult> SaveAsync(QBankDbContext db,string spaceId,string owner,Edit edit,
        CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(spaceId);
        ArgumentException.ThrowIfNullOrWhiteSpace(owner);
        // Serialize with the existing workspace editor's row lock and cursor allocation.
        await using var tx=await db.Database.BeginTransactionAsync(ct);
        if (!await MigratedAsync(db,owner,ct)) return new("unavailable",0,0,null,null);
        if (!db.Database.IsSqlite())
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                SELECT source FROM recite_migrations WHERE account_id={owner} AND source='v2' FOR UPDATE
                """,ct);
        var preview=await CheckAsync(db,spaceId,owner,edit,ct);
        if (preview.Status!="ready")
            return new(preview.Status,preview.Cursor,preview.GroupRev,preview.Current,preview.Proposed);
        var next=checked(preview.Cursor+1);
        if(edit.Action=="delete")
        {
            var changed=await db.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE study_contrast_groups SET rev={next},deleted_at={Api.Now()}
                WHERE account_id={owner} AND id={edit.GroupGid} AND rev={edit.ExpectedGroupRev} AND deleted_at=0
                """,ct);
            if(changed!=1) return new("stale",preview.Cursor,preview.GroupRev,preview.Current,null);
        }
        else
        {
            var body=JsonSerializer.Serialize(edit.Definition,Json);
            if(body.Length>262144) return new("invalid",preview.Cursor,preview.GroupRev,preview.Current,null);
            var changed=await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO study_contrast_groups(account_id,id,workspace_id,payload_json,rev)
                  VALUES({owner},{edit.GroupGid},{edit.WorkspaceId},{body},{next})
                ON CONFLICT(account_id,id) DO UPDATE SET payload_json=excluded.payload_json,rev=excluded.rev
                  WHERE study_contrast_groups.rev={edit.ExpectedGroupRev} AND study_contrast_groups.deleted_at=0
                    AND study_contrast_groups.workspace_id=excluded.workspace_id
                """,ct);
            if(changed!=1) return new("stale",preview.Cursor,preview.GroupRev,preview.Current,null);
        }
        // Old workspace changes readers ignore this operation and just advance the cursor;
        // no fake item, folder, or deletion enters their contract.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO recite_changes VALUES({owner},{next},'contrast_group',{edit.GroupGid})
            """,ct);
        await tx.CommitAsync(ct);
        // Re-read never required for successful acknowledgement; local editor then refreshes.
        return new("saved",next,next,edit.Action=="delete"?preview.Current:edit.Definition,null,true);
    }

    public static async Task<EditorCatalog> ReadEditorAsync(QBankDbContext db,string spaceId,string owner,
        string workspace,CancellationToken ct = default)
    {
        await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable,ct);
        if(!await MigratedAsync(db,owner,ct)||!await HasTableAsync(db,Table,ct))
            return new("unavailable",0,null,[],[],[],[]);
        var data=await WorkspaceAsync(db,owner,workspace,ct);
        if(data is null) return new("not-found",0,null,[],[],[],[]);
        var cursor=await CursorAsync(db,owner,ct);
        var rows=await RowsAsync(db,owner,workspace,ct);
        var groups=rows.Where(r=>r.DeletedAt==0).Select(row=>{
            var def=StoredDefinition(row.Body);
            return new EditorRow(row.Id,row.Rev,def,def is null?null:Project(spaceId,owner,cursor,data,def));
        }).ToArray();
        var members=data.Entries.Select(e=>ProjectWorkspaceMember(spaceId,owner,e)).OfType<Member>().ToArray();
        await tx.CommitAsync(ct);
        return new("ready",cursor,data.Space,data.Folders,data.Labels,members,groups);
    }

    public static async Task<LearningCatalog> ReadLearningAsync(QBankDbContext db,string spaceId,string owner,
        CancellationToken ct = default)
    {
        // Both independently read snapshots must share the exact workspace cursor. A concurrent
        // workspace update retries instead of mixing inferred and explicit content versions.
        for(var attempt=0;attempt<3;attempt++)
        {
            var inferred=await ReadCurrentAsync(db,spaceId,owner,ct);
            if(inferred.Source!="workspace")
                return new(inferred.Source,inferred.ContentRev,inferred.Status,
                    inferred.Groups.Select(g=>new LearningGroup(g,[],false)).ToArray(),inferred.UnmappedCount);
            await using var tx=await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable,ct);
            if(!await MigratedAsync(db,owner,ct)||await CursorAsync(db,owner,ct)!=inferred.ContentRev)
                continue;
            if(!await HasTableAsync(db,Table,ct))
                return new(inferred.Source,inferred.ContentRev,inferred.Status,
                    inferred.Groups.Select(g=>new LearningGroup(g,[],false)).ToArray(),inferred.UnmappedCount);
            var rows=await RowsAsync(db,owner,null,ct);
            // A manually adopted inferred gid may be edited or tombstoned explicitly; never
            // resurrect its inferred version when no valid explicit memberships remain.
            var overridden=rows.Select(r=>r.Id).ToHashSet(StringComparer.Ordinal);
            var groups=inferred.Groups.Where(g=>!overridden.Contains(g.GroupGid))
                .Select(g=>new LearningGroup(g,[],false)).ToList();
            var dataByWorkspace=new Dictionary<string,WorkspaceData?>(StringComparer.Ordinal);
            foreach(var row in rows.Where(r=>r.DeletedAt==0))
            {
                if(!dataByWorkspace.TryGetValue(row.WorkspaceId,out var data))
                    dataByWorkspace[row.WorkspaceId]=data=await WorkspaceAsync(db,owner,row.WorkspaceId,ct);
                if(data is null||StoredDefinition(row.Body) is not {} definition) continue;
                var projected=Project(spaceId,owner,inferred.ContentRev,data,definition);
                if(projected.Group is {} group)
                    groups.Add(new(group,projected.Questions,true));
            }
            await tx.CommitAsync(ct);
            return new("workspace",inferred.ContentRev,groups.Count==0?"empty":"ready",groups.AsReadOnly(),inferred.UnmappedCount);
        }
        return new("workspace",0,"stale",[],0);
    }
}
