package com.lytree.qbank.contracts

import com.lytree.qbank.engine.ReviewScheduler
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime

/** Executes tools/contracts/review-vectors.json against the Android scheduler. */
class ReviewVectorContractTest {
    private val root = File(requireNotNull(System.getProperty("qbank.workspaceRoot")) {
        "qbank.workspaceRoot must be set by app/build.gradle.kts"
    })
    private val catalog = JSONObject(File(root, "tools/contracts/review-vectors.json").readText(Charsets.UTF_8))

    @Test
    fun all_review_vectors_match_android_scheduler() {
        val cases = catalog.getJSONArray("cases")
        assertTrue(cases.length() >= 10)
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val id = case.getString("id")
            val zone = case.optString("timeZone").takeIf { it.isNotBlank() }
                ?.let { ZoneId.of(it) } ?: ZoneId.of("Asia/Shanghai")
            val local = ZonedDateTime.parse(case.getString("localDate")).withZoneSameInstant(zone)
            val at = local.toInstant().toEpochMilli()
            val box = case.getInt("box")
            val status = case.getString("status")
            val initialDue = ReviewScheduler.dueAt(at, ReviewScheduler.intervalsDays[box], zone)
            val state = ReviewScheduler.State(box = box, dueAt = initialDue, status = status)
            val next = ReviewScheduler.apply(
                state,
                case.getString("outcome"),
                case.getString("source"),
                case.optString("action", "result"),
                at,
                zone,
            )
            if (case.optBoolean("ignored", false)) {
                assertEquals("$id: ignored outcome must not change state", state, next)
                continue
            }
            requireNotNull(next) { "$id: scheduler rejected outcome" }
            assertEquals("$id: box", case.getInt("expectedBox"), next.box)
            assertEquals("$id: status", case.getString("expectedStatus"), next.status)
            if (case.isNull("expectedDue")) {
                assertEquals("$id: mastered due", 0L, next.dueAt)
            } else {
                val expected = ZonedDateTime.parse(case.getString("expectedDue")).toInstant().toEpochMilli()
                assertEquals("$id: dueAt", expected, next.dueAt)
            }
        }
    }

    @Test
    fun dedupe_keys_match_shared_contract() {
        val cases = catalog.getJSONArray("dedupeCases")
        assertTrue(cases.length() >= 4)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val type = c.getString("eventType")
            val record = c.getString("recordGid")
            val question = c.getString("questionGid")
            val expected = c.getString("expectedKey")
            val actual = when (type) {
                "withdrawn" -> "withdraw:$record:$question"
                else -> "result:$record:$question:${c.getInt("answerRev")}"
            }
            assertEquals(expected, actual)
        }
    }

    @Test
    fun pending_and_blank_are_not_schedulable() {
        assertNull(ReviewScheduler.outcomeOf(false, false, true, false, "A"))
        assertNull(ReviewScheduler.outcomeOf(false, false, false, true, "主观"))
        assertNull(ReviewScheduler.outcomeOf(false, false, false, false, ""))
        assertEquals("correct", ReviewScheduler.outcomeOf(true, false, false, false, "B"))
        assertEquals("partial", ReviewScheduler.outcomeOf(false, true, false, false, "A"))
        assertEquals("wrong", ReviewScheduler.outcomeOf(false, false, false, false, "C"))
    }
}
