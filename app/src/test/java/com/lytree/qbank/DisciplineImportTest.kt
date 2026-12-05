package com.lytree.qbank

import com.lytree.qbank.data.importer.CsvImporter
import com.lytree.qbank.data.importer.DisciplineSpecValidator
import com.lytree.qbank.data.importer.ImportIssue
import com.lytree.qbank.data.importer.ImportFormat
import com.lytree.qbank.data.importer.Importer
import com.lytree.qbank.data.importer.Normalizer
import com.lytree.qbank.data.importer.RawQuestion
import com.lytree.qbank.data.importer.XlsxWriter
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DisciplineImportTest {

    private fun normalize(table: List<List<String>>): Pair<List<Question>, List<ImportIssue>> {
        val issues = ArrayList<ImportIssue>()
        val raw = CsvImporter.parseRows(table, issues).questions
        val questions = raw.mapNotNull { Normalizer.toQuestion(it, issues) }
        return questions to issues
    }

    @Test
    fun optionless_subjective_fill_match_and_order_are_imported() {
        val table = listOf(
            listOf("题型", "题干", "答案", "得分点", "最少字数", "最多字数", "建议字数"),
            listOf("主观题", "概括问题", "参考答案", "要点一;要点二", "100", "300", "250"),
            listOf("填空题", "三空", "甲||乙|乙二||丙", "", "", "", ""),
            listOf("配对题", "左右配对", "l1=r1;l2=r2", "", "", "", ""),
            listOf("排序题", "排列语句", "a,b,c", "", "", "", "")
        )
        val (questions, issues) = normalize(table)
        assertEquals(4, questions.size)
        assertTrue(issues.none { it.level == ImportIssue.Level.ERROR })
        val subjective = questions[0]
        assertEquals(QuestionType.SUBJECTIVE, subjective.type)
        assertEquals("要点一;要点二", subjective.keywords)
        val response = ResponseSpec.fromJson(subjective.responseJson)!!
        assertEquals(100, response.minChars)
        assertEquals(300, response.maxChars)
        assertEquals(250, response.recommendedChars)
        assertEquals("甲||乙|乙二||丙", questions[1].answer)
        assertEquals(QuestionType.MATCH, questions[2].type)
        assertEquals(QuestionType.ORDER, questions[3].type)
    }

    @Test
    fun invalid_specs_skip_only_bad_rows_with_row_numbers() {
        val response = JSONObject().put("version", 1).put("kind", "number")
            .put("toleranceAbs", -1).toString()
        val rubric = JSONObject().put("version", 1).put("mode", "rubric")
            .put("rubric", org.json.JSONArray().put(
                JSONObject().put("id", "a").put("maxScore", 5)
            )).toString()
        val table = listOf(
            listOf("题型", "题干", "答案", "分值", "作答规格", "评分规格"),
            listOf("填空题", "合法", "1", "2", "", ""),
            listOf("填空题", "坏容差", "1", "2", response, ""),
            listOf("主观题", "坏量表", "参考", "10", "", rubric),
            listOf("主观题", "坏JSON", "参考", "10", "{not-json", ""),
            listOf("未知题型", "应保留", "参考", "10", "", "")
        )
        val (questions, issues) = normalize(table)
        assertEquals("只有合法填空与未知题型转主观题可导入", 2, questions.size)
        assertEquals(listOf("合法", "应保留"), questions.map { it.stem })
        val errors = issues.filter { it.level == ImportIssue.Level.ERROR }
        assertTrue(errors.any { it.rowNo == 3 && it.message.contains("toleranceAbs") })
        assertTrue(errors.any { it.rowNo == 4 && it.message.contains("满分") })
        assertTrue(errors.any { it.rowNo == 5 })
        assertTrue(issues.any { it.level == ImportIssue.Level.WARN && it.message.contains("主观题") })
    }

    @Test
    fun structural_ids_and_counts_are_validated_before_import() {
        fun response(kind: String, count: Int, blankIds: List<String> = emptyList()) =
            JSONObject().put("version", 1).put("kind", kind).put("expectedCount", count).apply {
                if (blankIds.isNotEmpty()) put("blankIds", org.json.JSONArray(blankIds))
            }.toString()

        val table = listOf(
            listOf("题型", "题干", "答案", "作答规格"),
            listOf("填空题", "空数不符", "甲||乙", response("blanks", 3)),
            listOf("填空题", "重复空id", "甲||乙", response("blanks", 2, listOf("b1", "b1"))),
            listOf("配对题", "缺右项", "l1=r1;l2", response("match", 2)),
            listOf("排序题", "重复id", "a,a,b", response("order", 3)),
            listOf("配对题", "合法", "l1=r1;l2=r2", response("match", 2))
        )
        val (questions, issues) = normalize(table)
        assertEquals(1, questions.size)
        assertEquals("合法", questions.single().stem)
        val errors = issues.filter { it.level == ImportIssue.Level.ERROR }
        assertEquals(4, errors.size)
        assertTrue(errors.any { it.rowNo == 2 && it.message.contains("空数") })
        assertTrue(errors.any { it.rowNo == 3 && it.message.contains("blankIds") })
        assertTrue(errors.any { it.rowNo == 4 && it.message.contains("leftId=rightId") })
        assertTrue(errors.any { it.rowNo == 5 && it.message.contains("重复") })
    }

    @Test
    fun profile_aliases_are_strict_for_import_but_unknown_model_defaults_general() {
        assertEquals(PaperProfile.XINGCE, DisciplineSpecValidator.normalizeProfile("行测"))
        assertEquals(PaperProfile.SHENLUN, DisciplineSpecValidator.normalizeProfile("申论"))
        assertEquals(PaperProfile.CHINESE, DisciplineSpecValidator.normalizeProfile("语文"))
        assertEquals(PaperProfile.MATH, DisciplineSpecValidator.normalizeProfile("数学"))
        assertEquals(PaperProfile.ENGLISH, DisciplineSpecValidator.normalizeProfile("英语"))
        assertEquals(PaperProfile.GENERAL, DisciplineSpecValidator.normalizeProfile(""))
        assertNull(DisciplineSpecValidator.normalizeProfile("不存在的考试"))
        assertEquals(PaperProfile.GENERAL, PaperProfile.parse("不存在的考试"))
    }

    @Test
    fun all_new_fields_survive_xlsx_export_and_reimport() {
        val blanks = ResponseSpec(kind = "blanks", expectedCount = 3, blankIds = listOf("b1", "b2", "b3"))
        val number = ResponseSpec(
            kind = "number", expectedCount = 1,
            number = com.lytree.qbank.data.model.NumberSpec(0.01, 0.001, "abs_or_rel", "m", true, mapOf("米" to "m"))
        )
        val longText = ResponseSpec(
            kind = "longText", taskKind = com.lytree.qbank.data.model.TaskKind.APPLICATION,
            minChars = 100, maxChars = 500, recommendedChars = 400
        )
        val match = ResponseSpec(kind = "match", expectedCount = 2)
        val order = ResponseSpec(kind = "order", expectedCount = 3)
        val manual = JSONObject().put("version", 1).put("mode", "manual").toString()
        val questions = listOf(
            Question(type = QuestionType.FILL, stem = "多空", answer = "甲||乙||丙", score = 3.0, responseJson = blanks.toJson().toString()),
            Question(type = QuestionType.FILL, stem = "数值", answer = "10", score = 2.0, responseJson = number.toJson().toString()),
            Question(type = QuestionType.SUBJECTIVE, stem = "应用文", answer = "参考", keywords = "要点", score = 20.0, responseJson = longText.toJson().toString(), gradingJson = manual),
            Question(type = QuestionType.MATCH, stem = "配对", answer = "l1=r1;l2=r2", score = 4.0, responseJson = match.toJson().toString()),
            Question(type = QuestionType.ORDER, stem = "排序", answer = "a,b,c", score = 3.0, responseJson = order.toJson().toString())
        )
        val bytes = XlsxWriter.write(questions, PaperProfile.SHENLUN)
        val first = Importer.build(ImportFormat.XLSX, bytes)
        assertEquals(first.issues.joinToString("\n"), 5, first.imported)
        val reexported = XlsxWriter.write(first.questions, PaperProfile.SHENLUN)
        val second = Importer.build(ImportFormat.XLSX, reexported)
        assertEquals(second.issues.joinToString("\n"), 5, second.imported)
        val decoded = second.questions.associateBy { it.stem }
        assertEquals(listOf("b1", "b2", "b3"), ResponseSpec.fromJson(decoded["多空"]!!.responseJson)!!.blankIds)
        assertEquals("m", ResponseSpec.fromJson(decoded["数值"]!!.responseJson)!!.number!!.unit)
        assertEquals(500, ResponseSpec.fromJson(decoded["应用文"]!!.responseJson)!!.maxChars)
        assertEquals("application", ResponseSpec.fromJson(decoded["应用文"]!!.responseJson)!!.taskKind.code)
        assertEquals(2, ResponseSpec.fromJson(decoded["配对"]!!.responseJson)!!.expectedCount)
        assertEquals(3, ResponseSpec.fromJson(decoded["排序"]!!.responseJson)!!.expectedCount)
        assertEquals("manual", com.lytree.qbank.data.model.GradingSpec.fromJson(decoded["应用文"]!!.gradingJson)!!.mode.code)
        assertEquals("甲||乙||丙", decoded["多空"]!!.answer)
    }

    @Test
    fun match_and_order_item_text_and_ids_round_trip_and_bad_references_fail() {
        val match = ResponseSpec(
            kind = "match", expectedCount = 2,
            lefts = listOf(
                com.lytree.qbank.data.model.ResponseItem("l1", "鲁迅"),
                com.lytree.qbank.data.model.ResponseItem("l2", "老舍")
            ),
            rights = listOf(
                com.lytree.qbank.data.model.ResponseItem("r1", "《茶馆》"),
                com.lytree.qbank.data.model.ResponseItem("r2", "《呐喊》"),
                com.lytree.qbank.data.model.ResponseItem("r3", "干扰项")
            )
        )
        val order = ResponseSpec(
            kind = "order", expectedCount = 3,
            fragments = listOf(
                com.lytree.qbank.data.model.ResponseItem("f1", "首先提出问题"),
                com.lytree.qbank.data.model.ResponseItem("f2", "分析问题"),
                com.lytree.qbank.data.model.ResponseItem("f3", "解决问题")
            )
        )
        val matchJson = match.toJson().toString()
        val orderJson = order.toJson().toString()
        assertEquals("鲁迅", ResponseSpec.fromJson(matchJson)!!.lefts[0].text)
        assertEquals(3, ResponseSpec.fromJson(matchJson)!!.rights.size)
        assertEquals("f2", ResponseSpec.fromJson(orderJson)!!.fragments[1].id)

        val rows = listOf(
            listOf("题型", "题干", "答案", "作答规格"),
            listOf("配对题", "合法配对", "l1=r2;l2=r1", matchJson),
            listOf("排序题", "合法排序", "f1,f2,f3", orderJson),
            listOf("配对题", "未知左项", "l404=r1;l2=r2", matchJson),
            listOf("排序题", "未知片段", "f1,f404,f3", orderJson)
        )
        val (questions, issues) = normalize(rows)
        assertEquals(2, questions.size)
        assertEquals(2, issues.filter { it.level == ImportIssue.Level.ERROR }.size)
        assertTrue(issues.joinToString("\n") { "${it.rowNo}:${it.message}" }, issues.any { it.message.contains("未知 leftId") })
        assertTrue(issues.joinToString("\n") { "${it.rowNo}:${it.message}" }, issues.any { it.message.contains("未知片段") })
    }

    @Test
    fun xlsx_column_names_support_aa_and_beyond() {
        assertEquals("A", XlsxWriter.colName(0))
        assertEquals("Z", XlsxWriter.colName(25))
        assertEquals("AA", XlsxWriter.colName(26))
        assertEquals("AB", XlsxWriter.colName(27))
        assertEquals("AZ", XlsxWriter.colName(51))
        assertEquals("BA", XlsxWriter.colName(52))
    }

    @Test
    fun xlsx_writer_keeps_response_and_grading_specs_round_trip() {
        val response = ResponseSpec(
            kind = "number",
            expectedCount = 1,
            number = com.lytree.qbank.data.model.NumberSpec(toleranceAbs = 0.01, unit = "m")
        ).toJson().toString()
        val grading = JSONObject().put("version", 1).put("mode", "manual").toString()
        val question = Question(
            type = QuestionType.FILL,
            stem = "数值往返",
            answer = "10.00",
            score = 5.0,
            keywords = "得分点",
            responseJson = response,
            gradingJson = grading
        )
        val bytes = XlsxWriter.write(listOf(question))
        val outcome = com.lytree.qbank.data.importer.Importer.build(
            com.lytree.qbank.data.importer.Importer.detect("roundtrip.xlsx", bytes), bytes
        )
        assertEquals(outcome.issues.joinToString("\n"), 1, outcome.imported)
        val decoded = outcome.questions.single()
        assertEquals("10.00", decoded.answer)
        assertEquals("得分点", decoded.keywords)
        assertEquals("m", ResponseSpec.fromJson(decoded.responseJson)?.number?.unit)
        assertEquals(0.01, ResponseSpec.fromJson(decoded.responseJson)?.number?.toleranceAbs!!, 0.0001)
        assertNotNull(decoded.gradingJson)
    }
}
