package com.lytree.qbank

import com.lytree.qbank.data.importer.XlsxReader
import com.lytree.qbank.data.importer.XlsxWriter
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream

class XlsxWriterTest {

    @Test
    fun exported_workbook_keeps_template_headers_and_answer_text() {
        val question = Question(
            id = 1L,
            type = QuestionType.SINGLE,
            stem = "题干 <&> \"引号\"",
            material = "材料",
            options = listOf(Option("A", "甲"), Option("B", "乙")),
            answer = "B",
            analysis = "解析",
            score = 2.0,
        )
        val bytes = XlsxWriter.write(listOf(question))
        assertTrue(bytes.isNotEmpty())

        val sheet = XlsxReader.read(ByteArrayInputStream(bytes))
        val header = sheet.rows.first()
        val row = sheet.rows[1]
        assertEquals("题型", header[0])
        assertTrue(header.contains("选项A"))
        assertTrue(header.contains("选项D"))
        assertTrue(header.contains("答案"))
        assertEquals("单选题", row[0])
        assertEquals(question.stem, row[1])
        assertEquals("甲", row[4])
        assertEquals("乙", row[5])
        assertEquals("B", row[8])
        assertEquals("解析", row[9])
    }
}
