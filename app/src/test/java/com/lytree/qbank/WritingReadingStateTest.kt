package com.lytree.qbank

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.ui.exam.WritingReadingState
import org.junit.Assert.*
import org.junit.Test

class WritingReadingStateTest {
    @Test fun frozen_question_never_falls_back_when_missing() {
        val frozen = Question(id=12, stem="旧题", material="原文".repeat(600))
        val newer = frozen.copy(stem="新题", material="修订")
        var fallbackCalls = 0
        fun fallback(): Question { fallbackCalls++; return newer }
        assertSame(frozen, WritingReadingState.selectQuestion(listOf(frozen), 12, ::fallback))
        assertNull(WritingReadingState.selectQuestion(listOf(frozen), 13, ::fallback))
        assertEquals(0, fallbackCalls)
        assertSame(newer, WritingReadingState.selectQuestion(emptyList(), 12, ::fallback))
    }

    @Test fun restored_selection_is_local_and_bound_to_exact_text_and_frozen_material() {
        val text = "甲，乙。"
        val q = Question(id=12, gid="synthetic", material="原文".repeat(600))
        val state = WritingReadingState(true, 1, 3, 520, 140, WritingReadingState.textFingerprint(text))
        val roundTrip = WritingReadingState.decode(state.encode())!!
        assertEquals(state, roundTrip)
        assertEquals(1 to 3, roundTrip.selection(text))
        assertEquals(2 to 2, roundTrip.selection("新文"))
        assertNotEquals(WritingReadingState.key(1, 1, "", q), WritingReadingState.key(2, 1, "", q))
        assertNotEquals(WritingReadingState.key(1, 1, "", q), WritingReadingState.key(1, 1, "", q.copy(material="改写")))
        assertFalse(state.encode().contains(text))
        assertNull(WritingReadingState.decode("bad"))
    }
}
