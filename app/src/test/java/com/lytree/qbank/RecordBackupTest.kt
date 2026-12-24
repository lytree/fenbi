package com.lytree.qbank

import com.lytree.qbank.data.backup.RecordBackup
import com.lytree.qbank.data.db.QBankDb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import org.json.JSONObject

@RunWith(RobolectricTestRunner::class)
class RecordBackupTest {
    @Test
    fun legacyAndroidTablesCanBeRestoredAndExportedAsPortableRecords() {
        val context = RuntimeEnvironment.getApplication()
        QBankDb(context).use { helper ->
            val sql = helper.writableDatabase
            val old = File(context.cacheDir, "legacy-android.json")
            val safety = File(context.cacheDir, "safety-android.json")
            RecordBackup.write(helper, safety, true)
            old.writeText("""{"schemaVersion":1,"source":"android","dbVersion":${sql.version - 1},
                "records":[{"id":9,"gid":"old-r","score":3.5}],
                "record_answers":[{"record_id":9,"question_id":66,"user_answer":"C"}],
                "session_items":[],"session_questions":[],"draft_answers":[],
                "record_question_times":[],"record_inks":[]}""")
            RecordBackup.restore(helper, old, 1, safety)
            assertEquals(9L, helper.recordIdOfGid("old-r"))
            val portable = File(context.cacheDir, "portable.json")
            RecordBackup.write(helper, portable)
            val row = JSONObject(portable.readText()).getJSONArray("records").getJSONObject(0)
            assertEquals("C", row.getJSONArray("answers").getJSONObject(0).getString("userAnswer"))
            RecordBackup.write(helper, portable, true)
            RecordBackup.restore(helper, safety, 0, portable)
            assertEquals(0, helper.countRecords())
        }
    }

    @Test
    fun restoreRollsBackIncompleteRowsAndCanUndo() {
        val context = RuntimeEnvironment.getApplication()
        val old = File(context.cacheDir, "old.json")
        val safety = File(context.cacheDir, "safety.json")
        val undo = File(context.cacheDir, "undo.json")
        QBankDb(context).use { helper ->
            val sql = helper.writableDatabase
            sql.execSQL("INSERT INTO records(id, gid, score) VALUES (1, 'r1', 1.5)")
            sql.execSQL("INSERT INTO record_answers(record_id, question_id, user_answer) VALUES (1, 2, 'A')")
            fun answer() = sql.rawQuery("SELECT user_answer FROM record_answers", null).use {
                check(it.moveToFirst())
                it.getString(0)
            }
            RecordBackup.write(helper, old)
            sql.execSQL("UPDATE record_answers SET user_answer = 'B'")
            RecordBackup.write(helper, safety, true)
            assertTrue(runCatching { RecordBackup.restore(helper, old, 2, safety) }.isFailure)
            assertEquals("B", answer())
            RecordBackup.restore(helper, old, 1, safety)
            assertEquals("A", answer())
            assertTrue(helper.recordIdOfGid("r1") != null)
            RecordBackup.write(helper, undo, true)
            RecordBackup.restore(helper, safety, 1, undo)
            assertEquals("B", answer())
            for (version in 1..2) {
                val web = File(context.cacheDir, "web.json")
                web.writeText("""{"schemaVersion":$version,"source":"web","records":[{
                    "gid":"web-r","score":2.5,"markedJson":{"gids":["web-q"]},
                    "answers":[{"questionGid":"web-q","type":"single","stem":"历史题面",
                    "options":[{"key":"A","text":"甲"},"B. 乙"],"answer":"A","userAnswer":"A",
                    "answerStateJson":{"text":"A","blanks":[],"order":[],"pairs":{}},
                    "earned":2.5,"full":3,"correct":true}],
                    "times":[{"questionGid":"web-q","seconds":15}],
                    "inks":[{"kind":"question","questionGid":"web-q","strokes":"abc"}]}]}""")
                RecordBackup.write(helper, safety, true)
                RecordBackup.restore(helper, web, 1, safety)
                val rid = checkNotNull(helper.recordIdOfGid("web-r"))
                val result = checkNotNull(helper.getRecord(rid)).results.single()
                assertEquals("历史题面", result.question.stem)
                assertEquals("甲", result.question.options.first().text)
                assertEquals("乙", result.question.options.last().text)
                assertEquals("A", result.userAnswer)
                assertEquals("A", result.answerState?.payload)
                assertEquals(result.question.id, result.answerState?.questionId)
                assertEquals("abc", helper.getInk(rid, "question", result.question.id))
                assertEquals(15, helper.getQuestionTimes(rid)[result.question.id])
                RecordBackup.write(helper, undo)
                val root = JSONObject(undo.readText())
                assertEquals(2, root.getInt("schemaVersion"))
                val row = root.getJSONArray("records").getJSONObject(0)
                assertEquals("web-q", row.getJSONArray("markedJson").getString(0))
                assertEquals("web-q", row.getJSONArray("answers").getJSONObject(0).getString("questionGid"))
            }
        }
    }
}
