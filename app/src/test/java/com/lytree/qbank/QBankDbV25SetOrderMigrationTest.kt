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

/**
 * v24 → v25：只给 `paper_sets` 补一列 `sort_order`（组的次序跟服务端一致）。
 *
 * 纯增列，默认 0：没联网的老库升上来仍然是「按导入时间倒序」，条数 / 归档位 / 卷一条不少；
 * 迁移可以重复跑（升级中断后再来一次不炸）。
 */
@RunWith(RobolectricTestRunner::class)
class QBankDbV25SetOrderMigrationTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-v25-${System.nanoTime()}")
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
    fun v24_to_v25_adds_sort_order_and_keeps_sets_and_papers() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "v25.db"), null).use { db ->
            createLegacySchema(db)
            helper.onUpgrade(db, 24, 25)
            // 升级中途断电、下次启动重跑同一段：只补列，不能失败也不能改数据
            helper.onUpgrade(db, 24, 25)

            assertTrue(columns(db, "paper_sets").contains("sort_order"))
            assertEquals("2", single(db, "SELECT COUNT(*) FROM paper_sets"))
            assertEquals("旧组甲", single(db, "SELECT title FROM paper_sets WHERE id = 1"))
            assertEquals("老组没排过序，默认 0", "0", single(db, "SELECT sort_order FROM paper_sets WHERE id = 1"))
            assertEquals("归档位不能丢", "1", single(db, "SELECT archived FROM paper_sets WHERE id = 2"))
            assertEquals("卷还在", "旧卷", single(db, "SELECT name FROM papers WHERE id = 10"))
            assertEquals("题目还在", "1", single(db, "SELECT COUNT(*) FROM questions WHERE id = 20"))
        }
    }

    @Test
    fun fresh_install_creates_sort_order_column() {
        // 新建库走 onCreate：这条路径不会执行 onUpgrade，列必须由建表/建列函数自己带上
        SQLiteDatabase.openOrCreateDatabase(File(dir, "fresh.db"), null).use { db ->
            helper.onCreate(db)
            assertTrue(columns(db, "paper_sets").contains("sort_order"))
            db.execSQL("INSERT INTO paper_sets(title, created_at) VALUES('新组', 1)")
            assertEquals("新库没排过序，默认 0", "0", single(db, "SELECT sort_order FROM paper_sets WHERE title = '新组'"))
        }
    }

    private fun createLegacySchema(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE paper_sets(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                source TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                gid TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0
            )""".trimIndent()
        )
        db.execSQL("CREATE TABLE papers(id INTEGER PRIMARY KEY, name TEXT, set_id INTEGER DEFAULT 0)")
        db.execSQL("CREATE TABLE paper_questions(paper_id INTEGER, question_id INTEGER, position INTEGER)")
        db.execSQL("CREATE TABLE questions(id INTEGER PRIMARY KEY, type TEXT, stem TEXT, answer TEXT)")

        db.execSQL("INSERT INTO paper_sets(id, title, created_at, archived, gid, updated_at) VALUES(1, '旧组甲', 100, 0, 'set-a', 500)")
        db.execSQL("INSERT INTO paper_sets(id, title, created_at, archived, gid, updated_at) VALUES(2, '旧组乙', 200, 1, 'set-b', 600)")
        db.execSQL("INSERT INTO papers(id, name, set_id) VALUES(10, '旧卷', 1)")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(20, 'single', '题干', 'A')")
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(10, 20, 0)")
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
