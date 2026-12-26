package com.lytree.qbank

import com.lytree.qbank.ui.render.QTextParser
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** 直接读取共享 qtext 向量，避免三端各复制一份样例后逐渐漂移。 */
class QTextContractTest {
    private val root = File(requireNotNull(System.getProperty("qbank.workspaceRoot")))
    private val vectors = JSONArray(File(root, "tools/contracts/qtext-vectors.json").readText())

    @Test
    fun sharedVectorsMatchAndroidStructure() {
        for (i in 0 until vectors.length()) {
            val vector = vectors.getJSONObject(i)
            val name = vector.getString("name")
            val profile = if (vector.optString("profile") == "inline") {
                QTextParser.Profile.INLINE
            } else {
                QTextParser.Profile.BLOCK
            }
            val doc = QTextParser.parse(vector.getString("input"), profile)
            val expected = vector.getJSONObject("expected")
            assertEquals(name, expected.getJSONArray("types").toStrings(), doc.blocks.map { it.typeName() })

            if (expected.has("diagnosticCodes")) {
                assertEquals(
                    name,
                    expected.getJSONArray("diagnosticCodes").toStrings(),
                    doc.diagnostics,
                )
            }
            if (expected.has("table")) {
                val table = doc.blocks.filterIsInstance<QTextParser.Block.Table>().single().table
                val expectedTable = expected.getJSONObject("table")
                assertEquals(name, expectedTable.getInt("rows"), table.rows.size)
                table.rows.forEach { row ->
                    assertEquals(name, expectedTable.getInt("columns"), row.size)
                }
                if (expectedTable.has("align")) {
                    assertEquals(
                        name,
                        expectedTable.getJSONArray("align").toStrings(),
                        table.align.map { it.name.lowercase() },
                    )
                }
                if (expectedTable.has("lastRowText")) {
                    assertEquals(
                        name,
                        expectedTable.getJSONArray("lastRowText").toStrings(),
                        table.rows.last(),
                    )
                }
            }
            if (expected.has("codeValues")) {
                assertEquals(
                    name,
                    expected.getJSONArray("codeValues").toStrings(),
                    doc.blocks.filterIsInstance<QTextParser.Block.Code>().map { it.value },
                )
            }
            if (expected.has("listStarts")) {
                assertEquals(
                    name,
                    expected.getJSONArray("listStarts").toInts(),
                    doc.blocks.filterIsInstance<QTextParser.Block.ListBlock>().map { it.start },
                )
            }
            if (expected.has("imageSrcs")) {
                assertEquals(
                    name,
                    expected.getJSONArray("imageSrcs").toStrings(),
                    doc.blocks.filterIsInstance<QTextParser.Block.Image>().map { it.image.src },
                )
            }
            if (expected.has("imageSizes")) {
                assertEquals(
                    name,
                    expected.getJSONArray("imageSizes").toStrings(),
                    doc.blocks.filterIsInstance<QTextParser.Block.Image>().map {
                        if (it.image.full) "full" else "natural"
                    },
                )
            }
        }
    }

    private fun QTextParser.Block.typeName(): String = when (this) {
        is QTextParser.Block.Paragraph -> "paragraph"
        is QTextParser.Block.Heading -> "heading"
        is QTextParser.Block.ListBlock -> "list"
        is QTextParser.Block.Quote -> "quote"
        is QTextParser.Block.Table -> "table"
        is QTextParser.Block.Image -> "image"
        is QTextParser.Block.Code -> "code"
        QTextParser.Block.Divider -> "divider"
    }

    private fun JSONArray.toStrings(): List<String> = (0 until length()).map { getString(it) }
    private fun JSONArray.toInts(): List<Int> = (0 until length()).map { getInt(it) }
}
