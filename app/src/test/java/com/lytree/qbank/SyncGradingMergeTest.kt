package com.lytree.qbank

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ReviewStatus
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class SyncGradingMergeTest {
    private lateinit var db: QBankDb

    @Before
    fun setUp() {
        db = QBankDb(RuntimeEnvironment.getApplication())
        db.ensureSyncSchema()
        val w = db.writableDatabase
        w.insertOrThrow("papers", null, ContentValues().apply {
            put("id", 1); put("name", "卷"); put("gid", "paper-1")
        })
        w.insertOrThrow("questions", null, ContentValues().apply {
            put("id", 10); put("type", "subjective"); put("stem", "题"); put("answer", "参考")
            put("score", 20); put("gid", "question-10")
        })
        w.insertOrThrow("records", null, ContentValues().apply {
            put("id", 20); put("paper_id", 1); put("gid", "record-20"); put("status", "done")
        })
        listOf("paper" to 1L, "question" to 10L, "record" to 20L).forEach { (entity, id) ->
            val gid = when (entity) {
                "paper" -> "paper-1"
                "question" -> "question-10"
                else -> "record-20"
            }
            w.insertOrThrow("sync_gids", null, ContentValues().apply {
                put("entity", entity); put("local_id", id); put("gid", gid)
            })
        }
    }

    @After
    fun tearDown() {
        db.close()
        RuntimeEnvironment.getApplication().deleteDatabase(QBankDb.DB_NAME)
    }

    @Test
    fun payload_question_gid_wins_over_composite_change_gid() {
        assertEquals(
            "question-10",
            SyncEngine.remoteQuestionGid("record-20:question-10", "question-10"),
        )
        assertEquals(
            "question-10",
            SyncEngine.remoteQuestionGid("record-20:question-10", ""),
        )
    }

    @Test
    fun repeated_same_rev_is_idempotent_and_keeps_original_answer() {
        assertTrue(apply(rev = 3, answer = "原始作答", earned = 8.0, source = "server_auto"))
        assertTrue(apply(rev = 3, answer = "重复载荷", earned = 0.0, source = "server_auto"))
        val row = answerRow()
        assertEquals("原始作答", row.userAnswer)
        assertEquals("original-state", row.answerJson)
        assertEquals(8.0, row.earned, 0.0001)
        assertEquals(3, row.serverRev)
        assertEquals("server_auto", row.gradingSource)
    }

    @Test
    fun stale_client_payload_cannot_overwrite_high_rev_human_grade_or_original_answer() {
        apply(rev = 8, answer = "服务端原始作答", earned = 12.5, source = "human", comment = "教师评语")
        assertTrue(apply(rev = 2, answer = "旧客户端答案", earned = 0.0, source = "local", comment = "旧评语"))
        val row = answerRow()
        assertEquals("服务端原始作答", row.userAnswer)
        assertEquals(12.5, row.earned, 0.0001)
        assertEquals("教师评语", row.comment)
        assertEquals("human", row.gradingSource)
        assertEquals(8, row.serverRev)
    }

    @Test
    fun newer_server_rev_can_add_grade_without_rewriting_local_answer() {
        apply(rev = 4, answer = "本机原始作答", earned = 0.0, source = "local")
        assertTrue(apply(rev = 5, answer = "另一设备答案", earned = 16.0, source = "server_confirmed", comment = "确认"))
        val row = answerRow()
        assertEquals("本机原始作答", row.userAnswer)
        assertEquals("original-state", row.answerJson)
        assertEquals(16.0, row.earned, 0.0001)
        assertEquals("确认", row.comment)
        assertEquals(5, row.serverRev)
    }

    @Test
    fun pending_and_partial_flags_round_trip_and_missing_answer_is_not_correct() {
        assertTrue(apply(rev = 1, answer = "", earned = 0.0, source = "local", pending = true))
        val pending = answerRow()
        assertTrue(pending.pending)
        assertFalse(pending.correct)

        assertTrue(apply(rev = 2, answer = "部分", earned = 8.0, source = "server_auto", partial = true))
        val partial = answerRow()
        assertTrue(partial.partial)
        assertFalse(partial.pending)
    }


    @Test
    fun explicitConfirmationRequiresCurrentLocalRevisionAndPreservesOriginal() {
        assertTrue(apply(rev = 8, answer = "服务端原始作答", earned = 12.5, source = "human"))
        db.writableDatabase.execSQL("UPDATE record_answers SET answer_rev=9,self_earned=12.5,grading_source='local_confirmed' WHERE record_id=20 AND question_id=10")
        assertFalse(db.applyRemoteRecordAnswer("record-20","question-10",earned=16.0,reviewStatus="confirmed",
            selfEarned=16.0,rev=10,gradingSource="human"))
        // Ordinary sync must not decide a conflict or advance a dirty local baseline.
        assertEquals(12.5, answerRow().earned, 0.0)
        assertEquals(8, answerRow().serverRev)
        fun resolve(localRev: Int) = db.applyRemoteRecordAnswer(
            recordGid = "record-20", questionGid = "question-10", userAnswer = "不得覆盖原文",
            earned = 18.0, reviewStatus = ReviewStatus.CONFIRMED.code, selfEarned = 18.0,
            rev = 11, gradingSource = "human", confirmedLocalRev = localRev
        )
        assertFalse(resolve(8))
        assertEquals(8, answerRow().serverRev)
        assertEquals(12.5, answerRow().earned, 0.0)
        assertTrue(resolve(9))
        assertEquals(18.0, answerRow().earned, 0.0)
        assertEquals("服务端原始作答", answerRow().userAnswer)
        assertEquals("original-state", answerRow().answerJson)
        assertEquals(11, answerRow().serverRev)
        val header = org.json.JSONObject().put("gid","record-20").put("status","done").put("rev",20)
            .put("score",18).put("fullScore",20).put("gradingStatus","complete").put("gradingSource","human")
            .put("answers", org.json.JSONArray().put(org.json.JSONObject().put("questionGid","question-10").put("rev",11)
                .put("earned",18).put("selfEarned",18).put("pending",false).put("pendingReview",false)))
        assertTrue(db.mirrorRemoteGradingHeader(20, header))
        assertEquals(18.0, db.getRecord(20)!!.score, 0.0)
        header.getJSONArray("answers").getJSONObject(0).put("rev",10)
        header.put("score",12)
        assertFalse(db.mirrorRemoteGradingHeader(20,header))
        assertEquals(18.0, db.getRecord(20)!!.score,0.0)
    }


    @Test
    fun cleanConfirmedAndPendingServerRowsAcceptNewerAuthoritativeGradesButNotLateAiReversion() {
        val gid = "record-20"; val qid = "question-10"
        assertTrue(db.applyRemoteRecordAnswer(gid,qid,userAnswer="原始作答",earned=0.0,full=20.0,
            pendingReview=true,reviewStatus="pending_review",rev=3,gradingSource="server_auto"))
        val report = org.json.JSONObject().put("schemaVersion",3).put("kind","holistic").put("reportMode","simple")
            .put("suggestedScore",16).put("fullScore",20).put("reason","合成").put("model","mock")
            .put("requestedAt",1).put("respondedAt",2).put("advisoryOnly",true)
            .put("answerFingerprint",com.lytree.qbank.data.ai.AiSuggestion.answerFingerprint("原始作答")).toString()
        assertTrue(db.applyRemoteRecordAnswer(gid,qid,earned=0.0,pendingReview=true,reviewStatus="pending_review",
            aiSuggestionJson=report,rev=4,gradingSource="server_auto"))
        assertEquals(report, db.getRecord(20)!!.results.single().aiSuggestionJson)
        assertTrue(db.applyRemoteRecordAnswer(gid,qid,earned=18.0,pendingReview=false,reviewStatus="confirmed",
            selfEarned=18.0,rev=5,gradingSource="human"))
        assertEquals(18.0,db.getRecord(20)!!.results.single().selfEarned!!,0.0)
        assertTrue(db.applyRemoteRecordAnswer(gid,qid,earned=17.0,pendingReview=false,reviewStatus="confirmed",
            selfEarned=17.0,rev=6,gradingSource="human"))
        assertEquals(17.0,db.getRecord(20)!!.results.single().selfEarned!!,0.0)
        assertFalse(db.applyRemoteRecordAnswer(gid,qid,earned=0.0,pendingReview=true,reviewStatus="pending_review",
            aiSuggestionJson=report,rev=7,gradingSource="server_auto"))
        val retained = db.getRecord(20)!!.results.single()
        assertEquals(17.0,retained.selfEarned!!,0.0)
        assertEquals(6,retained.serverRev)
        assertEquals("原始作答",retained.userAnswer)
        assertEquals(report,retained.aiSuggestionJson)
    }

    @Test
    fun exactLocalAcknowledgementMakesRevisionCleanButNewDraftStillBlocksRemote() {
        apply(3,"原始作答",0.0,"local")
        db.writableDatabase.execSQL("UPDATE record_answers SET answer_rev=12 WHERE record_id=20 AND question_id=10")
        assertTrue(db.hasUnsyncedAnswerRevision(20,10,12,3))
        db.acknowledgeRecordAnswer(20,10,11)
        assertTrue(db.hasUnsyncedAnswerRevision(20,10,12,3))
        db.acknowledgeRecordAnswer(20,10,12)
        assertFalse(db.hasUnsyncedAnswerRevision(20,10,12,3))
        assertTrue(db.applyRemoteRecordAnswer("record-20","question-10",earned=16.0,full=20.0,reviewStatus="confirmed",selfEarned=16.0,rev=4,gradingSource="human"))
        assertEquals(16.0,answerRow().earned,0.0)
        assertEquals(4,answerRow().serverRev)
        assertFalse(db.hasUnsyncedAnswerRevision(20,10,12,4))
        db.writableDatabase.execSQL("UPDATE record_answers SET answer_rev=13 WHERE record_id=20 AND question_id=10")
        assertFalse(db.applyRemoteRecordAnswer("record-20","question-10",earned=18.0,full=20.0,reviewStatus="confirmed",selfEarned=18.0,rev=5,gradingSource="human"))
        assertEquals(16.0,answerRow().earned,0.0)
        assertEquals(4,answerRow().serverRev)
    }

    private fun apply(
        rev: Int,
        answer: String,
        earned: Double,
        source: String,
        comment: String = "",
        pending: Boolean = false,
        partial: Boolean = false,
    ): Boolean = db.applyRemoteRecordAnswer(
        recordGid = "record-20",
        questionGid = "question-10",
        userAnswer = answer,
        answerStateJson = if (answer == "原始作答" || answer == "本机原始作答" || answer == "服务端原始作答") {
            "original-state"
        } else {
            null
        },
        earned = earned,
        full = 20.0,
        correct = false,
        pending = pending,
        pendingReview = false,
        reviewStatus = if (source == "human") ReviewStatus.CONFIRMED.code else "pending_review",
        selfEarned = null,
        updatedAt = 1000L + rev,
        partial = partial,
        rev = rev,
        position = 0,
        gradingVersion = "server-v1",
        gradingSource = source,
        gradedAt = 2000L + rev,
        comment = comment,
    )

    private fun answerRow(): AnswerRow = db.writableDatabase.rawQuery(
        """SELECT user_answer, IFNULL(answer_json,''), earned, IFNULL(server_rev,0),
                  IFNULL(grading_source,''), IFNULL(comment,''), IFNULL(pending,0),
                  IFNULL(partial,0), correct
           FROM record_answers WHERE record_id = 20 AND question_id = 10""",
        null,
    ).use { c ->
        assertTrue(c.moveToFirst())
        AnswerRow(
            userAnswer = c.getString(0),
            answerJson = c.getString(1),
            earned = c.getDouble(2),
            serverRev = c.getInt(3),
            gradingSource = c.getString(4),
            comment = c.getString(5),
            pending = c.getInt(6) != 0,
            partial = c.getInt(7) != 0,
            correct = c.getInt(8) != 0,
        )
    }

    private data class AnswerRow(
        val userAnswer: String,
        val answerJson: String,
        val earned: Double,
        val serverRev: Int,
        val gradingSource: String,
        val comment: String,
        val pending: Boolean,
        val partial: Boolean,
        val correct: Boolean,
    )
}
