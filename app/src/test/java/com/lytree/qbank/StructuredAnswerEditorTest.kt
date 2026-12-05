package com.lytree.qbank

import com.lytree.qbank.engine.StructuredAnswerEditor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StructuredAnswerEditorTest {

    @Test
    fun match_is_clickable_one_to_one_and_undoable() {
        val editor = StructuredAnswerEditor(StructuredAnswerEditor.Type.MATCH)
        assertTrue(editor.assign("l1", "r2"))
        assertTrue(editor.assign("l2", "r2")) // 改配：r2 从 l1 移到 l2
        assertEquals(mapOf("l2" to "r2"), editor.pairs())
        assertTrue(editor.undo())
        assertEquals(mapOf("l1" to "r2"), editor.pairs())
        assertTrue(editor.assign("l2", "r1"))
        assertEquals(mapOf("l1" to "r2", "l2" to "r1"), editor.pairs())

        assertTrue(editor.assign("l1", "r2")) // 再点同一对取消
        assertEquals(mapOf("l2" to "r1"), editor.pairs())
        assertTrue(editor.undo())
        assertEquals(mapOf("l1" to "r2", "l2" to "r1"), editor.pairs())
        assertTrue(editor.removePair("l1"))
        assertTrue(editor.undo())
        assertEquals("r2", editor.pairs()["l1"])
    }

    @Test
    fun legacy_summaries_restore_without_duplicate_mappings() {
        val pairs = com.lytree.qbank.engine.ResponsePayloads.matchFromSummary("l1=r1;l2=r1;l2=r2")
        assertEquals(mapOf("l1" to "r1", "l2" to "r2"), pairs)
        assertEquals(listOf("f1", "f2", "f3"), com.lytree.qbank.engine.ResponsePayloads.orderFromSummary("f1,f2,f2,f3"))
    }

    @Test
    fun clear_is_one_undoable_step() {
        val match = StructuredAnswerEditor(StructuredAnswerEditor.Type.MATCH)
        match.assign("l1", "r1")
        match.assign("l2", "r2")
        assertTrue(match.clear())
        assertTrue(match.pairs().isEmpty())
        assertTrue(match.undo())
        assertEquals(mapOf("l1" to "r1", "l2" to "r2"), match.pairs())
        assertTrue(match.clear())
        assertFalse("空清除不应再产生可撤销快照", match.clear())
        assertTrue(match.undo()) // 只撤销第一次有效清除
        assertEquals(mapOf("l1" to "r1", "l2" to "r2"), match.pairs())
    }

    @Test
    fun order_append_move_remove_and_undo_without_drag() {
        val editor = StructuredAnswerEditor(StructuredAnswerEditor.Type.ORDER)
        assertTrue(editor.appendFragment("f1"))
        assertTrue(editor.appendFragment("f2"))
        assertTrue(editor.appendFragment("f3"))
        assertFalse(editor.appendFragment("f2"))

        assertTrue(editor.move(0, 1))
        assertEquals(listOf("f2", "f1", "f3"), editor.order())
        assertFalse(editor.move(0, -1))
        assertFalse(editor.move(2, 1))

        assertTrue(editor.removeFragment("f1"))
        assertEquals(listOf("f2", "f3"), editor.order())
        assertTrue(editor.undo())
        assertEquals(listOf("f2", "f1", "f3"), editor.order())
        assertTrue(editor.undo())
        assertEquals(listOf("f1", "f2", "f3"), editor.order())
    }
}
