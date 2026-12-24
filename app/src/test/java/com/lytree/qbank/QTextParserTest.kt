package com.lytree.qbank

import com.lytree.qbank.ui.render.QTextParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class QTextParserTest {
    @Test
    fun formulaPipeDoesNotSplitTableCells() {
        val doc = QTextParser.parse(
            "| 函数 | 条件 |\n| :--- | ---: |\n| $|x|$ | 值 |\n| a\\|b | `c|d` |"
        )
        val table = doc.blocks.filterIsInstance<QTextParser.Block.Table>().single().table
        assertEquals(3, table.rows.size)
        assertEquals(listOf(QTextParser.Align.LEFT, QTextParser.Align.RIGHT), table.align)
        assertEquals("\$|x|\$", table.rows[1][0])
        assertEquals("a|b", table.rows[2][0])
        assertEquals("`c|d`", table.rows[2][1])
    }

    @Test
    fun missingCellsArePaddedAndDiagnosed() {
        val doc = QTextParser.parse("| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |")
        val table = doc.blocks.filterIsInstance<QTextParser.Block.Table>().single().table
        assertEquals(3, table.rows.last().size)
        assertEquals("", table.rows.last()[2])
        assertTrue(doc.diagnostics.contains("TABLE_CELL_COUNT"))
    }

    @Test
    fun inlineProfileDoesNotCreateBlocks() {
        val doc = QTextParser.parse("- 甲\n|A|\n# 乙", QTextParser.Profile.INLINE)
        assertEquals(1, doc.blocks.size)
        assertTrue(doc.blocks.single() is QTextParser.Block.Paragraph)
    }

    @Test
    fun fencedCodeKeepsFormulaAndMarkdown() {
        val doc = QTextParser.parse("```text\n\$notFormula\$ **原样**\n```")
        val code = doc.blocks.single() as QTextParser.Block.Code
        assertEquals("\$notFormula\$ **原样**", code.value)
    }

    @Test
    fun crlfNormalizationDoesNotMutateInput() {
        val source = "甲\r\n乙\r丙"
        val doc = QTextParser.parse(source)
        val paragraph = doc.blocks.single() as QTextParser.Block.Paragraph
        assertEquals("甲\n乙\n丙", paragraph.raw)
        assertEquals("甲\r\n乙\r丙", source)
    }
}
