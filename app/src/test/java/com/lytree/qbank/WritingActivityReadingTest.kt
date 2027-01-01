package com.lytree.qbank

import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.SessionItemSpec
import com.lytree.qbank.ui.WritingActivity
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows

@RunWith(RobolectricTestRunner::class)
class WritingActivityReadingTest {
    @Test fun fullScreenUsesFrozenMaterialAndRestoresSelectionAcrossReentry() {
        val context = RuntimeEnvironment.getApplication()
        QBankDb.closeInstance()
        val db = QBankDb.get(context)
        try {
            val sql = db.writableDatabase
            val material = "开头原文。\n\n" + "这是长材料。".repeat(150) + "\n\n冻结末段唯一标记"
            sql.execSQL("INSERT INTO papers(id,name,profile,source_kind) VALUES(1,'合成语文','CHINESE','mock')")
            sql.execSQL("INSERT INTO questions(id,type,stem,material,score,subject,answer) VALUES(?,?,?,?,?,?,?)",
                arrayOf<Any>(12,"subjective","冻结题目",material,10.0,"语文","参考示例"))
            val rid = db.createSession(1, "writing-qa", "practice", "paper", items=listOf(SessionItemSpec(12)))
            val frozen = db.sessionQuestions(rid).single()
            sql.execSQL("UPDATE questions SET stem='现题改写',material='现材料改写' WHERE id=12")
            val intent = WritingActivity.intent(context, frozen, rid, 1, "", "甲，乙。", null, 1, true, 1f, "CHINESE")
            val first = Robolectric.buildActivity(WritingActivity::class.java, intent).setup()
            val activity = first.get()
            waitBound(activity)
            val toggle = activity.findViewById<Button>(R.id.btnReadingMaterial)
            val panel = activity.findViewById<View>(R.id.readingMaterial)
            val edit = activity.findViewById<EditText>(R.id.writingEdit)
            assertTrue(activity.findViewById<TextView>(R.id.questionSummary).text.toString().contains("冻结题目"))
            assertEquals(View.GONE, panel.visibility)
            edit.setSelection(1,3)
            toggle.performClick()
            assertEquals(View.VISIBLE, panel.visibility)
            val rendered = textOf(activity.findViewById(R.id.readingMaterialContent))
            assertTrue(rendered.contains("冻结末段唯一标记"))
            assertFalse(rendered.contains("现材料改写"))
            toggle.performClick()
            assertEquals(View.GONE, panel.visibility)
            assertEquals("甲，乙。", edit.text.toString())
            assertEquals(1, edit.selectionStart)
            assertEquals(3, edit.selectionEnd)
            first.pause().stop().destroy()
            DbWrites.flush()

            val second = Robolectric.buildActivity(WritingActivity::class.java, intent).setup()
            waitBound(second.get())
            val restored = second.get().findViewById<EditText>(R.id.writingEdit)
            assertEquals("甲，乙。", restored.text.toString())
            assertEquals(1, restored.selectionStart)
            assertEquals(3, restored.selectionEnd)
            assertEquals(View.GONE, second.get().findViewById<View>(R.id.readingMaterial).visibility)
            second.pause().stop().destroy()
        } finally {
            DbWrites.flush()
            QBankDb.closeInstance()
        }
    }

    private fun waitBound(activity: WritingActivity) {
        repeat(300) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (activity.findViewById<View>(R.id.btnReadingMaterial).visibility == View.VISIBLE) return
            Thread.sleep(10)
        }
        fail("WritingActivity async frozen question did not bind")
    }

    private fun textOf(view: View): String = when(view) {
        is TextView -> view.text.toString()
        is ViewGroup -> (0 until view.childCount).joinToString("\n") { textOf(view.getChildAt(it)) }
        else -> ""
    }
}
