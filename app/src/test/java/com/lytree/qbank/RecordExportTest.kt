package com.lytree.qbank

import com.lytree.qbank.data.export.RecordExport
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.data.model.SessionHeader
import com.lytree.qbank.data.model.SessionItem
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** TR-11.3：记录导出包含模式/来源/设置/题序/暂计最终分/待评，中文长文与特殊字符可回读。 */
@RunWith(RobolectricTestRunner::class)
class RecordExportTest {

    private val longText = buildString {
        append("鄱阳湖：长江中下游，\"五河\"尾闾。\n")
        append("路径 C:\\题库\\2025年\n")
        repeat(120) { append("长文段落$it，含逗号与引号\"。") }
    }

    private fun question(
        id: Long,
        gid: String,
        subject: String,
        type: QuestionType = QuestionType.FILL,
    ) = Question(
        id = id,
        type = type,
        stem = "第 $id 题",
        subject = subject,
        gid = gid,
        score = 2.0,
    )

    private fun header() = SessionHeader(
        recordId = 7L,
        clientSessionId = "cs-7",
        sessionMode = "practice",
        sourceType = "wrong",
        sourceKey = "wrong:includePartial",
        preset = "wrong_redo",
        settingsJson = """{"timingEnabled":false,"feedback":"after_confirm"}""",
        gradingStatus = "pending_review",
        selectionJson = """{"questionGids":["q-2","q-1"]}""",
        paperKindSnapshot = "mock",
        profileSnapshot = "civil",
        contentFingerprint = "fp-7",
        lastPosition = 1,
        lastSavedAt = 100,
        syncRev = 3,
    )

    private fun record() = ExamRecord(
        id = 7L,
        paperId = 1L,
        name = "错题重练",
        paperName = "行测模拟卷",
        mode = "practice",
        startedAt = 10L,
        submittedAt = 20L,
        durationSec = 60,
        totalCount = 2,
        answeredCount = 2,
        correctCount = 0,
        partialCount = 0,
        score = 2.0,
        fullScore = 4.0,
        status = "done",
        sessionMode = "practice",
        sourceType = "wrong",
        preset = "wrong_redo",
        gradingStatus = "pending_review",
        results = listOf(
            AnswerResult(
                question = question(1L, "q-1", "言语理解"),
                userAnswer = longText,
                earned = 2.0,
                full = 2.0,
                correct = true,
                partial = false,
            ),
            AnswerResult(
                question = question(2L, "q-2", "数量关系", QuestionType.SUBJECTIVE),
                userAnswer = "待确认",
                earned = 0.0,
                full = 2.0,
                correct = false,
                partial = false,
                pendingReview = true,
                reviewStatus = ReviewStatus.PENDING_REVIEW.code,
            ),
        ),
    )

    private fun bundle() = RecordExport.Bundle(
        record = record(),
        header = header(),
        items = listOf(
            SessionItem(id = 2L, recordId = 7L, position = 0, questionId = 2L),
            SessionItem(id = 1L, recordId = 7L, position = 1, questionId = 1L),
        ),
    )

    @Test
    fun `json 按会话题序导出并保留来源设置与暂计最终分`() {
        val json = RecordExport.buildJson(bundle(), exportedAt = 999)

        assertEquals(RecordExport.FORMAT, json.getString("format"))
        assertEquals(999L, json.getLong("exportedAt"))
        val record = json.getJSONObject("record")
        assertEquals("wrong_redo", record.getString("preset"))
        assertEquals("wrong", record.getString("sourceType"))
        assertEquals("cs-7", record.getString("clientSessionId"))
        assertEquals("mock", record.getString("paperKindSnapshot"))
        assertEquals("fp-7", record.getString("contentFingerprint"))
        assertFalse(record.getJSONObject("settings").getBoolean("timingEnabled"))
        assertEquals(2.0, record.getDouble("provisionalScore"), 0.0)
        assertTrue("有题待评时 finalScore 必须是 null", record.isNull("finalScore"))
        assertEquals(1, record.getInt("lastPosition"))

        val questions = json.getJSONArray("questions")
        assertEquals(2, questions.length())
        // 会话快照顺序：q-2 在前，q-1 在后；中文长文和特殊字符原样保留
        assertEquals("q-2", questions.getJSONObject(0).getString("questionGid"))
        assertEquals("pending_review", questions.getJSONObject(0).getString("status"))
        assertEquals("q-1", questions.getJSONObject(1).getString("questionGid"))
        assertEquals(longText, questions.getJSONObject(1).getString("userAnswer"))
        assertEquals("right", questions.getJSONObject(1).getString("status"))
        assertFalse(json.toString().contains("token"))
    }

