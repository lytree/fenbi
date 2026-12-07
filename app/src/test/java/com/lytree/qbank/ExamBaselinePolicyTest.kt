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
            ExamBaselinePolicy.launchPreset(explicit = null, stored = null),
        )
        assertEquals(
            SessionPreset.PAPER_EXAM.code,
            ExamBaselinePolicy.launchPreset(
                explicit = "",
                stored = "",
                legacyPracticeMode = true,
            ),
        )
    }

    @Test
    fun explicit_or_stored_session_preset_wins() {
        assertEquals(
            SessionPreset.PAPER_PRACTICE.code,
            ExamBaselinePolicy.launchPreset(
                explicit = SessionPreset.PAPER_PRACTICE.code,
                stored = SessionPreset.PAPER_EXAM.code,
            ),
        )
        assertEquals(
            SessionPreset.WRONG_REDO.code,
            ExamBaselinePolicy.launchPreset(explicit = null, stored = SessionPreset.WRONG_REDO.code),
        )
        assertEquals(
            SessionPreset.PAPER_EXAM.code,
            ExamBaselinePolicy.launchPreset(explicit = "not-a-preset", stored = "bad"),
        )
    }

    @Test
    fun missing_answer_is_not_zero_and_message_separates_unanswered() {
        val message = ExamBaselinePolicy.missingAnswersMessage(unanswered = 3, missing = 2)
        assertTrue(message.contains("3"))
        assertTrue(message.contains("2"))
        assertTrue(message.contains("缺标准答案"))
        assertFalse(message.contains("0 分"))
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
        assertEquals(0, ExamBaselinePolicy.validResumePosition(-1, 10))
        assertEquals(9, ExamBaselinePolicy.validResumePosition(9, 10))
        assertEquals(0, ExamBaselinePolicy.validResumePosition(10, 10))
        assertEquals(0, ExamBaselinePolicy.validResumePosition(3, 0))
    }

    @Test
    fun auto_submit_attempt_is_once_and_only_when_time_is_up() {
        assertTrue(ExamBaselinePolicy.shouldAutoSubmit(remainingSec = 0, alreadySubmitted = false))
        assertFalse(ExamBaselinePolicy.shouldAutoSubmit(remainingSec = 0, alreadySubmitted = true))
        assertFalse(ExamBaselinePolicy.shouldAutoSubmit(remainingSec = 1, alreadySubmitted = false))
        assertFalse(ExamBaselinePolicy.shouldAutoSubmit(remainingSec = null, alreadySubmitted = false))
    }
}
