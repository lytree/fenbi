package com.lytree.qbank

import com.lytree.qbank.engine.SessionMode
import com.lytree.qbank.engine.SessionPolicy
import com.lytree.qbank.engine.SessionPreferences
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.engine.SessionRequest
import com.lytree.qbank.engine.SessionSourceType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** TR-4.1 / TR-4.2：六种模板的设置优先级、答案可见性与背题隔离。 */
class SessionPolicyTest {

    private fun resolve(
        preset: SessionPreset,
        explicit: SessionPreferences = SessionPreferences(),
        preference: SessionPreferences = SessionPreferences(),
        paperDefaults: SessionPreferences = SessionPreferences(),
        mode: SessionMode? = null,
    ) = SessionPolicy.resolve(
        SessionRequest(
            preset = preset,
            explicit = explicit,
            preference = preference,
            paperDefaults = paperDefaults,
            explicitMode = mode,
        )
    )

    @Test
    fun six_presets_resolve_to_expected_defaults() {
        val exam = resolve(SessionPreset.PAPER_EXAM)
        assertEquals(SessionMode.EXAM, exam.mode)
        assertEquals("after_submit", exam.feedback)
        assertEquals("after_submit", exam.showAnalysis)
        assertTrue(exam.createsRecord)
        assertTrue(exam.writesResults())
        assertFalse(exam.confirmEachQuestion)
        assertFalse(exam.canReveal(confirmed = false))
        assertFalse(exam.canReveal(confirmed = true))

        val practice = resolve(SessionPreset.PAPER_PRACTICE)
        assertEquals(SessionMode.PRACTICE, practice.mode)
        assertEquals("after_submit", practice.feedback)
        assertFalse(practice.confirmEachQuestion)
        assertFalse(practice.canReveal(confirmed = false))
        assertFalse(practice.canReveal(confirmed = true))

        val recite = resolve(SessionPreset.RECITE)
        assertEquals(SessionMode.RECITE, recite.mode)
        assertFalse(recite.createsRecord)
        assertFalse(recite.writesResults())
        assertFalse(recite.timingEnabled)
        assertEquals(0, recite.durationMin)
        assertTrue(recite.canReveal(confirmed = false))

        val wrong = resolve(SessionPreset.WRONG_REDO)
        assertEquals(SessionMode.PRACTICE, wrong.mode)
        assertEquals(SessionSourceType.RECORD_WRONG, wrong.sourceType)
        assertTrue(wrong.timingEnabled)

        val favorite = resolve(SessionPreset.FAVORITE_REDO)
        assertEquals(SessionSourceType.FAVORITE, favorite.sourceType)

        val review = resolve(SessionPreset.REVIEW_DUE)
        assertEquals(SessionMode.REVIEW, review.mode)
        assertEquals(SessionSourceType.REVIEW_DUE, review.sourceType)

        val custom = resolve(SessionPreset.CUSTOM_SCOPE)
        assertEquals(SessionSourceType.MANUAL, custom.sourceType)
    }

    @Test
    fun settings_priority_is_explicit_then_preference_then_paper_then_builtin() {
        val settings = resolve(
            SessionPreset.PAPER_PRACTICE,
            explicit = SessionPreferences(timingEnabled = false, durationMin = 30, order = "random"),
            preference = SessionPreferences(timingEnabled = true, durationMin = 60, order = "paper"),
            paperDefaults = SessionPreferences(timingEnabled = true, durationMin = 90),
        )
        assertTrue(settings.timingEnabled)
        assertEquals("after_submit", settings.showAnalysis)
        assertEquals(0, settings.durationMin)
        assertEquals("random", settings.order)

        val paper = resolve(
            SessionPreset.PAPER_PRACTICE,
            paperDefaults = SessionPreferences(timingEnabled = true, durationMin = 90, order = "random"),
        )
        assertTrue(paper.timingEnabled)
        assertEquals(0, paper.durationMin)
        assertEquals("random", paper.order)

        val builtIn = resolve(SessionPreset.PAPER_PRACTICE)
        assertTrue(builtIn.timingEnabled)
        assertEquals(0, builtIn.durationMin)
        assertEquals("paper", builtIn.order)
    }

    @Test
    fun exam_never_reveals_answers_even_with_immediate_feedback_override() {
        val exam = resolve(
            SessionPreset.PAPER_EXAM,
            explicit = SessionPreferences(
                timingEnabled = false,
                feedback = "immediate",
                showAnalysis = "immediate",
            ),
        )
        assertEquals("after_submit", exam.feedback)
        assertEquals("after_submit", exam.showAnalysis)
        assertFalse(exam.canReveal(confirmed = false))
        assertFalse(exam.canReveal(confirmed = true))
        assertEquals(120, exam.durationMin)
    }

    @Test
    fun recite_ignores_timing_and_never_writes_records_or_review() {
        val recite = resolve(
            SessionPreset.RECITE,
            explicit = SessionPreferences(timingEnabled = true, durationMin = 120),
        )
        assertFalse(recite.timingEnabled)
        assertEquals(0, recite.durationMin)
        assertFalse(recite.createsRecord)
        assertFalse(recite.writesScore)
        assertFalse(recite.writesReview)
        assertTrue(recite.canReveal(confirmed = false))
    }

    @Test
    fun every_preset_supports_timing_and_order_combinations() {
        val presets = listOf(
            SessionPreset.PAPER_EXAM, SessionPreset.PAPER_PRACTICE, SessionPreset.RECITE,
            SessionPreset.WRONG_REDO, SessionPreset.FAVORITE_REDO, SessionPreset.REVIEW_DUE,
            SessionPreset.CUSTOM_SCOPE,
        )
        for (preset in presets) {
            for (timing in listOf(true, false)) {
                for (order in listOf("paper", "random")) {
                    val s = resolve(
                        preset,
                        explicit = SessionPreferences(timingEnabled = timing, order = order),
                    )
                    assertEquals(if (order == "random") "random" else "paper", s.order)
                    if (preset == SessionPreset.RECITE) assertFalse(s.timingEnabled)
                    else assertTrue(s.timingEnabled)
                }
            }
        }
    }

    @Test
    fun paper_launch_defaults_parse_and_bad_json_is_ignored() {
        val defaults = SessionPolicy.paperDefaults(
            """{"launchDefaults":{"timingEnabled":true,"durationMin":120,"order":"random","feedback":"after_submit"}}"""
        )
        assertTrue(defaults.timingEnabled == true)
        assertEquals(120, defaults.durationMin)
        assertEquals("random", defaults.order)
        assertEquals("after_submit", defaults.feedback)

        val broken = SessionPolicy.paperDefaults("{not-json")
        assertEquals(null, broken.timingEnabled)
        assertEquals(null, broken.durationMin)
    }

    @Test
    fun settings_json_keeps_contract_fields() {
        val json = resolve(SessionPreset.PAPER_EXAM).toJson()
        assertTrue(json.contains("\"timingEnabled\""))
        assertTrue(json.contains("\"order\":\"paper\""))
        assertTrue(json.contains("\"feedback\":\"after_submit\""))
        assertTrue(json.contains("\"sessionMode\":\"exam\""))
    }
}
