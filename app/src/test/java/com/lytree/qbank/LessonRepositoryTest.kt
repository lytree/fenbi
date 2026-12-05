package com.lytree.qbank

import android.content.Context
import org.robolectric.RuntimeEnvironment
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonBookmark
import com.lytree.qbank.data.model.LessonInk
import com.lytree.qbank.data.model.LessonSessions
import com.lytree.qbank.data.model.LessonState
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.engine.LessonScripts
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class LessonRepositoryTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private lateinit var db: QBankDb

    @Before
    fun setUp() {
        context.deleteDatabase(QBankDb.DB_NAME)
        db = QBankDb(context)
        db.writableDatabase.execSQL("INSERT INTO records(id, name, status) VALUES(101, 'r1', 'done')")
        db.writableDatabase.execSQL("INSERT INTO records(id, name, status) VALUES(202, 'r2', 'done')")
    }

    @After
    fun tearDown() {
        db.close()
        context.deleteDatabase(QBankDb.DB_NAME)
    }

    private fun script(qid: Long = 7) = LessonScripts.defaultOutline(
        com.lytree.qbank.data.model.Question(
            id = qid, answer = "A",
            options = listOf(com.lytree.qbank.data.model.Option("A", "甲"))
        )
    )

    @Test
    fun script_upsert_delete_does_not_delete_personal_state() {
        val saved = script()
        db.upsertLessonScript(saved)
        assertEquals(saved.toJsonString(), db.getLessonScript(7)?.toJsonString())
        db.saveLessonState(LessonState(LessonSessions.standalone(7), 7, "answer", setOf("stem", "answer")))
        db.deleteLessonScript(7)
        assertNull(db.getLessonScript(7))
        assertNotNull(db.getLessonState("standalone:7", 7))
    }

    @Test
    fun record_and_standalone_states_are_isolated_and_bookmarks_round_trip() {
        db.saveLessonState(LessonState(
            "record:101", 7, "answer", setOf("stem", "answer"),
            listOf(LessonBookmark("answer", "重点", 5))
        ))
        db.saveLessonState(LessonState("record:202", 7, "stem", setOf("stem")))
        db.saveLessonState(LessonState("standalone:7", 7, "analysis", setOf("stem", "answer", "analysis")))

        val first = db.getLessonState("record:101", 7)!!
        assertEquals("answer", first.currentStepId)
        assertEquals(setOf("stem", "answer"), first.viewedStepIds)
        assertEquals("重点", first.bookmarks.single().label)
        assertEquals("stem", db.getLessonState("record:202", 7)!!.currentStepId)
        assertEquals("analysis", db.getLessonState("standalone:7", 7)!!.currentStepId)
    }

    @Test
    fun inks_are_isolated_by_session_step_and_anchor() {
        val ink = LessonInk("record:101", 7, "stem", LessonSessions.ANCHOR_STEM, "v1", "[[1,2]]", 10)
        db.saveLessonInk(ink)
        db.saveLessonInk(ink.copy(stepId = "answer", anchorType = LessonSessions.ANCHOR_STEP_CARD, strokesJson = "[[3,4]]"))
        db.saveLessonInk(ink.copy(sessionKey = "record:202", strokesJson = "[[5,6]]"))

        assertEquals("[[1,2]]", db.getLessonInk("record:101", 7, "stem", "stem")!!.strokesJson)
        assertEquals("[[3,4]]", db.getLessonInk("record:101", 7, "answer", "stepCard")!!.strokesJson)
        assertEquals("[[5,6]]", db.getLessonInk("record:202", 7, "stem", "stem")!!.strokesJson)
        assertEquals(2, db.listLessonInksForSession("record:101").size)

        // AC-18：两个记录与独立会话在第 2/5 步的书签、笔迹、已看状态分别覆盖写回。
        listOf("record:101", "record:202", "standalone:7").forEachIndexed { i, session ->
            db.saveLessonState(LessonState(
                session, 7, "s5", setOf("s1", "s2", "s5"),
                listOf(LessonBookmark("s2", "会话$i-2", 1), LessonBookmark("s5", "会话$i-5", 2))
            ))
            db.saveLessonInk(LessonInk(session, 7, "s2", "stepCard", "v1", "[[${i + 1},2]]", 1))
            db.saveLessonInk(LessonInk(session, 7, "s5", "stepCard", "v1", "[[${i + 1},5]]", 2))
        }
        listOf("record:101", "record:202", "standalone:7").forEachIndexed { i, session ->
            val state = db.getLessonState(session, 7)!!
            assertEquals("s5", state.currentStepId)
            assertEquals(listOf("会话$i-2", "会话$i-5"), state.bookmarks.map { it.label })
            assertEquals("[[${i + 1},2]]", db.getLessonInk(session, 7, "s2", "stepCard")!!.strokesJson)
            assertEquals("[[${i + 1},5]]", db.getLessonInk(session, 7, "s5", "stepCard")!!.strokesJson)
        }
        assertThrows(IllegalArgumentException::class.java) {
            db.saveLessonInk(ink.copy(sessionKey = "record:0"))
        }
        assertThrows(Exception::class.java) {
            db.saveLessonInk(ink.copy(strokesJson = "not-json"))
        }
    }

    @Test
    fun deleted_step_state_and_ink_remain_orphaned_but_are_not_reassigned() {
        val session = LessonSessions.standalone(7)
        db.saveLessonState(LessonState(
            session, 7, "removed-step", setOf("stem", "removed-step"),
            listOf(LessonBookmark("removed-step", "旧书签", 3))
        ))
        db.saveLessonInk(LessonInk(session, 7, "removed-step", "stepCard", "v1", "[[1,2]]", 4))
        db.saveLessonInk(LessonInk(session, 7, "stem", "stepCard", "v1", "[[3,4]]", 5))

        val visibleIds = setOf("stem", "answer")
        val state = db.getLessonState(session, 7)!!
        val validViewed = state.viewedStepIds.filter { it in visibleIds }
        val validBookmarks = state.bookmarks.filter { it.stepId in visibleIds }
        assertEquals(listOf("stem"), validViewed)
        assertTrue("失效书签不能显示到相邻步骤", validBookmarks.isEmpty())
        assertEquals("removed-step", state.currentStepId)
        assertEquals("[[1,2]]", db.getLessonInk(session, 7, "removed-step", "stepCard")?.strokesJson)
        assertEquals("[[3,4]]", db.getLessonInk(session, 7, "stem", "stepCard")?.strokesJson)
        assertNull("不得把旧步骤笔迹改挂到 answer", db.getLessonInk(session, 7, "answer", "stepCard"))
    }

    @Test
    fun deleting_record_cleans_only_its_lesson_state_and_inks() {
        db.saveLessonState(LessonState("record:101", 7, "stem"))
        db.saveLessonState(LessonState("record:202", 7, "stem"))
        db.saveLessonInk(LessonInk("record:101", 7, "stem", "stem", "", "[]", 1))
        db.saveLessonInk(LessonInk("record:202", 7, "stem", "stem", "", "[]", 1))
        db.deleteRecord(101)
        assertNull(db.getLessonState("record:101", 7))
        assertNull(db.getLessonInk("record:101", 7, "stem", "stem"))
        assertNotNull(db.getLessonState("record:202", 7))
        assertNotNull(db.getLessonInk("record:202", 7, "stem", "stem"))
    }

    @Test
    fun late_writes_for_deleted_record_are_ignored_without_recreating_state() {
        val recordId = db.ensureDraftRecord(9_995_000_001L, "test", 1L)
        val session = LessonSessions.record(recordId)
        val state = LessonState(session, 7, "answer")
        val ink = LessonInk(session, 7, "answer", "stepCard", "", "[]", 1)
        db.saveLessonState(state)
        db.saveLessonInk(ink)
        db.deleteRecord(recordId)

        // 模拟 onPause 已排队、删除记录之后才执行的最后一次写入。
        db.saveLessonState(state)
        db.saveLessonInk(ink)
        assertNull(db.getLessonState(session, 7))
        assertNull(db.getLessonInk(session, 7, "answer", "stepCard"))
    }
}
