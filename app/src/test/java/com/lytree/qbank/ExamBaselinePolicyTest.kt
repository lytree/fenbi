package com.lytree.qbank

import com.lytree.qbank.engine.ExamBaselinePolicy
import com.lytree.qbank.engine.SessionPreset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExamBaselinePolicyTest {
    @Test
    fun ordinary_paper_defaults_to_exam_not_legacy_practice_preference() {
        assertEquals(
            SessionPreset.PAPER_EXAM.code,
            ExamBaselinePolicy.launchPreset(requested = null, storedPreset = null).code,
        )
        assertEquals(
            SessionPreset.PAPER_EXAM.code,
            ExamBaselinePolicy.launchPreset(requested = "", storedPreset = "").code,
        )
    }

    @Test
    fun explicit_or_stored_session_preset_wins() {
        assertEquals(
            SessionPreset.PAPER_PRACTICE.code,
            ExamBaselinePolicy.launchPreset(
                requested = SessionPreset.PAPER_PRACTICE.code,
                storedPreset = SessionPreset.PAPER_EXAM.code,
            ).code,
        )
        assertEquals(
            SessionPreset.WRONG_REDO.code,
            ExamBaselinePolicy.launchPreset(requested = null, storedPreset = SessionPreset.WRONG_REDO.code).code,
        )
        assertEquals(
            SessionPreset.PAPER_EXAM.code,
            ExamBaselinePolicy.launchPreset(requested = "not-a-preset", storedPreset = null).code,
        )
    }

    @Test
    fun missing_answer_is_not_zero_and_message_separates_unanswered() {
        val message = ExamBaselinePolicy.missingAnswersMessage(unanswered = 3, missing = 2)
        assertTrue(message.contains("3"))
        assertTrue(message.contains("2"))
        assertTrue(message.contains("缺少标准答案"))
        assertFalse(message.contains("按 0 分计"))
        assertEquals("", ExamBaselinePolicy.missingAnswersMessage(0, 0))
    }

    @Test
    fun restored_timer_starts_from_persisted_elapsed_without_wall_clock_gap() {
        assertEquals(125, ExamBaselinePolicy.restoredElapsedSec(125))
        assertEquals(0, ExamBaselinePolicy.restoredElapsedSec(-9))
        assertEquals(
            125,
            ExamBaselinePolicy.restoredTimerStart(recordDurationSec = 125, durationMin = 120),
        )
        assertEquals(
            3000,
            ExamBaselinePolicy.restoredTimerStart(recordDurationSec = 99999, durationMin = 50),
        )
        assertEquals(600, ExamBaselinePolicy.remainingSec(10, 0))
        assertEquals(0, ExamBaselinePolicy.remainingSec(10, 600))
        assertNull(ExamBaselinePolicy.remainingSec(0, 100))
    }

    @Test
    fun resume_position_only_accepts_planned_bounds() {
        assertEquals(4, ExamBaselinePolicy.restoredPosition(savedIndex = 4, 10, 0))
        assertEquals(2, ExamBaselinePolicy.restoredPosition(savedIndex = 10, 10, 2))
        assertEquals(0, ExamBaselinePolicy.restoredPosition(savedIndex = -1, 0, 2))
    }

    @Test
    fun timed_elapsed_uses_this_timer_consumption_not_wall_clock() {
        assertEquals(
            185,
            ExamBaselinePolicy.timedElapsedSec(125, 10, 475, 415),
        )
        assertEquals(
            600,
            ExamBaselinePolicy.timedElapsedSec(590, 10, 10, 0),
        )
        assertEquals(
            125,
            ExamBaselinePolicy.timedElapsedSec(125, 10, -1, 400),
        )
    }
}
