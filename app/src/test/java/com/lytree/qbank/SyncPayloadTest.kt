package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.SessionItemSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

/** Task 10：Android 上行载荷与跨端草稿 / 复习事件的本地落库。 */
@RunWith(RobolectricTestRunner::class)
class SyncPayloadTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-sync-payload-${System.nanoTime()}")
    private val helper = QBankDb(context)
    private lateinit var db: SQLiteDatabase

    @Before
    fun setUp() {
        dir.mkdirs()
        db = helper.writableDatabase
        db.execSQL("INSERT INTO papers(id, name, profile, source_kind) VALUES(1, '行测卷', 'XINGCE', 'mock')")
        listOf(31L to "A", 32L to "B").forEach { (id, answer) ->
            db.execSQL(
                "INSERT INTO questions(id, type, stem, answer, score) VALUES(?, 'single', ?, ?, 2.0)",
                arrayOf<Any>(id, "题干$id", answer),
            )
        }
    }

    @After
    fun tearDown() {
        helper.close()
        dir.deleteRecursively()
    }

    private fun newSession(): Long = helper.createSession(
        paperId = 1,
        clientSessionId = "cs-sync-1",
        sessionMode = "practice",
        sourceType = "paper",
        preset = "paper_practice",
        settingsJson = """{"timingEnabled":false,"durationMin":0,"order":"paper","feedback":"after_confirm"}""",
        items = listOf(SessionItemSpec(32), SessionItemSpec(31)),
    )

    private fun changeCount(entity: String): Int =
        db.rawQuery("SELECT COUNT(*) FROM change_log WHERE entity = ?", arrayOf(entity))
            .use { if (it.moveToFirst()) it.getInt(0) else 0 }

    @Test
    fun session_items_emit_record_item_changes_with_record_and_question_gid() {
        val rid = newSession()
        assertEquals(2, changeCount("record_item"))
        val gid = helper.gidOf("record", rid)!!
        val payload = helper.recordItemJson(rid, 31)!!
        assertEquals(gid, payload.getString("recordGid"))
        assertEquals(helper.gidOf("question", 31), payload.getString("questionGid"))
        assertEquals(1, payload.getInt("position"))
        assertTrue(
            db.rawQuery("SELECT gid FROM change_log WHERE entity = 'record_item'", null).use { c ->
                val gids = buildList { while (c.moveToNext()) add(c.getString(0)) }
                gids.all { it.contains(":") } && gids.contains("$gid:${helper.gidOf("question", 31)}")
            },
        )
    }

    @Test
    fun draft_save_emits_change_and_remote_never_overwrites_dirty_local() {
        val rid = newSession()
        assertTrue(helper.saveDraftAnswer(rid, 31, """{"text":"本地"}""", clientUpdatedAt = 5_000))
        assertEquals(1, changeCount("draft_answer"))
        val gid = helper.gidOf("record", rid)!!
        assertTrue(
            db.rawQuery("SELECT gid FROM change_log WHERE entity = 'draft_answer'", null).use {
                it.moveToFirst() && it.getString(0).startsWith("$gid:")
            },
        )

        // 服务端更旧：保留本地 dirty 输入。
        helper.applyRemoteDraftAnswer(
            recordGid = gid,
            questionGid = helper.gidOf("question", 31)!!,
            answerJson = """{"text":"云端旧"}""",
            marked = false,
            spentSec = 3,
            rev = 1,
            updatedAt = 4_000,
        )
        assertEquals("本地", org.json.JSONObject(helper.loadDraftAnswers(rid).first().answerJson).getString("text"))

        // 服务端更新但本机仍有未上行草稿：必须保留本机（AC-S6），不能静默换掉用户刚输入的内容。
        helper.applyRemoteDraftAnswer(
            recordGid = gid,
            questionGid = helper.gidOf("question", 31)!!,
            answerJson = """{"text":"云端新"}""",
            marked = true,
            spentSec = 9,
            rev = 2,
            updatedAt = 6_000,
        )
        val row = helper.loadDraftAnswers(rid).first()
        assertEquals("本地", org.json.JSONObject(row.answerJson).getString("text"))
        assertTrue("保留本机时 dirty 不能清", row.dirty)
        assertFalse("云端标记不能覆盖本机编辑", row.marked)
    }

    @Test
    fun remote_review_event_is_idempotent_and_rebuilds_projection() {
        val rid = newSession()
        val recordGid = helper.gidOf("record", rid)!!
        val questionGid = helper.gidOf("question", 31)!!
        val body = """{"action":"result","source":"paper"}"""
        assertTrue(
            helper.applyRemoteReviewEvent(
                eventId = "e1",
                dedupeKey = "result:$recordGid:$questionGid:1",
                eventType = "result",
                outcome = "wrong",
                recordGid = recordGid,
                questionGid = questionGid,
                recordAnswerRev = 1,
                occurredAt = 1_000,
                accountSeq = 1,
                payloadJson = body,
            ),
        )
        assertTrue(
            helper.applyRemoteReviewEvent(
                eventId = "e1",
                dedupeKey = "result:$recordGid:$questionGid:1",
                eventType = "result",
                outcome = "wrong",
                recordGid = recordGid,
                questionGid = questionGid,
                recordAnswerRev = 1,
                occurredAt = 1_000,
                accountSeq = 1,
                payloadJson = body,
            ),
        )
        val count = db.rawQuery("SELECT COUNT(*) FROM review_events", null)
            .use { if (it.moveToFirst()) it.getInt(0) else 0 }
        assertEquals(1, count)
        assertTrue(helper.reviewQuestionIds("weak").contains(31L))
    }

    @Test
    fun delete_record_emits_tombstone_change_and_upload_payload() {
        val rid = newSession()
        val recordGid = helper.gidOf("record", rid)!!
        helper.deleteRecord(rid)

        assertEquals(1, changeCount("record_tombstone"))
        val payload = helper.tombstoneJson(recordGid)
        assertNotNull(payload)
        assertEquals(recordGid, payload!!.getString("recordGid"))
        assertEquals("cs-sync-1", payload.getString("clientSessionId"))
    }

    @Test
    fun review_preference_change_is_emitted() {
        helper.setReviewPreference("includePartialWrong", "false")
        assertEquals("false", helper.reviewPreference("includePartialWrong"))
        assertEquals(1, changeCount("review_preference"))
    }

    @Test
    fun recordHeaderPrecedesChildrenAndRejectedItemRemainsPending() = kotlinx.coroutines.runBlocking {
        val rid = newSession()
        val session = com.lytree.qbank.data.cloud.CloudSync.Session("http://test", "account", "token", 0)
        val batches = mutableListOf<List<String>>()
        var reject = true
        val engine = com.lytree.qbank.data.cloud.SyncEngine(helper, pushTransport = { _, items, _, _ ->
            val entities = (0 until items.length()).map { items.getJSONObject(it).getString("entity") }
            batches += entities
            entities.mapIndexed { index, entity ->
                com.lytree.qbank.data.cloud.CloudSync.PushOutcome(index,
                    if (entity == "record_item" && reject) "rejected" else "applied", rev = 1,
                    error = if (entity == "record_item" && reject) org.json.JSONObject().put("message", "test rejection") else null)
            }
        })
        val first = engine.sync(session, pushOnly = true)
        assertEquals(listOf("record"), batches.first())
        assertEquals(2, batches[1].count { it == "record_item" })
        assertTrue(first.errors.isNotEmpty())
        assertEquals(2, helper.pendingChanges(200, listOf("record_item")).size)
        assertEquals(1, helper.syncRevOf("record", helper.gidOf("record", rid)!!))
        reject = false
        val second = engine.sync(session, pushOnly = true)
        assertTrue(second.errors.isEmpty())
        assertTrue(helper.pendingChanges(200, listOf("record","record_item")).isEmpty())
    }

    @Test
    fun legacyRejectedChildrenAreRequeuedWithoutDuplicatingRecord() {
        val rid = newSession()
        val gid = helper.gidOf("record", rid)!!
        helper.setSyncRev("record", gid, 1)
        helper.markChangesPushed(helper.pendingChanges(200, listOf("record","record_item")).map { it.id })
        helper.prepareRecordSyncQueue()
        assertEquals(2, helper.pendingChanges(200, listOf("record_item")).size)
        assertTrue(helper.pendingChanges(200, listOf("record")).isEmpty())
        helper.prepareRecordSyncQueue()
        assertEquals(2, helper.pendingChanges(200, listOf("record_item")).size)
    }

    @Test
    fun legacyCompletedRecordWithoutOutboxIsQueued() {
        val rid = newSession()
        db.execSQL("UPDATE records SET submitted_at = 1234, status = 'done' WHERE id = ?", arrayOf(rid))
        db.execSQL("DELETE FROM change_log WHERE local_id = ?", arrayOf(rid))
        helper.prepareRecordSyncQueue()
        assertEquals(1, helper.pendingChanges(200, listOf("record")).size)
        assertEquals(2, helper.pendingChanges(200, listOf("record_item")).size)
    }
}