    @Test
    fun `csv 含中文长文特殊字符与待评状态并可回读`() {
        val csv = RecordExport.buildCsv(bundle(), exportedAt = 999)
        val rows = parseCsv(csv)
        assertEquals(3, rows.size)
        val head = rows[0]
        assertEquals("recordName", head[0])
        assertTrue(head.indexOf("pendingReview") > 0)
        assertTrue(head.indexOf("provisionalScore") > 0)

        val pendingRow = rows[1]
        assertEquals("q-2", pendingRow[head.indexOf("questionGid")])
        assertEquals("pending_review", pendingRow[head.indexOf("answerStatus")])
        assertEquals("true", pendingRow[head.indexOf("pendingReview")])
        assertEquals("0", pendingRow[head.indexOf("earned")])

        val longRow = rows[2]
        assertEquals("q-1", longRow[head.indexOf("questionGid")])
        assertEquals(longText, longRow[head.indexOf("userAnswer")])
        assertEquals("wrong_redo", longRow[head.indexOf("preset")])
        assertEquals("mock", longRow[head.indexOf("paperKindSnapshot")])
        // 待评未确认时，最终分留空；暂计分仍写出
        assertEquals("", longRow[head.indexOf("finalScore")])
        assertEquals("2", longRow[head.indexOf("provisionalScore")])
        assertTrue(csv.contains("\"\"五河\"\""))
    }

    @Test
    fun `旧记录没有会话题集时保持结果原顺序`() {
        val csv = RecordExport.buildCsv(
            RecordExport.Bundle(record = record(), header = null, items = emptyList()),
            exportedAt = 1,
        )
        val rows = parseCsv(csv)
        val head = rows[0]
        assertEquals("q-1", rows[1][head.indexOf("questionGid")])
        assertEquals("q-2", rows[2][head.indexOf("questionGid")])
        // 无会话头时退回记录本身的模板/来源字段
        assertEquals("wrong_redo", rows[1][head.indexOf("preset")])
    }

    @Test
    fun `题目结果都在快照里时不会重复追加`() {
        val rows = RecordExport.rows(bundle())
        assertEquals(listOf(0, 1), rows.map { it.position })
        assertEquals(listOf(2L, 1L), rows.map { it.result.question.id })
    }

    @Test
    fun `确认后的主观题给最终分`() {
        val confirmed = record().copy(
            // 人工确认后记录汇总会被重算为 4 分（QBankDb.updateAnswerScore）。
            score = 4.0,
            results = listOf(
                record().results[0],
                record().results[1].copy(
                    pendingReview = false,
                    reviewStatus = ReviewStatus.CONFIRMED.code,
                    selfEarned = 2.0,
                    earned = 2.0,
                    correct = true,
                ),
            ),
        )
        val json = RecordExport.buildJson(RecordExport.Bundle(confirmed, header(), emptyList()), 1)
        assertEquals(4.0, json.getJSONObject("record").getDouble("finalScore"), 0.0)
    }

    /** 最小 RFC 4180 解析：只用于校验导出，不引入第三方依赖。 */
    private fun parseCsv(text: String): List<List<String>> {
        val rows = ArrayList<List<String>>()
        var row = ArrayList<String>()
        val cell = StringBuilder()
        var quoted = false
        var i = 0
        while (i < text.length) {
            val c = text[i]
            when {
                quoted && c == '"' && i + 1 < text.length && text[i + 1] == '"' -> {
                    cell.append('"'); i++
                }
                c == '"' -> quoted = !quoted
                !quoted && c == ',' -> {
                    row.add(cell.toString()); cell.setLength(0)
                }
                !quoted && (c == '\r' || c == '\n') -> {
                    if (c == '\r' && i + 1 < text.length && text[i + 1] == '\n') i++
                    row.add(cell.toString()); cell.setLength(0)
                    if (row.any { it.isNotEmpty() } || row.size > 1) rows.add(row)
                    row = ArrayList()
                }
                else -> cell.append(c)
            }
            i++
        }
        if (cell.isNotEmpty() || row.isNotEmpty()) {
            row.add(cell.toString())
            rows.add(row)
        }
        return rows
    }
}
