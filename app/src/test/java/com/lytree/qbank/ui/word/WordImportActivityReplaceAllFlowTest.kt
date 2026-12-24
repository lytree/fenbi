package com.lytree.qbank.ui.word

import android.app.Dialog
import android.os.Looper
import android.view.View
import android.widget.TextView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.importer.WordOutcome
import com.lytree.qbank.data.model.Word
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
class WordImportActivityReplaceAllFlowTest {

    private val app = RuntimeEnvironment.getApplication()

    @Before
    fun setUp() {
        QBankDb.closeInstance()
        app.deleteDatabase(QBankDb.DB_NAME)
        ShadowDialog.reset()
    }

    @After
    fun tearDown() {
        ShadowDialog.reset()
        QBankDb.closeInstance()
    }

    private fun setField(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name).apply { isAccessible = true }
        field.set(target, value)
    }

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    @Test
    fun `replaceAll full parsed selection requires confirmation before clearing existing words`() {
        val activity = Robolectric.buildActivity(WordImportActivity::class.java).setup().get()
        val db = QBankDb.get(activity)
        db.writableDatabase.delete("words", null, null)
        db.upsertWords(listOf(Word(text = "old-word")))

        val parsed = (1..10).map { Word(text = "new-$it") }
        val adapter = activity.javaClass.getDeclaredField("previewAdapter").apply { isAccessible = true }
            .get(activity) as WordPreviewAdapter
        adapter.submit(parsed)
        adapter.selectAll()
        setField(activity, "replaceAll", true)
        setField(
            activity,
            "outcome",
            WordOutcome(format = "xlsx", total = parsed.size, words = parsed, issues = emptyList()),
        )

        WordImportActivity::class.java.getDeclaredMethod("doImport").apply { isAccessible = true }.invoke(activity)
        idleMain()

        val dialog: Dialog? = ShadowDialog.getLatestDialog()
        assertNotNull(dialog)
        assertTrue(dialog!!.isShowing)
        assertEquals(1, db.countWords())
        val message = dialog.findViewById<TextView>(R.id.tvMessage).text.toString()
        assertTrue(message.contains("覆盖整个词库"))
        assertTrue(message.contains("当前词库已有 1 条"))
        assertTrue(message.contains("本次勾选 10 条"))
        assertTrue(message.contains("实际将写入 10 个不同词条"))
        assertTrue(message.contains("将删除未被本次写入覆盖的旧词条 1 条"))
        assertFalse(message.contains("本次只勾了部分导入词条"))

        dialog.findViewById<View>(R.id.btnCancel).performClick()
        idleMain()
        assertEquals(1, db.countWords())
    }
}
