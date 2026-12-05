package com.lytree.qbank

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ProgressAnswerEnvelope
import com.lytree.qbank.data.model.mergeAnswerStates
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AnswerStateCodecTest {

    @Test
    fun structured_and_long_answers_round_trip_without_delimiter_parsing() {
        val longText = buildString {
            repeat(2500) { append("第一点;第二点\n\\,\u001F") }
        }
        val states = mapOf(
            1L to AnswerState.text(1, "A,C", AnswerState.KIND_MULTI, 10),
            2L to AnswerState.blanks(2, listOf("甲", "", "丙|丁"), 20),
            3L to AnswerState.text(3, longText, AnswerState.KIND_SUBJECTIVE, 30),
            4L to AnswerState.match(4, linkedMapOf("left-b" to "right-2", "left-a" to "right-1"), 40),
            5L to AnswerState.order(5, listOf("frag-c", "frag-a", "frag-b"), 50)
        )

        val raw = QBankDb.encodeAnswerProgress(states)
        assertTrue("单条答案也要带 envelope 版本", raw.startsWith(ProgressAnswerEnvelope.PREFIX))
        val decoded = QBankDb.decodeAnswerProgress(raw)

        assertEquals(states.keys, decoded.states.keys)
        assertEquals(listOf("甲", "", "丙|丁"), decoded.states[2]!!.payload)
        assertEquals(longText, decoded.states[3]!!.payload)
        assertEquals(
            mapOf("left-a" to "right-1", "left-b" to "right-2"),
            decoded.states[4]!!.payload
        )
        assertEquals(listOf("frag-c", "frag-a", "frag-b"), decoded.states[5]!!.payload)
        assertEquals(states[3]!!.summary, decoded.summaries[3])
        assertTrue(decoded.recoverableIssues.isEmpty())

        val single = QBankDb.decodeAnswerProgress(
            QBankDb.encodeAnswerProgress(mapOf(9L to AnswerState.text(9, "仅一条", updatedAt = 1)))
        )
        assertEquals("仅一条", single.states[9]!!.payload)
    }

    @Test
    fun legacy_plain_and_us_samples_remain_readable_and_resave_to_envelope() {
        val plain = QBankDb.decodeAnswerProgress("1,A;2,B,C")
        assertEquals(mapOf(1L to "A", 2L to "B,C"), plain.summaries)
        assertTrue(plain.states.isEmpty())

        val us = QBankDb.encodeProgressAnswers(mapOf(3L to "甲;乙", 4L to "第一行\n第二行"))
        val decodedUs = QBankDb.decodeAnswerProgress(us)
        assertEquals("甲;乙", decodedUs.summaries[3])
        assertEquals("第一行\n第二行", decodedUs.summaries[4])

        val resaved = QBankDb.decodeAnswerProgress(
            QBankDb.encodeAnswerProgress(emptyMap(), decodedUs.summaries)
        )
        assertEquals(decodedUs.summaries, resaved.summaries)
        assertTrue("旧答案重新保存后生成新 envelope", resaved.states.isEmpty())
    }

    @Test
    fun timestamp_merge_keeps_newer_answer_and_explicit_empty_value() {
        val old = mapOf(
            1L to AnswerState.text(1, "旧", updatedAt = 100),
            2L to AnswerState.text(2, "保留", updatedAt = 100),
            3L to AnswerState.order(3, listOf("a", "b"), 100)
        )
        val incoming = mapOf(
            1L to AnswerState.text(1, "新", updatedAt = 200),
            3L to AnswerState.text(3, "", AnswerState.KIND_ORDER, 50)
        )
        val merged = mergeAnswerStates(old, incoming)
        assertEquals("新", (merged[1]!!.payload as String))
        assertEquals("保留", merged[2]!!.payload)
        assertEquals("旧页面的过期空值不能覆盖排序", listOf("a", "b"), merged[3]!!.payload)

        val clear = AnswerState.text(1, "", AnswerState.KIND_SINGLE, 300)
        val cleared = mergeAnswerStates(merged, mapOf(1L to clear))
        assertEquals("", cleared[1]!!.payload)
    }

    @Test
    fun one_bad_item_does_not_destroy_other_answers_or_summary_fallback() {
        val valid = AnswerState.text(2, "好答案", updatedAt = 2).toEnvelopeJson()
        val badId = AnswerState.text(0, "坏 id", updatedAt = 3).toEnvelopeJson()
        val duplicateOrder = AnswerState.order(4, listOf("a", "a"), 4).toEnvelopeJson()
        val wrongPayload = AnswerState(
            questionId = 5, kind = AnswerState.KIND_SINGLE,
            payload = listOf("not", "a", "string"), summary = "错误类型"
        ).toEnvelopeJson()
        val arr = JSONArray().put(valid).put(badId).put(duplicateOrder).put(wrongPayload)
        val envelope = JSONObject().put("version", 1).put("answers", arr).toString()
        val raw = ProgressAnswerEnvelope.PREFIX + envelope + "\n" +
            QBankDb.encodeProgressAnswers(mapOf(1L to "旧摘要", 2L to "好答案", 4L to "a,a", 5L to "错误类型"))

        val decoded = QBankDb.decodeAnswerProgress(raw)
        assertEquals(setOf(2L), decoded.states.keys)
        assertEquals("好答案", decoded.summaries[2])
        assertEquals("坏条目的旧摘要仍可恢复", "旧摘要", decoded.summaries[1])
        assertEquals("其它坏条目的摘要不能丢", "a,a", decoded.summaries[4])
        assertEquals(3, decoded.recoverableIssues.size)

        val brokenTopLevel = QBankDb.decodeAnswerProgress(
            ProgressAnswerEnvelope.PREFIX + "{not-json\n" + QBankDb.encodeProgressAnswers(mapOf(7L to "摘要"))
        )
        assertTrue(brokenTopLevel.states.isEmpty())
        assertEquals("摘要", brokenTopLevel.summaries[7])
        assertTrue(brokenTopLevel.recoverableIssues.isNotEmpty())
    }

    @Test
    fun invalid_match_and_order_payloads_are_rejected_safely() {
        fun state(kind: String, payload: Any) = AnswerState(8, kind, payload, "summary")
        assertFalse(AnswerState.isValidPayload(AnswerState.KIND_MATCH, mapOf("l1" to "r1", "l2" to "r1")))
        assertFalse(AnswerState.isValidPayload(AnswerState.KIND_MATCH, mapOf("" to "r1")))
        assertFalse(AnswerState.isValidPayload(AnswerState.KIND_ORDER, listOf("a", "a")))
        assertFalse(AnswerState.isValidPayload(AnswerState.KIND_ORDER, listOf("a", "")))
        assertTrue(AnswerState.isValidPayload(AnswerState.KIND_BLANKS, listOf("甲", "", "丙")))
        assertNull(AnswerState.fromEnvelopeJson("""{"version":1,"questionId":8,"kind":"unknown","payload":"x"}"""))
    }
}
