package com.lytree.qbank

import com.lytree.qbank.engine.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class PaceExamTimerTest {
    private val resultGid = "64b782e3-169b-4382-9d87-01fa16af54e5"
    private val profileGid = "036e049d-4f7a-4c30-b93e-19872af36c62"
    private class Clock(var now: Long = 0) { fun value() = now }
    private fun fixture(name: String): JSONObject {
        val root = System.getProperty("qbank.workspaceRoot") ?: error("qbank.workspaceRoot is required")
        return JSONObject(File(root, "tools/contracts/$name").readText())
    }
    private fun config(warning: Int = 10) = PaceExamConfig(
        PaceExamTemplate("行测控时", warning, listOf(PaceExamSection("A", "一", 20), PaceExamSection("B", "二", 10)),
            profileGid, 3),
        listOf(PaceExamQuestion(0, "q-repeat", "A"), PaceExamQuestion(1, "q-repeat", "B")), 30,
    )
    private fun assertRejected(block: () -> Unit) {
        try { block(); fail("Expected rejection") } catch (_: Exception) {}
    }

    @Test fun sharedVectorsConserveMillisecondsAndRestoreFromNewMonotonicOrigin() {
        val vectors = fixture("study-pace-vectors.json")
        val s = vectors.getJSONObject("scenario")
        val clock = Clock()
        val timer = PaceExamTimer.start(config(), clock::value, resultGid)
        val steps = s.getJSONArray("steps")
        for (i in 0 until steps.length()) {
            val step = steps.getJSONObject(i)
            clock.now = step.getLong("at")
            when (val target = step.get("target")) {
                JSONObject.NULL -> timer.pause()
                "navigation" -> timer.transition(PaceExamFocus.Navigation)
                is Int -> timer.transition(PaceExamFocus.Question(target))
            }
        }
        val expected = s.getJSONObject("expected")
        val snapshot = timer.snapshot()
        assertEquals(expected.getLong("activeMs"), snapshot.activeMs)
        assertEquals(expected.getLong("navigationMs"), snapshot.navigationMs)
        val items = expected.getJSONObject("itemTimes")
        assertEquals(items.getLong("0"), snapshot.itemTimes[0])
        assertEquals(items.getLong("1"), snapshot.itemTimes[1])
        assertEquals(s.getJSONObject("sectionTotals").getLong("A"), snapshot.sectionTotals()["A"])
        assertEquals(s.getJSONObject("sectionTotals").getLong("B"), snapshot.sectionTotals()["B"])
        assertEquals(4000L, snapshot.activeMs)
        val encoded = PaceExamCheckpointCodec.encode(snapshot)
        assertFalse(encoded.contains("since"))
        assertEquals(snapshot, PaceExamCheckpointCodec.decode(encoded))

        val newClock = Clock(42)
        val restored = PaceExamTimer.restore(PaceExamCheckpointCodec.decode(encoded), newClock::value)
        assertFalse(restored.snapshot().wasActive)
        assertEquals(snapshot.activeMs, restored.snapshot().activeMs)
        restored.transition(PaceExamFocus.Question(0))
        newClock.now = 642
        restored.pause()
        newClock.now = 100000
        assertEquals(4600L, restored.snapshot().activeMs)
    }

    @Test fun sharedWarningsAndRationalOvertimeMatchServer() {
        val vectors = fixture("study-pace-vectors.json")
        val thresholds = vectors.getJSONArray("threshold")
        repeat(thresholds.length()) { i ->
            val v = thresholds.getJSONObject(i)
            val duration = if (v.isNull("durationMs")) null else v.getLong("durationMs")
            val expected = if (v.isNull("expected")) null else v.getBoolean("expected")
            assertEquals(expected, PaceExamTimer.isOverTarget(duration, v.getInt("budgetSec"), v.getInt("count")))
        }
        val warnings = vectors.getJSONArray("warning")
        repeat(warnings.length()) { i ->
            val v = warnings.getJSONObject(i)
            val (_, alarm) = PaceExamTimer.warning(v.getLong("previous"), v.getLong("remaining"),
                v.getInt("budgetSec"), v.getInt("warningSec"), PaceExamWarnings())
            assertEquals(if (v.isNull("expected")) null else v.getString("expected"), alarm?.name?.lowercase())
        }
    }

    @Test fun duplicateFocusNavigationAndBackgroundDoNotDoubleCount() {
        val clock = Clock()
        val t = PaceExamTimer.start(config(), clock::value, resultGid)
        t.transition(PaceExamFocus.Question(0))
        clock.now = 100
        t.transition(PaceExamFocus.Question(0)) // duplicate event: not reset, not charged twice
        clock.now = 400
        t.transition(PaceExamFocus.Navigation)
        clock.now = 500
        t.transition(PaceExamFocus.Navigation)
        clock.now = 800
        t.pause()
        clock.now += 10000
        t.pause()
        t.focusWhilePaused(PaceExamFocus.Question(1))
        clock.now += 5000
        assertEquals(800L, t.snapshot().activeMs)
        t.resume()
        clock.now += 600
        t.pause()
        val s = t.snapshot()
        assertEquals(400L, s.itemTimes[0])
        assertEquals(600L, s.itemTimes[1])
        assertEquals(400L, s.navigationMs)
        assertEquals(1400L, s.activeMs)
    }

    @Test fun everyFiveSecondsAndStateChangeRequireConfirmedCheckpoint() {
        val clock = Clock()
        val t = PaceExamTimer.start(config(), clock::value, resultGid)
        t.transition(PaceExamFocus.Question(0))
        val first = t.persistCheckpoint(1) { true } as PaceCheckpointSave.Saved
        assertEquals(1L, first.checkpoint.checkpointRevision)
        clock.now = 4999
        assertFalse(t.needsCheckpoint())
        assertTrue(t.persistCheckpoint(1) { fail("not due"); false } is PaceCheckpointSave.NotDue)
        clock.now = 5000
        assertTrue(t.needsCheckpoint())
        val failed = t.persistCheckpoint(1) { false } as PaceCheckpointSave.Failed
        assertEquals(5000L, failed.checkpoint.activeMs)
        assertTrue(t.needsCheckpoint())
        clock.now = 5500
        val saved = t.persistCheckpoint(1) { true } as PaceCheckpointSave.Saved
        assertEquals(5500L, saved.checkpoint.activeMs)
        assertEquals(3L, saved.checkpoint.checkpointRevision)
        assertFalse(t.needsCheckpoint())
        clock.now = 6000
        t.transition(PaceExamFocus.Question(1))
        assertTrue(t.needsCheckpoint())
        assertRejected { t.persistCheckpoint(0) { true } }
        val exception = t.persistCheckpoint(2) { throw IllegalStateException("fake sensitive DB details") }
            as PaceCheckpointSave.Failed
        assertEquals("IllegalStateException", exception.reason)
        assertTrue(t.needsCheckpoint())
        assertEquals(6000L, t.snapshot().activeMs)
    }

    @Test fun abruptProcessDeathLosesAtMostUnconfirmedForegroundSegment() {
        val clock = Clock(1000)
        val t = PaceExamTimer.start(config(), clock::value, resultGid)
        t.transition(PaceExamFocus.Question(0))
        t.persistCheckpoint(1) { true }
        clock.now = 6000
        val saved = t.persistCheckpoint(2) { true } as PaceCheckpointSave.Saved
        val wire = PaceExamCheckpointCodec.encode(saved.checkpoint)
        clock.now = 7200 // not yet persisted: loss is only this foreground segment
        assertEquals(6200L, t.snapshot().activeMs)
        val restoredClock = Clock(5)
        val r = PaceExamTimer.restore(PaceExamCheckpointCodec.decode(wire), restoredClock::value)
        restoredClock.now = 5555
        assertEquals(5000L, r.snapshot().activeMs) // paused until actual visible focus resumes
        assertEquals(PaceExamFocus.Question(0), r.snapshot().focus)
        r.resume()
        restoredClock.now += 300
        assertEquals(5300L, r.snapshot().activeMs)
        assertEquals(resultGid, r.snapshot().resultGid)
        assertEquals(2L, r.snapshot().draftVersion)
        restoredClock.now -= 301
        assertRejected { r.tick() }
    }

    @Test fun warningBitsAndFrozenTemplateSurviveRestore() {
        val clock = Clock()
        val sections = mutableListOf(PaceExamSection("A", "first", 2), PaceExamSection("B", "second", 2))
        val template = PaceExamTemplate("test", 1, sections, profileGid, 3)
        val questions = mutableListOf(PaceExamQuestion(0, "same", "A"), PaceExamQuestion(1, "same", "B"))
        val t = PaceExamTimer.start(PaceExamConfig(template, questions, 4), clock::value, resultGid)
        sections[0] = PaceExamSection("A", "mutated", 200)
        questions[0] = PaceExamQuestion(0, "changed", "B")
        t.transition(PaceExamFocus.Question(0))
        clock.now = 1000
        t.tick()
        assertEquals(listOf(PaceExamNotice("A", PaceExamAlarm.WARNING)), t.takeAlarms())
        assertTrue(t.takeAlarms().isEmpty())
        val saved = t.persistCheckpoint(3) { true } as PaceCheckpointSave.Saved
        val raw = PaceExamCheckpointCodec.encode(saved.checkpoint)
        assertEquals("same", saved.checkpoint.config.questions[0].questionGid)
        assertEquals(2, saved.checkpoint.config.template.sections[0].budgetSec)
        assertEquals(profileGid, saved.checkpoint.config.template.profileGid)
        assertEquals(3, saved.checkpoint.config.template.profileRev)
        val newClock = Clock(1)
        val r = PaceExamTimer.restore(PaceExamCheckpointCodec.decode(raw), newClock::value)
        r.resume()
        newClock.now = 1001
        r.tick()
        assertEquals(listOf(PaceExamNotice("A", PaceExamAlarm.ZERO)), r.takeAlarms())
        newClock.now = 2001
        r.tick()
        assertTrue(r.takeAlarms().isEmpty())
        r.transition(PaceExamFocus.Question(1))
        newClock.now = 4501
        r.tick()
        assertEquals(listOf(PaceExamNotice("B", PaceExamAlarm.ZERO)), r.takeAlarms()) // skipped both thresholds
    }

    @Test fun finishedResultUsesSharedContractAndStableSeparateParentId() {
        val clock = Clock()
        val t = PaceExamTimer.start(config(), clock::value, resultGid)
        t.transition(PaceExamFocus.Question(0))
        clock.now = 1200
        t.transition(PaceExamFocus.Question(1))
        clock.now = 3200
        t.transition(PaceExamFocus.Navigation)
        clock.now = 4000
        val finished = t.finish()
        assertTrue(finished.finished)
        assertFalse(finished.wasActive)
        clock.now = 9000
        assertEquals(finished.activeMs, t.finish().activeMs)
        val exact = PaceExamCheckpointCodec.resultPayload(finished, "web-Exam-1")
        val cases = fixture("study-pace-contract-vectors.json").getJSONArray("cases")
        val valid = (0 until cases.length()).map { cases.getJSONObject(it) }
            .single { it.getString("id") == "valid_web_record_and_repeat_question" }.getJSONObject("payload")
        assertTrue(exact.similar(valid))
        val android = PaceExamCheckpointCodec.resultPayload(finished, profileGid)
        assertEquals(profileGid, android.getString("recordGid"))
        assertEquals(resultGid, finished.resultGid)
        assertRejected { PaceExamCheckpointCodec.resultPayload(finished, resultGid) }
        val newTimer = PaceExamTimer.start(config(), clock::value)
        assertRejected { PaceExamCheckpointCodec.resultPayload(newTimer.snapshot(), "web-Exam-1") }
        val restored = PaceExamTimer.restore(PaceExamCheckpointCodec.decode(PaceExamCheckpointCodec.encode(finished)), clock::value)
        assertTrue(restored.snapshot().finished)
        assertRejected { restored.resume() }
        assertRejected { restored.transition(PaceExamFocus.Question(0)) }
    }

    @Test fun configAndCheckpointRejectMissingOverlapWrongQuestionAndUnknownLegacyTime() {
        assertRejected { PaceExamConfig(config().template, listOf(PaceExamQuestion(0, "q", "A"), PaceExamQuestion(0, "q", "B"))) }
        assertRejected { PaceExamConfig(config().template, listOf(PaceExamQuestion(0, "q", "A"))) }
        assertRejected { PaceExamConfig(config().template, config().questions, 29) }
        assertRejected { PaceExamTemplate("bad", 1, emptyList()) }
        assertRejected { PaceExamTemplate("bad", 1, config().template.sections, profileGid, null) }
        assertRejected { PaceExamSection("x", "x", 0) }
        val c = PaceExamTimer.start(config(), Clock()::value, resultGid).snapshot()
        val encoded = PaceExamCheckpointCodec.encode(c)
        val badTotal = JSONObject(encoded).put("activeMs", 1)
        assertRejected { PaceExamCheckpointCodec.decode(badTotal.toString()) }
        val wrongQuestion = JSONObject(encoded).apply { getJSONArray("itemTimes").getJSONObject(1).put("questionGid", "changed") }
        assertRejected { PaceExamCheckpointCodec.decode(wrongQuestion.toString()) }
        val itemNull = JSONObject(encoded).apply { getJSONArray("itemTimes").getJSONObject(1).put("durationMs", JSONObject.NULL) }
        assertRejected { PaceExamCheckpointCodec.decode(itemNull.toString()) }
        val malformedFocus = JSONObject(encoded).put("focus", 2)
        assertRejected { PaceExamCheckpointCodec.decode(malformedFocus.toString()) }
        val oldVersion = JSONObject(encoded).put("schemaVersion", 2)
        assertRejected { PaceExamCheckpointCodec.decode(oldVersion.toString()) }
    }
}
