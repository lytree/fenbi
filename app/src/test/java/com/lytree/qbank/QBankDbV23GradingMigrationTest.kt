package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

@RunWith(RobolectricTestRunner::class)
class QBankDbV23GradingMigrationTest {
    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-v23-${System.nanoTime()}")
    private val helper = QBankDb(context)

    @Before
    fun setUp() {
        dir.mkdirs()
    }

    @After
    fun tearDown() {
        helper.close()
        dir.deleteRecursively()
    }

    @Test
    fun v22_to_v23_adds_grading_columns_without_changing_scores_and_is_idempotent() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "v23.db"), null).use { db ->
            db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, score REAL, status TEXT)")
            db.execSQL(
                "CREATE TABLE record_answers(record_id INTEGER, question_id INTEGER, user_answer TEXT, " +
                    "earned REAL, correct INTEGER, answer_rev INTEGER, position INTEGER)",
            )
            db.execSQL("INSERT INTO records(id, score, status) VALUES(1, 7.5, 'done')")
            db.execSQL(
                "INSERT INTO record_answers(record_id, question_id, user_answer, earned, correct, answer_rev, position) " +
                    "VALUES(1, 10, 'B', 7.5, 1, 3, 4)",
            )
            helper.onUpgrade(db, 22, 23)
            helper.onUpgrade(db, 22, 23)

            assertTrue(
                columns(db, "record_answers").containsAll(
                    setOf(
                        "partial", "pending", "pending_review", "grading_version", "grading_source",
                        "graded_at", "comment", "answer_rev", "server_rev", "position",
                    )
                )
            )
            assertTrue(columns(db, "records").containsAll(setOf("grading_version", "grading_source", "graded_at", "server_rev")))
            assertEquals("7.5", single(db, "SELECT score FROM records WHERE id = 1"))
            assertEquals("B", single(db, "SELECT user_answer FROM record_answers WHERE record_id = 1"))
            assertEquals("3", single(db, "SELECT answer_rev FROM record_answers WHERE record_id = 1"))
            assertEquals("4", single(db, "SELECT position FROM record_answers WHERE record_id = 1"))
            assertEquals("0", single(db, "SELECT pending FROM record_answers WHERE record_id = 1"))
            assertEquals("", single(db, "SELECT comment FROM record_answers WHERE record_id = 1"))
        }
    }

    private fun columns(db: SQLiteDatabase, table: String): Set<String> =
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val out = HashSet<String>()
            val name = c.getColumnIndexOrThrow("name")
            while (c.moveToNext()) out.add(c.getString(name))
            out
        }

    private fun single(db: SQLiteDatabase, sql: String): String =
        db.rawQuery(sql, null).use { c ->
            assertTrue(sql, c.moveToFirst())
            c.getString(0) ?: ""
        }
}
