#if QBANK_CONTRACT_TESTS
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>Task 10：会话 / 草稿 / 复习事件的账号隔离、幂等与冲突语义（真实 SQLite 内存库）。</summary>
public sealed class SessionSyncTests
{
    private const string AccountId = "acc-1";

    private static (QBankDbContext Db, SqliteConnection Connection) NewDb()
    {
        var connection = new SqliteConnection("DataSource=:memory:");
        connection.Open();
        var options = new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite(connection)
            .Options;
        var db = new QBankDbContext(options);
        db.Database.EnsureCreated();
        db.EnsureExtraSchema();
        db.EnsureRecordSessionColumns();
        db.Accounts.Add(new Account
        {
            Id = AccountId,
            Identifier = "tester",
            PasswordHash = "x",
            CreatedAt = 1,
        });
        db.SaveChanges();
        return (db, connection);
    }

    private static JsonElement Json(string raw) => JsonDocument.Parse(raw).RootElement.Clone();

    private static JsonElement Push(string entity, string gid, int baseRev, string payload) =>
        Json($$"""
        {"entity":"{{entity}}","gid":"{{gid}}","baseRev":{{baseRev}},"op":"upsert","payload":{{payload}}}
        """);

    private static JsonElement RecordPayload(
        string clientSessionId = "cs-1", string name = "整卷考试", int startedAt = 1000,
        string fingerprint = "fp-1", string status = "done") => Json($$"""
        {
          "clientSessionId": "{{clientSessionId}}",
          "sessionMode": "exam",
          "sourceType": "paper",
          "preset": "paper_exam",
          "gradingStatus": "not_required",
          "paperGid": "p1",
          "paperName": "行测",
          "name": "{{name}}",
          "mode": "exam",
          "status": "{{status}}",
          "startedAt": {{startedAt}},
          "submittedAt": 2000,
          "durationSec": 60,
          "contentFingerprint": "{{fingerprint}}",
          "lastPosition": 3,
          "settings": {"timingEnabled":true,"durationMin":60,"order":"paper","feedback":"after_submit"},
          "selection": {"kind":"all"}
        }
        """);

    private static async Task SeedRecordAsync(QBankDbContext db, string gid = "r1")
    {
        var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
        var result = await SyncPush.ApplyPushItemAsync(
            db, account, 0, Push("record", gid, 0, RecordPayload().GetRawText()), "dev", 1000);
        Assert.Equal("applied", result.Status);
    }

    [Fact]
    public async Task Old_client_record_without_session_fields_gets_safe_defaults()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            // v20 及更早的客户端只传记录头：没有 sessionMode/sourceType/gradingStatus/settings/selection。
            var old = Json("""
            {
              "paperGid": "p-old", "paperName": "旧卷", "name": "旧客户端的记录",
              "mode": "practice", "status": "done", "startedAt": 10, "submittedAt": 20,
              "score": 1, "fullScore": 2
            }
            """);
            var result = await SyncPush.ApplyPushItemAsync(
                db, account, 0, Push("record", "legacy-r1", 0, old.GetRawText()), "old-dev", 1000);
            Assert.Equal("applied", result.Status);

