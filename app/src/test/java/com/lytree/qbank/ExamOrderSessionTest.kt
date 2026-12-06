package com.lytree.qbank

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.engine.ExamOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** TR-4.3：题序与最后位置按客户端会话隔离，不用 paperId + scope 互相串。 */
@RunWith(RobolectricTestRunner::class)
class ExamOrderSessionTest {

    private val context = RuntimeEnvironment.getApplication()

    private fun q(id: Long) = Question(id = id, type = com.lytree.qbank.data.model.QuestionType.SINGLE, stem = "q$id", answer = "A")

    @Test
    fun session_order_is_isolated_and_restores_exact_sequence() {
        val source = listOf(q(1), q(2), q(3), q(4))
        val shuffled = listOf(q(3), q(1), q(4), q(2))
        ExamOrder.saveSession(context, "session-a", shuffled)

        assertEquals(shuffled.map { it.id }, ExamOrder.loadSession(context, "session-a", source)?.map { it.id })
        assertNull(ExamOrder.loadSession(context, "session-b", source))
        assertNull(ExamOrder.loadSession(context, "", source))

        // 不匹配当前题集时不恢复，避免旧题序串到新会话
        assertNull(ExamOrder.loadSession(context, "session-a", source.take(3)))
    }

    @Test
    fun session_positions_do_not_leak_between_sessions() {
        ExamOrder.saveSessionPosition(context, "session-a", 11L, 3L)
        assertEquals(3L, ExamOrder.restoreSessionPosition(context, "session-a", 11L, setOf(1L, 2L, 3L)))
        assertNull(ExamOrder.restoreSessionPosition(context, "session-b", 11L, setOf(1L, 2L, 3L)))
        assertNull(ExamOrder.restoreSessionPosition(context, "session-a", 12L, setOf(1L, 2L, 3L)))
        // 题集里已经没有这道题时也不恢复
        assertNull(ExamOrder.restoreSessionPosition(context, "session-a", 11L, setOf(1L, 2L)))
    }

    @Test
    fun clearing_one_session_keeps_others() {
        ExamOrder.saveSession(context, "session-a", listOf(q(2), q(1)))
        ExamOrder.saveSession(context, "session-b", listOf(q(1), q(2)))
        ExamOrder.clearSession(context, "session-a")
        assertNull(ExamOrder.loadSession(context, "session-a", listOf(q(1), q(2))))
        assertTrue(ExamOrder.loadSession(context, "session-b", listOf(q(1), q(2)))!!.map { it.id } == listOf(1L, 2L))
    }
}
