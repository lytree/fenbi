package com.lytree.qbank

import android.content.Context
import android.content.ContextWrapper
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.ui.laneditor.LanEditorStore
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

@RunWith(RobolectricTestRunner::class)
class LanDisciplinePublishTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "lan-discipline-${System.nanoTime()}")
    private lateinit var db: QBankDb

    @After
    fun tearDown() {
        if (::db.isInitialized) db.close()
        dir.deleteRecursively()
    }

    @Test
    fun publish_preserves_profile_and_specs_and_rejects_bad_question_with_position() {
        dir.mkdirs()
        val isolated = object : ContextWrapper(context) {
            override fun getDatabasePath(name: String): File = File(dir, name)
            override fun openOrCreateDatabase(
                name: String,
                mode: Int,
                factory: SQLiteDatabase.CursorFactory?
            ): SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
        }
        db = QBankDb(isolated)
        val store = LanEditorStore(isolated, db, File(dir, "editor"))
        val response = JSONObject()
            .put("version", 1)
            .put("kind", "match")
            .put("expectedCount", 2)
        val sheets = JSONArray().put(JSONObject().apply {
            put("name", "申论新卷")
            put("profile", "SHENLUN")
            put("questions", JSONArray().apply {
                put(JSONObject().apply {
                    put("type", "subjective")
                    put("stem", "概括做法")
                    put("answer", "参考要点")
                    put("score", 20)
                    put("responseSpec", JSONObject().put("version", 1).put("kind", "longText").put("minChars", 100))
                })
                put(JSONObject().apply {
                    put("type", "match")
                    put("stem", "配对")
                    put("answer", "l1=r1;l2=r2")
                    put("score", 4)
                    put("responseSpec", response)
                })
            })
        })

        store.publish("申论组", false, sheets)
        val set = db.listPaperSets(withPapers = true, includeArchived = false).single { it.title == "申论组" }
        val paper = set.papers.single()
        assertEquals(PaperProfile.SHENLUN, paper.profile)
        val questions = db.getPaper(paper.id)!!.questions
        assertEquals(listOf(QuestionType.SUBJECTIVE, QuestionType.MATCH), questions.map { it.type })
        assertEquals(100, ResponseSpec.fromJson(questions[0].responseJson)!!.minChars)
        assertEquals(2, ResponseSpec.fromJson(questions[1].responseJson)!!.expectedCount)

        val badSheets = JSONArray().put(JSONObject().apply {
            put("name", "申论新卷")
            put("profile", "SHENLUN")
            put("questions", JSONArray().apply {
                put(JSONObject().put("type", "subjective").put("stem", "合法").put("answer", "参考").put("score", 10))
                put(JSONObject().apply {
                    put("type", "fill")
                    put("stem", "坏数值")
                    put("answer", "1")
                    put("score", 2)
                    put("responseSpec", JSONObject().put("version", 1).put("kind", "number").put("toleranceAbs", -2))
                })
            })
        })
        val error = assertThrows(IllegalArgumentException::class.java) {
            store.publish("申论组", true, badSheets)
        }
        assertTrue(error.message!!.contains("第 2 题"))
        assertTrue(error.message!!.contains("toleranceAbs"))

        val unchanged = db.getPaper(paper.id)!!
        assertEquals("概括做法", unchanged.questions[0].stem)
        assertEquals("配对", unchanged.questions[1].stem)
        assertEquals(2, unchanged.questions.size)
        assertEquals(PaperProfile.SHENLUN, unchanged.profile)
        assertEquals(100, ResponseSpec.fromJson(unchanged.questions[0].responseJson)!!.minChars)
    }
}
