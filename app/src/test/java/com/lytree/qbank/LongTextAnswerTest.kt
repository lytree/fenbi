package com.lytree.qbank

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.importer.Field
import com.lytree.qbank.data.importer.Normalizer
import com.lytree.qbank.data.importer.RawQuestion
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.TaskKind
import com.lytree.qbank.ui.exam.LongTextAnswer
import com.lytree.qbank.ui.exam.LongTextRules
import com.lytree.qbank.ui.exam.PaperTextConfig
import com.lytree.qbank.ui.exam.isLongTextAnswer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LongTextAnswerTest {
    @Test
    fun imported_task_names_preserve_subjective_subtypes() {
        for (kind in TaskKind.entries.filterNot { it == TaskKind.GENERAL }) {
            val row = RawQuestion(1, mutableMapOf(Field.TYPE to kind.label, Field.STEM to "题干"))
            val q = requireNotNull(Normalizer.toQuestion(row, mutableListOf()))
            assertEquals(QuestionType.SUBJECTIVE, q.type)
            assertEquals(kind.label, q.typeLabel)
        }
    }

    @Test
    fun counts_default_including_punctuation_and_optional_excluding_punctuation() {
        val text = "申论，第一点。\n第二点！"
        assertEquals(12, LongTextAnswer.count(text))
        assertEquals(8, LongTextAnswer.count(text, excludingPunctuation = true))
        assertEquals(0, LongTextAnswer.count(" \n，。！", excludingPunctuation = true))

        val rules = LongTextRules(maxChars = 10)
        assertTrue(rules.status("12345678901").overMax)
        assertFalse(rules.status("1234567890").overMax)
    }

    @Test
    fun hard_max_only_blocks_over_limit_edits_and_allows_deletion() {
        val soft = LongTextRules(maxChars = 3)
        assertTrue(LongTextAnswer.acceptsEdit("abc", "abcd", soft))

        val hard = soft.copy(hardMax = true)
        assertFalse(LongTextAnswer.acceptsEdit("abc", "abcd", hard))
        assertTrue(LongTextAnswer.acceptsEdit("abc", "ab", hard))

        val legacyOver = "abcde"
        assertFalse(LongTextAnswer.acceptsEdit(legacyOver, "abcdef", hard))
        assertTrue("历史超限答案仍可删减", LongTextAnswer.acceptsEdit(legacyOver, "abcd", hard))
    }

    @Test
    fun question_hard_max_and_count_basis_override_paper_only_when_explicit() {
        val response = ResponseSpec(kind = "longText", maxChars = 800)
        val q = Question(
            id = 1, type = QuestionType.SUBJECTIVE, subject = "申论",
            responseJson = JSONObject(response.toJson().toString()).put("hardMax", true)
                .put("charCount", "excluding_punctuation").toString()
        )
        val rules = LongTextRules.forQuestion(q, PaperTextConfig(hardMax = false))
        assertTrue(rules.hardMax)
        assertTrue(rules.excludingPunctuation)
        assertEquals(800, rules.maxChars)

        val inheritedJson = JSONObject(response.toJson().toString()).apply { remove("charCount") }
        val inherited = q.copy(responseJson = inheritedJson.toString())
        val paperRules = LongTextRules.forQuestion(
            inherited,
            PaperTextConfig(charCount = "excluding_punctuation", hardMax = true)
        )
        assertTrue(paperRules.hardMax)
        assertTrue("response 未声明 charCount 时使用卷级口径", paperRules.excludingPunctuation)
    }

    @Test
    fun math_steps_reuse_long_editor_without_essay_copy() {
        val q = Question(
            id = 2, type = QuestionType.SUBJECTIVE, subject = "数学",
            responseJson = ResponseSpec(kind = "longText", taskKind = TaskKind.PROOF).toJson().toString()
        )
        assertTrue(q.isLongTextAnswer())
        val rules = LongTextRules.forQuestion(q)
        assertTrue(rules.mathTask)
        assertFalse(rules.languageTask)
        assertTrue(LongTextAnswer.hint(rules).contains("证明"))
        assertFalse(LongTextAnswer.hint(rules).contains("申论"))
    }

    @Test
    fun five_thousand_chars_with_special_characters_round_trip_as_subjective_string() {
        val special = "第一行;第二行\n\\,\u001F\"quoted\" 😀 中文标点，。"
        val longText = buildString {
            repeat(5000) { append(special) }
        }
        val state = AnswerState.text(42, longText, AnswerState.KIND_SUBJECTIVE, 1234)
        val raw = QBankDb.encodeAnswerProgress(mapOf(42L to state))
        val decoded = QBankDb.decodeAnswerProgress(raw)
        assertEquals(AnswerState.KIND_SUBJECTIVE, decoded.states[42]?.kind)
        assertEquals(longText, decoded.states[42]?.payload as String)
        assertEquals(longText, decoded.summaries[42])
        assertTrue(decoded.recoverableIssues.isEmpty())
    }

    @Test
    fun task_metadata_does_not_override_the_editor_of_an_objective_question() {
        val spec = ResponseSpec(kind = "longText", taskKind = TaskKind.PROOF).toJson().toString()
        QuestionType.entries.filter { it.objective && it != QuestionType.FILL }.forEach {
            val q = Question(type = it, responseJson = spec)
            assertFalse(q.isLongTextAnswer())
            assertEquals(it.label, q.typeLabel)
        }
        assertEquals("证明", Question(type = QuestionType.SUBJECTIVE, responseJson = spec).typeLabel)
    }

    @Test
    fun long_text_fill_is_not_split_into_blanks() {
        val q = Question(
            id = 3, type = QuestionType.FILL,
            responseJson = ResponseSpec(kind = "longText", expectedCount = 3).toJson().toString()
        )
        assertTrue(q.isLongTextAnswer())
    }
}
