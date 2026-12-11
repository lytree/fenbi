package com.lytree.qbank.ui.word

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WordImportReplaceAllConfirmationTest {

    @Test
    fun `full replace shows current incoming retained and deleted counts`() {
        // current=1000 parsed=10 selected=10; one incoming word already exists.
        val message = replaceAllConfirmationMessage(
            existingTotal = 1000,
            selectedCount = 10,
            parsedTotal = 10,
            willWriteCount = 10,
            retainedOrOverwrittenCount = 1,
            willDeleteCount = 999,
        )

        assertTrue(message.contains("当前词库已有 1000 条"))
        assertTrue(message.contains("本次勾选 10 条"))
        assertTrue(message.contains("实际将写入 10 个不同词条"))
        assertTrue(message.contains("将保留 / 覆盖已有词条 1 条"))
        assertTrue(message.contains("将删除未被本次写入覆盖的旧词条 999 条"))
        assertTrue(message.contains("覆盖会先清空整个词库"))
        assertFalse(message.contains("本次只勾了部分导入词条"))
    }

    @Test
    fun `partial selection explicitly says only part of parsed file is selected`() {
        val message = replaceAllConfirmationMessage(
            existingTotal = 1000,
            selectedCount = 1,
            parsedTotal = 10,
            willWriteCount = 1,
            retainedOrOverwrittenCount = 0,
            willDeleteCount = 1000,
        )

        assertTrue(message.contains("本次只勾了部分导入词条"))
        assertTrue(message.contains("当前词库已有 1000 条"))
        assertTrue(message.contains("本次勾选 1 条"))
        assertTrue(message.contains("将删除未被本次写入覆盖的旧词条 1000 条"))
    }

    @Test
    fun `cancel safety backup and restoration consequences are explicit`() {
        val message = replaceAllConfirmationMessage(
            existingTotal = 1,
            selectedCount = 1,
            parsedTotal = 1,
            willWriteCount = 1,
            retainedOrOverwrittenCount = 1,
            willDeleteCount = 0,
        )

        assertTrue(message.contains("取消不会改变"))
        assertTrue(message.contains("删除后可用安全备份恢复，也可重新导入"))
    }
}
