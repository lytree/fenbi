package com.lytree.qbank

import com.lytree.qbank.data.cloud.LibraryPrefetch
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.formula.FormulaKey
import com.lytree.qbank.data.media.MediaCache
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 拉库后的资源收集与媒体 id 识别（Task 7 TR-7.1 / TR-7.3）。
 *
 * 只测纯逻辑：去重、只扫题目正文、路径穿越与非法 id 被拒绝。
 * 真实下载、原子替换与断网显示需要设备走查。
 */
class LibraryPrefetchTest {

    private fun question(
        stem: String = "",
        material: String = "",
        analysis: String = "",
        options: List<Option> = emptyList(),
    ) = Question(
        type = QuestionType.SINGLE,
        stem = stem,
        material = material,
        options = options,
        answer = "A",
        analysis = analysis,
    )

    private fun sets(vararg questions: Question): List<SetImport> = listOf(
        SetImport(
            title = "组",
            source = "test",
            papers = listOf(
                PaperImport(
                    name = "卷",
                    description = "",
                    durationMin = 0,
                    questions = questions.toList(),
                )
            ),
        )
    )

    @Test
    fun formulas_are_collected_from_all_visible_fields_and_deduped() {
        val list = sets(
            question(
                stem = "求 \$x^2\$ 的值，再看 \$x^2\$",
                material = "材料 \$\$\\frac{1}{2}\$\$",
                analysis = "解析 \$a+b\$",
                options = listOf(Option("A", "\$c\$"), Option("B", "纯文本")),
            ),
            question(stem = "重复 \$c\$"),
        )
        val requests = LibraryPrefetch.collectFormulas(list)
        val keys = requests.map { it.key }.toSet()
        assertEquals(4, requests.size)
        assertEquals(
            setOf(
                FormulaKey.of("x^2", false),
                FormulaKey.of("\\frac{1}{2}", true),
                FormulaKey.of("a+b", false),
                FormulaKey.of("c", false),
            ),
            keys,
        )
    }

    @Test
    fun images_are_collected_from_question_text_only() {
        val list = sets(
            question(
                stem = "看图 ![](/v1/files/abc123)",
                material = "材料 ![](/v1/files/abc123) 和 ![](/v1/files/def-456.png)",
                options = listOf(Option("A", "![](/v1/files/opt_1)")),
            )
        )
        assertEquals(listOf("abc123", "def-456.png", "opt_1"), LibraryPrefetch.collectImageIds(list))
    }

    @Test
    fun media_id_is_extracted_from_relative_and_absolute_references() {
        assertEquals("abc123", MediaCache.fileIdOf("/v1/files/abc123"))
        assertEquals("abc123", MediaCache.fileIdOf("https://host.example/v1/files/abc123"))
        assertEquals("abc123", MediaCache.fileIdOf("https://host.example/v1/files/abc123?x=1"))
        assertEquals("abc123", MediaCache.fileIdOf("/v1/files/abc123/raw"))
        assertNull(MediaCache.fileIdOf("https://host.example/other/abc123"))
        assertNull(MediaCache.fileIdOf("/sdcard/Download/图1.png"))
        assertNull(MediaCache.fileIdOf(""))
    }

    @Test
    fun traversal_like_ids_are_rejected() {
        assertNull(MediaCache.fileIdOf("/v1/files/"))
        // 切出来的片段交给 isSafeFileId 判定：`..`、分隔符、空串都不许进文件路径
        assertFalse(MediaCache.isSafeFileId(".."))
        assertFalse(MediaCache.isSafeFileId("../etc/passwd"))
        assertFalse(MediaCache.isSafeFileId("a/b"))
        assertFalse(MediaCache.isSafeFileId(""))
        assertTrue(MediaCache.isSafeFileId("abc123.png"))
        assertTrue(MediaCache.isSafeFileId("def-456_7"))
    }
}
