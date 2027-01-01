package com.lytree.qbank

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.importer.DisciplineSpecValidator
import com.lytree.qbank.data.importer.Field
import com.lytree.qbank.data.importer.Normalizer
import com.lytree.qbank.data.importer.RawQuestion
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.TaskKind
import com.lytree.qbank.ui.exam.EnglishInput
import com.lytree.qbank.ui.exam.GridPaper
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
    fun cloze_aliases_keep_blank_type_and_explicit_spec() {
        for (name in listOf("完形", "完形填空", "完形填空题", "cloze")) {
            val raw = RawQuestion(1)
            raw.put(Field.TYPE, name)
            raw.put(Field.STEM, "Passage")
            raw.put(Field.ANSWER, "A||B||C")
            val q = requireNotNull(Normalizer.toQuestion(raw, mutableListOf()))
            assertEquals(QuestionType.FILL, q.type)
            assertEquals("blanks", JSONObject(q.responseJson).getString("kind"))
            assertTrue(JSONObject(q.responseJson).getBoolean("cloze"))
            raw.put(Field.RESPONSE_SPEC, """{"version":1,"kind":"blanks","expectedCount":3,"future":"keep"}""")
            val spec = JSONObject(requireNotNull(Normalizer.toQuestion(raw, mutableListOf())).responseJson)
            assertTrue(spec.getBoolean("cloze"))
            assertEquals(3, spec.getInt("expectedCount"))
            assertEquals("keep", spec.getString("future"))
        }
    }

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

    @Test
    fun shared_long_text_vectors_match_web() {
        val summary = Question(
            id = 6, type = QuestionType.SUBJECTIVE, subject = "申论",
            responseJson = JSONObject()
                .put("kind", "longText")
                .put("taskKind", "summary")
                .put("charCount", "excluding_punctuation")
                .put("minChars", 100).put("maxChars", 300).put("recommendedChars", 250)
                .toString()
        )
        val r1 = LongTextRules.forQuestion(summary)
        val s1 = r1.status("走访，社区。")
        assertEquals(4, s1.count)
        assertFalse(s1.overMax)
        assertTrue(s1.belowMin)
        assertEquals("距最低字数还差 96 字", LongTextAnswer.warningText(r1, s1))
        assertEquals(
            "归纳概括：要点清楚、条理分明；不少于 100 字 · 不超过 300 字 · 建议 250 字左右；不计标点",
            LongTextAnswer.hint(r1)
        )

        val proof = Question(
            id = 7, type = QuestionType.SUBJECTIVE, subject = "数学",
            responseJson = JSONObject()
                .put("kind", "longText")
                .put("taskKind", "proof")
                .put("hardMax", true).put("maxChars", 4)
                .toString()
        )
        val r2 = LongTextRules.forQuestion(proof)
        val s2 = r2.status("走访社区。")
        assertEquals(5, s2.count)
        assertTrue(s2.overMax)
        assertEquals("已达上限 4 字，本次输入未写入；请先精简", LongTextAnswer.warningText(r2, s2))
        assertEquals(
            "可输入证明步骤；也可点“手写批注”写推导过程；不超过 4 字；含标点",
            LongTextAnswer.hint(r2)
        )
    }

    @Test
    fun response_spec_validator_accepts_three_end_long_text_kind_union() {
        for (kind in listOf("longText", "handwriting", "subjective")) {
            val spec = DisciplineSpecValidator.validateResponse("""{"version":1,"kind":"$kind"}""")
            assertEquals(kind, spec?.kind)
        }
        val fillSubjective = Question(
            id = 4, type = QuestionType.FILL,
            responseJson = ResponseSpec(kind = "subjective").toJson().toString()
        )
        assertTrue(fillSubjective.isLongTextAnswer())
        val fillHandwriting = Question(
            id = 5, type = QuestionType.FILL,
            responseJson = ResponseSpec(kind = "handwriting").toJson().toString()
        )
        assertTrue(fillHandwriting.isLongTextAnswer())
    }

    @Test
    fun response_spec_validator_rejects_non_boolean_hard_max() {
        val ok = DisciplineSpecValidator.validateResponse(
            """{"version":1,"kind":"longText","maxChars":100,"hardMax":true}"""
        )
        assertTrue(ok != null)
        val err = runCatching {
            DisciplineSpecValidator.validateResponse("""{"version":1,"kind":"longText","hardMax":"yes"}""")
        }.exceptionOrNull()
        assertTrue(err is IllegalArgumentException)
        assertEquals("hardMax 必须是布尔值", err?.message)
    }

    @Test
    fun english_word_count_matches_web_vectors() {
        assertEquals(6, LongTextAnswer.countWords("Hello world, this is a test."))
        assertEquals(3, LongTextAnswer.countWords("don't stop well-known"))
        assertEquals(3, LongTextAnswer.countWords("Hello 世界"))
        assertEquals(0, LongTextAnswer.countWords("   "))

        val q = Question(
            id = 8, type = QuestionType.SUBJECTIVE, subject = "英语",
            responseJson = JSONObject()
                .put("kind", "longText")
                .put("taskKind", "essay")
                .put("countUnit", "words")
                .put("minChars", 80).put("maxChars", 120).put("recommendedChars", 100)
                .toString()
        )
        val rules = LongTextRules.forQuestion(q)
        assertTrue(rules.countingWords)
        assertEquals("词", rules.unit)
        assertEquals("按英文词数", rules.basis)
        val status = rules.status("Hello world, this is a test.")
        assertEquals(6, status.count)
        assertEquals(
            "作文：围绕主题，结构完整；不少于 80 词 · 不超过 120 词 · 建议 100 词左右；按英文词数",
            LongTextAnswer.hint(rules)
        )
        assertEquals("6/120 词 · 按英文词数", LongTextAnswer.progressText(rules, status))
        assertEquals("距最低词数还差 74 词", LongTextAnswer.warningText(rules, status))
        assertFalse(LongTextAnswer.acceptsEdit("hello world", "hello world again", rules.copy(hardMax = true, maxChars = 2)))
    }

    @Test
    fun paper_count_unit_fills_missing_question_field_only() {
        val q = Question(
            id = 9, type = QuestionType.SUBJECTIVE, subject = "英语",
            responseJson = """{"kind":"longText","maxChars":120}"""
        )
        val inherited = LongTextRules.forQuestion(
            q, PaperTextConfig(countUnit = ResponseSpec.COUNT_UNIT_WORDS)
        )
        assertEquals(ResponseSpec.COUNT_UNIT_WORDS, inherited.countUnit)
        val explicit = q.copy(
            responseJson = """{"kind":"longText","maxChars":120,"countUnit":"chars"}"""
        )
        assertEquals(
            ResponseSpec.COUNT_UNIT_CHARS,
            LongTextRules.forQuestion(
                explicit, PaperTextConfig(countUnit = ResponseSpec.COUNT_UNIT_WORDS)
            ).countUnit
        )
    }

    @Test
    fun grid_paper_only_applies_to_char_counting_and_clamps_cols() {
        val q = Question(
            id = 10, type = QuestionType.SUBJECTIVE, subject = "语文",
            responseJson = """{"kind":"longText","taskKind":"essay","gridPaper":true,"gridCols":25}"""
        )
        val rules = LongTextRules.forQuestion(q)
        assertTrue(rules.gridPaper)
        assertEquals(25, rules.gridCols)
        val clamped = q.copy(responseJson = """{"kind":"longText","gridPaper":true,"gridCols":99}""")
        assertEquals(20, LongTextRules.forQuestion(clamped).gridCols)
        val words = q.copy(
            responseJson = """{"kind":"longText","gridPaper":true,"countUnit":"words"}"""
        )
        assertFalse(LongTextRules.forQuestion(words).gridPaper)
    }

    @Test
    fun grid_paper_layout_and_indent_match_web() {
        assertEquals(0, GridPaper.layout("", 20).lines)
        assertEquals(1, GridPaper.layout("第一段", 25).lines)
        assertEquals(2, GridPaper.layout("第一段" + "字".repeat(25), 25).lines)
        assertEquals(1.0, GridPaper.cellWidth('中'.code), 0.0)
        assertEquals(0.5, GridPaper.cellWidth('A'.code), 0.0)
        assertEquals(0.0, GridPaper.cellWidth(0x0301), 0.0)
        assertEquals("　　第一段" to 2, GridPaper.insertParagraphIndent("第一段", 0))
        val once = GridPaper.insertParagraphIndent("第一段", 0)
        assertEquals(once, GridPaper.insertParagraphIndent(once.first, 2))
    }

    @Test
    fun response_spec_validator_checks_count_unit_and_grid_paper_fields() {
        assertTrue(
            DisciplineSpecValidator.validateResponse(
                """{"version":1,"kind":"longText","countUnit":"words","minChars":80,"maxChars":120}"""
            ) != null
        )
        assertTrue(
            DisciplineSpecValidator.validateResponse(
                """{"version":1,"kind":"longText","gridPaper":true,"gridCols":25}"""
            ) != null
        )
        val badUnit = runCatching {
            DisciplineSpecValidator.validateResponse("""{"version":1,"kind":"longText","countUnit":"lines"}""")
        }.exceptionOrNull()
        assertEquals("countUnit 非法：lines", badUnit?.message)
        val badGrid = runCatching {
            DisciplineSpecValidator.validateResponse("""{"version":1,"kind":"longText","gridPaper":"yes"}""")
        }.exceptionOrNull()
        assertEquals("gridPaper 必须是布尔值", badGrid?.message)
        val badCols = runCatching {
            DisciplineSpecValidator.validateResponse("""{"version":1,"kind":"longText","gridCols":9}""")
        }.exceptionOrNull()
        assertEquals("gridCols 必须是 10–40 的整数", badCols?.message)
    }

    @Test
    fun english_input_helpers_match_web() {
        val q = Question(id = 11, type = QuestionType.FILL, subject = "英语")
        assertTrue(EnglishInput.isEnglishQuestion(q, "GENERAL"))
        assertTrue(EnglishInput.isEnglishQuestion(Question(subject = "数学"), "ENGLISH"))
        assertFalse(EnglishInput.isEnglishQuestion(Question(subject = "语文"), "CHINESE"))
        assertEquals("判分：不区分大小写 · 忽略标点", EnglishInput.judgeHint(null))
        assertEquals(
            "判分：区分大小写 · 标点参与比较",
            EnglishInput.judgeHint(ResponseSpec(caseSensitive = true, ignorePunctuation = false))
        )
        assertEquals("输入英文答案", EnglishInput.blankPlaceholder(false))
        assertEquals("输入数值（可带单位）", EnglishInput.blankPlaceholder(true))
        assertEquals("请填写英文答案，交卷后待人工评分。", EnglishInput.writingPlaceholder())
    }
    @Test
    fun explicit_chars_and_soft_limit_override_paper_words_hard_limit_with_grid() {
        val q = Question(type = QuestionType.SUBJECTIVE, responseJson =
            """{"version":1,"kind":"longText","countUnit":"chars","hardMax":false,"gridPaper":true,"gridCols":40}""")
        val rules = LongTextRules.forQuestion(q, PaperTextConfig(hardMax = true, countUnit = "words"))
        assertEquals("chars", rules.countUnit)
        assertFalse(rules.hardMax)
        assertTrue(rules.gridPaper)
        assertEquals(40, rules.gridCols)
    }
}