            var row = await db.Records.SingleAsync(r => r.Gid == "legacy-r1");
            Assert.Equal("exam", row.SessionMode);
            Assert.Equal("paper", row.SourceType);
            Assert.Equal("not_required", row.GradingStatus);
            Assert.Equal("{}", row.SettingsJson);
            Assert.Equal("{}", row.SelectionJson);
            Assert.Equal("旧卷", row.PaperName);
            Assert.Equal(1, row.Score, 3);
        }
    }

    [Fact]
    public async Task Session_fields_roundtrip_and_items_keep_order()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            var record = await SyncPush.ApplyPushItemAsync(db, account, 0,
                Push("record", "r1", 0, RecordPayload().GetRawText()), "dev", 1000);
            Assert.Equal("applied", record.Status);

            var row = await db.Records.SingleAsync(r => r.Gid == "r1");
            Assert.Equal("cs-1", row.ClientSessionId);
            Assert.Equal("exam", row.SessionMode);
            Assert.Equal(3, row.LastPosition);
            Assert.Contains("\"durationMin\":60", row.SettingsJson);

            var first = await SyncPush.ApplyPushItemAsync(db, account, 1,
                Push("record_item", "r1:q2", 0,
                    """{"recordGid":"r1","questionGid":"q2","position":1,"sourcePaperNameSnapshot":"行测"}"""),
                "dev", 1000);
            var second = await SyncPush.ApplyPushItemAsync(db, account, 2,
                Push("record_item", "r1:q1", 0,
                    """{"recordGid":"r1","questionGid":"q1","position":0,"sourcePaperNameSnapshot":"行测"}"""),
                "dev", 1000);
            Assert.Equal("applied", first.Status);
            Assert.Equal("applied", second.Status);

            var items = await db.RecordItems.Where(i => i.RecordGid == "r1")
                .OrderBy(i => i.Position).ToListAsync();
            Assert.Equal(new[] { "q1", "q2" }, items.Select(i => i.QuestionGid));
        }
    }

    [Fact]
    public async Task Web_open_then_submit_reuses_same_record_with_optimistic_lock()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            var opened = await SyncPush.ApplyPushItemAsync(db, account, 0,
                Push("record", "web-cs-1", 0, RecordPayload(status: "ongoing").GetRawText()), "web", 1000);
            Assert.Equal("applied", opened.Status);
            Assert.Equal(1, opened.Rev);

            var submitted = await SyncPush.ApplyPushItemAsync(db, account, 1,
                Push("record", "web-cs-1", 1, RecordPayload().GetRawText()), "web", 2000);
            Assert.Equal("applied", submitted.Status);
            Assert.Equal(2, submitted.Rev);

            var row = await db.Records.SingleAsync(r => r.Gid == "web-cs-1");
            Assert.Equal("done", row.Status);
            Assert.Equal("cs-1", row.ClientSessionId);
        }
    }

    [Fact]
    public async Task Duplicate_client_session_is_idempotent_but_different_content_conflicts()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            await SyncPush.ApplyPushItemAsync(db, account, 0,
                Push("record", "r1", 0, RecordPayload().GetRawText()), "dev", 1000);

            var retry = await SyncPush.ApplyPushItemAsync(db, account, 1,
                Push("record", "r2", 0, RecordPayload().GetRawText()), "dev", 1000);
            Assert.Equal("merged", retry.Status);
            Assert.Equal(1, await db.Records.CountAsync(r => r.AccountId == AccountId));

            var different = await SyncPush.ApplyPushItemAsync(db, account, 2,
                Push("record", "r3", 0, RecordPayload(name: "另一份", fingerprint: "fp-2").GetRawText()), "dev", 1000);
            Assert.Equal("conflict", different.Status);
            Assert.NotNull(different.ServerPayload);
        }
    }

    [Fact]
    public async Task Draft_conflicts_are_per_question_and_explicit_resolution_wins()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            await SeedRecordAsync(db);
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            var longText = new string('长', 5000) + "\n\\ / \"引号\"";

            var d1 = JsonSerializer.Serialize(new
            {
                recordGid = "r1",
                questionGid = "q1",
                answer = new { text = longText },
                marked = true,
                spentSec = 12,
                baseRev = 0,
                localUpdatedAt = 1000,
                deviceId = "dev-a",
            });
            var created = await SyncPush.ApplyPushItemAsync(db, account, 0,
                Push("draft_answer", "r1:q1", 0, d1), "dev-a", 1000);
            Assert.Equal("applied", created.Status);

            var otherQuestion = await SyncPush.ApplyPushItemAsync(db, account, 1,
                Push("draft_answer", "r1:q2", 0,
                    """{"recordGid":"r1","questionGid":"q2","answer":{"value":"B"},"baseRev":0}"""),
                "dev-b", 1000);
            Assert.Equal("applied", otherQuestion.Status);

            var stale = await SyncPush.ApplyPushItemAsync(db, account, 2,
                Push("draft_answer", "r1:q1", 0,
                    """{"recordGid":"r1","questionGid":"q1","answer":{"text":"旧"},"baseRev":0}"""),
                "dev-b", 1001);
            Assert.Equal("conflict", stale.Status);
            Assert.Equal(1, stale.ServerRev);
            var kept = await db.DraftAnswers.AsNoTracking()
                .SingleAsync(d => d.RecordGid == "r1" && d.QuestionGid == "q1");
            var keptText = System.Text.Json.Nodes.JsonNode.Parse(kept.AnswerJson)!["text"]!.GetValue<string>();
            Assert.Equal(longText, keptText);

            var useCloud = await SyncPush.ApplyPushItemAsync(db, account, 3,
                Push("draft_answer", "r1:q1", 0,
                    """{"recordGid":"r1","questionGid":"q1","answer":{"text":"旧"},"baseRev":0,"resolution":"use_cloud"}"""),
                "dev-b", 1002);
            Assert.Equal("merged", useCloud.Status);

            var useLocal = await SyncPush.ApplyPushItemAsync(db, account, 4,
                Push("draft_answer", "r1:q1", 0,
                    """{"recordGid":"r1","questionGid":"q1","answer":{"text":"本地"},"baseRev":0,"resolution":"use_local"}"""),
                "dev-b", 1003);
            Assert.Equal("applied", useLocal.Status);

            var row = await db.DraftAnswers.SingleAsync(d => d.RecordGid == "r1" && d.QuestionGid == "q1");
            Assert.Contains("本地", row.AnswerJson);
            Assert.Equal(2, row.Rev);
            var q2 = await db.DraftAnswers.SingleAsync(d => d.RecordGid == "r1" && d.QuestionGid == "q2");
            Assert.Contains("B", q2.AnswerJson);
        }
    }

    [Fact]
    public async Task Review_events_are_account_scoped_and_idempotent()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            await SeedRecordAsync(db);
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            db.Accounts.Add(new Account { Id = "acc-2", Identifier = "other", PasswordHash = "x" });
            await db.SaveChangesAsync();
            var other = await db.Accounts.SingleAsync(a => a.Id == "acc-2");

            var raw = """
            {"eventId":"e1","eventType":"result","outcome":"wrong","occurredAt":1500,
             "recordGid":"r1","questionGid":"q1","recordAnswerRev":1,
             "dedupeKey":"result:r1:q1:1","payload":{"action":"result","source":"paper"}}
            """;
            var first = await SyncPush.ApplyPushItemAsync(db, account, 0, Push("review_event", "e1", 0, raw), "dev", 2000);
            Assert.Equal("applied", first.Status);

            var duplicate = await SyncPush.ApplyPushItemAsync(db, account, 1, Push("review_event", "e1", 0, raw), "dev", 2000);
            Assert.Equal("applied", duplicate.Status);
            Assert.Equal(0, duplicate.Seq);
            Assert.Equal(1, await db.ReviewEvents.CountAsync());

            var second = await SyncPush.ApplyPushItemAsync(db, account, 2, Push("review_event", "e2", 0,
                """
                {"eventId":"e2","eventType":"manual_override","outcome":"skipped","occurredAt":1600,
                 "recordGid":"r1","questionGid":"q1","actionId":"a1",
                 "dedupeKey":"manual:r1:q1:a1","payload":{"action":"suspend","source":"paper"}}
                """), "dev", 2000);
            Assert.Equal("applied", second.Status);

            var seqs = await db.ReviewEvents.OrderBy(e => e.AccountSeq).Select(e => e.AccountSeq).ToListAsync();
            Assert.Equal(new long[] { 1, 2 }, seqs);

            var foreign = await SyncPush.ApplyPushItemAsync(db, other, 0, Push("review_event", "e1", 0, raw), "dev", 2000);
            Assert.Equal("rejected", foreign.Status);
        }
    }

    [Fact]
    public async Task Offline_answer_keeps_original_question_without_current_paper()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            await SeedRecordAsync(db);
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            var result = await SyncPush.ApplyPushItemAsync(db, account, 1, Push("record_answer", "q1", 0,
                """{"recordGid":"r1","questionSnapshot":{"stem":"作答时的题干","answer":"A","type":"single"}}"""),
                "dev", 1000);
            Assert.Equal("applied", result.Status);
            var frozen = await db.RecordQuestionSnapshots.SingleAsync();
            Assert.Equal("作答时的题干", Json(frozen.ContentJson).GetProperty("stem").GetString());
            var change = await db.Changes.SingleAsync(c => c.Entity == "record_answer");
            var expanded = await SyncPush.LoadChangePayloadAsync(db, AccountId, change.Entity, change.Gid);
            Assert.Equal("作答时的题干", JsonSerializer.SerializeToElement(expanded)
                .GetProperty("questionSnapshot").GetProperty("stem").GetString());
            Assert.Empty(await db.Questions.ToListAsync());
        }
    }

    [Fact]
    public async Task Tombstone_hides_record_children_and_appends_withdraw()
    {
        var (db, connection) = NewDb();
        await using (db)
        await using (connection)
        {
            await SeedRecordAsync(db);
            var account = await db.Accounts.SingleAsync(a => a.Id == AccountId);
            await SyncPush.ApplyPushItemAsync(db, account, 1, Push("record_answer", "q1", 0,
                """{"recordGid":"r1","questionGid":"q1","userAnswer":"A","correct":false,"full":1}"""),
                "dev", 1000);
            await SyncPush.ApplyPushItemAsync(db, account, 2, Push("review_event", "e1", 0,
                """
                {"eventId":"e1","eventType":"result","outcome":"wrong","occurredAt":1500,
                 "recordGid":"r1","questionGid":"q1","recordAnswerRev":1,
                 "dedupeKey":"result:r1:q1:1","payload":{"action":"result","source":"paper"}}
                """), "dev", 2000);

            var result = await SyncPush.ApplyPushItemAsync(db, account, 3,
                Push("record_tombstone", "r1", 0, """{"recordGid":"r1","deletedAt":3000,"clientSessionId":"cs-1"}"""),
                "dev", 3000);
            Assert.Equal("applied", result.Status);

            Assert.False(await db.Records.AnyAsync(r => r.Gid == "r1"));
            Assert.False(await db.RecordAnswers.AnyAsync(a => a.RecordGid == "r1"));
            Assert.True(await db.RecordTombstones.AnyAsync(t => t.RecordGid == "r1"));
            Assert.True(await db.Records.IgnoreQueryFilters().AnyAsync(r => r.Gid == "r1"));
            Assert.True(await db.RecordAnswers.IgnoreQueryFilters().AnyAsync(a => a.RecordGid == "r1"));
            var withdraw = await db.ReviewEvents.SingleAsync(e => e.DedupeKey == "withdraw:r1:q1");
            Assert.Equal("withdrawn", withdraw.EventType);
            Assert.Equal(2, withdraw.AccountSeq);
        }
    }
}
#endif
