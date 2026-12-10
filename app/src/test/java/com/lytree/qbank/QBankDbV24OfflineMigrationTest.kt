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

/** TR-4.1：v23 → v24 只增列/建表，记录、草稿、收藏与复习数据不丢；重复迁移不失败。 */
@RunWith(RobolectricTestRunner::class)
class QBankDbV24OfflineMigrationTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-v24-${System.nanoTime()}")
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
    fun v23_to_v24_adds_offline_columns_and_keeps_learning_data() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "v24.db"), null).use { db ->
            createLegacySchema(db)
            helper.onUpgrade(db, 23, 24)
            helper.onUpgrade(db, 23, 24)

            val paperColumns = columns(db, "papers")
            assertTrue(
                paperColumns.containsAll(
                    setOf(
                        "rev", "updated_at", "content_hash", "downloaded_at", "download_state",
                        "download_size_bytes", "download_error", "manifest_json", "remote_content_rev",
                        "remote_rev", "remote_updated_at", "remote_content_hash",
                    )
                )
            )
            assertTrue(columns(db, "paper_sets").contains("updated_at"))
            assertTrue(hasTable(db, "download_tasks"))
            assertTrue(hasTable(db, "offline_resources"))

            assertEquals("1", single(db, "SELECT COUNT(*) FROM records"))
            assertEquals("1", single(db, "SELECT COUNT(*) FROM favorites"))
            assertEquals("1", single(db, "SELECT COUNT(*) FROM exam_progress"))
            assertEquals("旧题仍在", "1", single(db, "SELECT COUNT(*) FROM questions WHERE id = 10"))
            // 旧全量导入的卷已有正文：升级后标记为本地可用，而不是「未下载」。
            assertEquals("local", single(db, "SELECT download_state FROM papers WHERE id = 1"))
            assertEquals("0", single(db, "SELECT downloaded_at FROM papers WHERE id = 1"))
        }
    }

    private fun createLegacySchema(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE paper_sets(id INTEGER PRIMARY KEY, title TEXT, source TEXT, created_at INTEGER)")
        db.execSQL("CREATE TABLE papers(id INTEGER PRIMARY KEY, name TEXT, set_id INTEGER, created_at INTEGER)")
        db.execSQL("CREATE TABLE paper_questions(paper_id INTEGER, question_id INTEGER, position INTEGER)")
        db.execSQL("CREATE TABLE questions(id INTEGER PRIMARY KEY, type TEXT, stem TEXT, answer TEXT)")
        db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, paper_id INTEGER, status TEXT)")
        db.execSQL("CREATE TABLE favorites(question_id INTEGER PRIMARY KEY)")
        db.execSQL("CREATE TABLE exam_progress(paper_id INTEGER PRIMARY KEY, answers TEXT)")

        db.execSQL("INSERT INTO paper_sets(id, title) VALUES(1, '旧组')")
        db.execSQL("INSERT INTO papers(id, name, set_id) VALUES(1, '旧卷', 1)")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(10, 'single', '题干', 'A')")
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(1, 10, 0)")
        db.execSQL("INSERT INTO records(id, paper_id, status) VALUES(100, 1, 'done')")
        db.execSQL("INSERT INTO favorites(question_id) VALUES(10)")
        db.execSQL("INSERT INTO exam_progress(paper_id, answers) VALUES(1, '{\"10\":\"A\"}')")
    }

    private fun columns(db: SQLiteDatabase, table: String): Set<String> =
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val out = HashSet<String>()
            val name = c.getColumnIndexOrThrow("name")
            while (c.moveToNext()) out.add(c.getString(name))
            out
        }

    private fun hasTable(db: SQLiteDatabase, table: String): Boolean =
        db.rawQuery(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
            arrayOf(table),
        ).use { if (it.moveToFirst()) it.getInt(0) > 0 else false }

    private fun single(db: SQLiteDatabase, sql: String): String =
        db.rawQuery(sql, null).use { c ->
            assertTrue(sql, c.moveToFirst())
            c.getString(0) ?: ""
        }
}
