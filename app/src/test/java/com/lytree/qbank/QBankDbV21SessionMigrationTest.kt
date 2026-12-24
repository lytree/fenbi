package com.lytree.qbank

import android.database.sqlite.SQLiteConstraintException
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

/** TR-3.1 / TR-3.2：v20 → v21 的会话 id、题集快照、答案位置与幂等性。 */
@RunWith(RobolectricTestRunner::class)
class QBankDbV21SessionMigrationTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-v21-test-${System.nanoTime()}")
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
    fun v21_backfills_stable_session_ids_and_planned_items() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "v21.db"), null).use { db ->
            helper.onCreate(db)
            insertLegacyRows(db)

            helper.onUpgrade(db, 20, 21)

            assertEquals("legacy:record-gid-1", single(db, "SELECT client_session_id FROM records WHERE id = 10"))
            val localId = single(db, "SELECT client_session_id FROM records WHERE id = 11")
            assertTrue("本地旧记录必须拿到非空稳定 id：$localId", localId.startsWith("legacy:") && localId.length > 8)
            assertNotEquals(localId, single(db, "SELECT client_session_id FROM records WHERE id = 10"))

            // 有原卷的记录按卷面顺序 0 起算。
            assertEquals(
                listOf("0:21", "1:22", "2:23"),
                rows(db, "SELECT position, question_id FROM session_items WHERE record_id = 10 ORDER BY position"),
            )
            // 无原卷/已移出卷的已答题追加到末尾，且不重复。
            assertEquals(
                listOf("0:31", "1:99"),
                rows(db, "SELECT position, question_id FROM session_items WHERE record_id = 11 ORDER BY position"),
            )
            // 作答位置与题集位置一致，报告不再依赖原卷位置。
            assertEquals(
                listOf("31:0", "99:1"),
                rows(db, "SELECT question_id, position FROM record_answers WHERE record_id = 11 ORDER BY position"),
            )

            assertEquals("other", single(db, "SELECT source_kind FROM papers WHERE id = 1"))
            assertEquals("exam", single(db, "SELECT session_mode FROM records WHERE id = 10"))
            assertEquals("not_required", single(db, "SELECT grading_status FROM records WHERE id = 10"))
            assertEquals(
                "迁移不重判历史成绩",
                "7.5",
                single(db, "SELECT score FROM records WHERE id = 10"),
            )
            assertEquals(
                "旧进行中进度保留",
                "1",
                single(db, "SELECT answers FROM exam_progress WHERE paper_id = 1 AND scope = ''"),
            )
        }
    }

    @Test
    fun session_id_unique_index_ignores_unassigned_rows_and_is_idempotent() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "v21-idempotent.db"), null).use { db ->
            helper.onCreate(db)
            insertLegacyRows(db)
            helper.onUpgrade(db, 20, 21)
            val firstItems = rows(db, "SELECT position, question_id FROM session_items ORDER BY record_id, position")
            val firstId = single(db, "SELECT client_session_id FROM records WHERE id = 11")

            // 再次进入升级（恢复中断/备份恢复后的幂等补表）不得改动既有快照或重发新 id。
            helper.onUpgrade(db, 20, 21)
            assertEquals(firstItems, rows(db, "SELECT position, question_id FROM session_items ORDER BY record_id, position"))
            assertEquals(firstId, single(db, "SELECT client_session_id FROM records WHERE id = 11"))

            // 已分配会话 id 必须全局唯一。
            assertThrows(SQLiteConstraintException::class.java) {
                db.execSQL(
                    "UPDATE records SET client_session_id = 'legacy:record-gid-1' WHERE id = 11",
                )
            }
            // 空串表示尚未分配，不参与唯一约束，旧写入路径不会被卡住。
            db.execSQL("INSERT INTO records(id, paper_id) VALUES(12, 0)")
            db.execSQL("INSERT INTO records(id, paper_id) VALUES(13, 0)")
            assertEquals("", single(db, "SELECT client_session_id FROM records WHERE id = 13"))
        }
    }

    private fun insertLegacyRows(db: SQLiteDatabase) {
        db.execSQL("INSERT INTO papers(id, name) VALUES(1, '旧卷')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(21, 'single', '题21', 'A')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(22, 'single', '题22', 'B')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(23, 'single', '题23', 'C')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer) VALUES(99, 'single', '卷外题', 'D')")
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(1, 21, 0)")
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(1, 22, 1)")
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(1, 23, 2)")
        db.execSQL(
            "INSERT INTO records(id, paper_id, gid, status, started_at, score) VALUES(10, 1, 'record-gid-1', 'done', 1000, 7.5)",
        )
        db.execSQL("INSERT INTO records(id, paper_id, gid, status, started_at) VALUES(11, 0, '', 'ongoing', 2000)")
        db.execSQL("INSERT INTO record_answers(record_id, question_id, user_answer) VALUES(10, 21, 'A')")
        db.execSQL("INSERT INTO record_answers(record_id, question_id, user_answer) VALUES(11, 31, 'A')")
        db.execSQL("INSERT INTO record_answers(record_id, question_id, user_answer) VALUES(11, 99, 'D')")
        db.execSQL("INSERT INTO exam_progress(paper_id, scope, answers) VALUES(1, '', '1')")
    }

    private fun single(db: SQLiteDatabase, sql: String): String =
        db.rawQuery(sql, null).use { c ->
            assertTrue("query returned no row: $sql", c.moveToFirst())
            c.getString(0) ?: ""
        }

    private fun rows(db: SQLiteDatabase, sql: String): List<String> =
        db.rawQuery(sql, null).use { c ->
            buildList {
                while (c.moveToNext()) add("${c.getString(0)}:${c.getString(1)}")
            }
        }
}
