package com.lytree.qbank

import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteConstraintException
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.GradingMode
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * 库版本迁移：v12 只改了未交卷进度串的编码，表结构没动。
 *
 * 这里直接拿一份「表已经建好、版本停在 v11」的库跑真实的 [QBankDb.onUpgrade]，
 * 钉住 11 → 12 是**空迁移**：不建表、不删表、原有作答与设置都不动。
 */
@RunWith(AndroidJUnit4::class)
class MigrationVersionTest {

    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val file = File(ctx.cacheDir, "migration-11-12.db")
    private val v17File = File(ctx.cacheDir, "migration-16-17.db")
    private val isolatedDir = File(ctx.cacheDir, "task1-db-${System.nanoTime()}")

    @Before
    fun setUp() {
        file.delete()
        v17File.delete()
        isolatedDir.deleteRecursively()
    }

    @After
    fun tearDown() {
        file.delete()
        v17File.delete()
        isolatedDir.deleteRecursively()
    }

    @Test
    fun upgrade_11_to_17_keeps_legacy_progress() {
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            db.execSQL(
                "CREATE TABLE exam_progress(paper_id INTEGER PRIMARY KEY, answers TEXT, " +
                    "marked TEXT, elapsed_sec INTEGER, updated_at INTEGER)"
            )
            db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, paper_id INTEGER)")
            db.execSQL("CREATE TABLE record_answers(record_id INTEGER, question_id INTEGER, user_answer TEXT, earned REAL, correct INTEGER)")
            db.execSQL("CREATE TABLE papers(id INTEGER PRIMARY KEY, name TEXT)")
            db.execSQL("CREATE TABLE questions(id INTEGER PRIMARY KEY, type TEXT, stem TEXT, answer TEXT)")
            db.execSQL("CREATE TABLE paper_sets(id INTEGER PRIMARY KEY)")
            db.execSQL(
                "INSERT INTO exam_progress(paper_id, answers, marked, elapsed_sec, updated_at) " +
                    "VALUES (1, '1,甲;乙;2,B,C', '1', 60, 0)"
            )
            db.execSQL("INSERT INTO records(id, paper_id) VALUES (9, 1)")
            db.execSQL("PRAGMA user_version = 11")

            QBankDb.get(ctx).onUpgrade(db, 11, 17)
            db.rawQuery(
                "SELECT answers, marked, elapsed_sec FROM exam_progress WHERE paper_id = 1",
                null
            ).use { c ->
                assertTrue("原有进度行不能丢", c.moveToFirst())
                assertEquals("旧格式进度串原样保留，由读取侧兼容", "1,甲;乙;2,B,C", c.getString(0))
                assertEquals("1", c.getString(1))
                assertEquals(60, c.getInt(2))
            }
            db.rawQuery("SELECT COUNT(*) FROM records", null).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("记录表不能被清空", 1, c.getInt(0))
            }
        }
    }

    @Test
    fun upgrade_26_keeps_local_and_server_archives_separate() {
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            db.execSQL("CREATE TABLE paper_sets(id INTEGER PRIMARY KEY, archived INTEGER)")
            db.execSQL("CREATE TABLE change_log(local_id INTEGER, entity TEXT, op TEXT)")
            db.execSQL("INSERT INTO paper_sets VALUES (1, 1), (2, 1), (3, 0)")
            db.execSQL("INSERT INTO change_log VALUES (1, 'set', 'upsert')")
            QBankDb.get(ctx).onUpgrade(db, 26, 27)
            db.rawQuery("SELECT archived, local_archived FROM paper_sets ORDER BY id", null).use { c ->
                val flags = mutableListOf<Pair<Int, Int>>()
                while (c.moveToNext()) flags.add(c.getInt(0) to c.getInt(1))
                assertEquals(listOf(0 to 1, 1 to 0, 0 to 0), flags)
            }
        }
    }

    @Test
    fun db_version_is_34() {
        assertEquals("v34 authenticated downloaded question and frozen session evidence", 34, QBankDb.DB_VERSION)
    }

    @Test
    fun upgrade_33_to_34_adds_evidence_without_rewriting_old_answers() {
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, paper_id INTEGER)")
            db.execSQL("CREATE TABLE record_answers(record_id INTEGER, question_id INTEGER, user_answer TEXT, earned REAL)")
            db.execSQL("INSERT INTO records VALUES(9, 1)")
            db.execSQL("INSERT INTO record_answers VALUES(9, 23, '旧答案原文', 7.5)")
            db.execSQL("PRAGMA user_version = 33")
            val before = tableNames(db).toSet()
            val helper = QBankDb.get(ctx)
            repeat(2) { helper.onUpgrade(db, 33, 34) }
            assertEquals(before + setOf("private_question_download_evidence", "private_session_question_evidence"), tableNames(db).toSet())
            for (table in listOf("private_question_download_evidence", "private_session_question_evidence")) {
                for (column in listOf("center", "account", "source_rev", "snapshot", "local_hash"))
                    assertTrue("缺少权威证据列 $table.$column", hasColumn(db, table, column))
                db.rawQuery("SELECT COUNT(*) FROM $table", null).use { c ->
                    assertTrue(c.moveToFirst())
                    assertEquals("不能为旧记录凭空生成权威证据", 0, c.getInt(0))
                }
            }
            for (column in listOf("record_id", "record_gid", "position", "canonical"))
                assertTrue(hasColumn(db, "private_session_question_evidence", column))
            db.rawQuery("SELECT id, paper_id FROM records", null).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals(9, c.getInt(0))
                assertEquals(1, c.getInt(1))
                assertTrue(!c.moveToNext())
            }
            db.rawQuery("SELECT record_id, question_id, user_answer, earned FROM record_answers", null).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals(9, c.getInt(0))
                assertEquals(23, c.getInt(1))
                assertEquals("旧答案原文", c.getString(2))
                assertEquals(7.5, c.getDouble(3), 0.0)
                assertTrue(!c.moveToNext())
            }
        }
    }

    @Test
    fun upgrade_30_to_33_keeps_confirmed_history_and_fixed_outbox() {
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            db.execSQL("CREATE TABLE study_sessions(owner TEXT NOT NULL,gid TEXT NOT NULL,payload TEXT NOT NULL,rev INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL,PRIMARY KEY(owner,gid))")
            db.execSQL("CREATE TABLE study_outbox(owner TEXT NOT NULL,gid TEXT NOT NULL,payload TEXT NOT NULL,base_rev INTEGER NOT NULL,batch_id TEXT NOT NULL DEFAULT '',state TEXT NOT NULL DEFAULT 'pending',error_code TEXT NOT NULL DEFAULT '',PRIMARY KEY(owner,gid))")
            db.execSQL("CREATE TABLE study_cursors(owner TEXT PRIMARY KEY,cursor INTEGER NOT NULL)")
            val payload = """{"schemaVersion":1,"items":[]}"""
            db.execSQL("INSERT INTO study_sessions VALUES('qa','old-confirmed',?,7,123,0,'confirmed')", arrayOf(payload))
            db.execSQL("INSERT INTO study_outbox VALUES('qa','pending',?,2,'fixed-key','pending','')", arrayOf(payload))
            db.execSQL("INSERT INTO study_cursors VALUES('qa',42)")
            db.version = 30
            QBankDb.get(ctx).onUpgrade(db, 30, QBankDb.DB_VERSION)
            db.rawQuery("SELECT payload,rev,state FROM study_sessions WHERE owner='qa' AND gid='old-confirmed'", null).use { c ->
                assertTrue(c.moveToFirst()); assertEquals(payload,c.getString(0)); assertEquals(7,c.getInt(1)); assertEquals("confirmed",c.getString(2))
            }
            db.rawQuery("SELECT payload,base_rev,batch_id,state FROM study_outbox WHERE owner='qa' AND gid='pending'", null).use { c ->
                assertTrue(c.moveToFirst()); assertEquals(payload,c.getString(0)); assertEquals(2,c.getInt(1)); assertEquals("fixed-key",c.getString(2)); assertEquals("pending",c.getString(3))
            }
            db.rawQuery("SELECT cursor FROM study_cursors WHERE owner='qa'", null).use { c -> assertTrue(c.moveToFirst()); assertEquals(42L,c.getLong(0)) }
            listOf("study_legacy_imports", "pace_drafts", "pace_entities", "pace_cursors", "contrast_sessions", "contrast_outbox", "contrast_cursors", "contrast_conflicts").forEach { table ->
                db.rawQuery("SELECT name FROM sqlite_master WHERE type='table' AND name=?", arrayOf(table)).use { c -> assertTrue("missing additive table: $table",c.moveToFirst()) }
            }
        }
    }

    @Test
    fun upgrade_17_to_18_adds_rubric_scores_without_touching_answers() {
        SQLiteDatabase.openOrCreateDatabase(v17File, null).use { db ->
            createMinimalV16(db)
            QBankDb.get(ctx).onUpgrade(db, 16, 17)
            val before = db.rawQuery("SELECT user_answer, earned FROM record_answers WHERE question_id = 23", null).use {
                assertTrue(it.moveToFirst()); it.getString(0) to it.getDouble(1)
            }
            QBankDb.get(ctx).onUpgrade(db, 17, 18)
            assertTrue(hasColumn(db, "record_answers", "rubric_scores_json"))
            val after = db.rawQuery("SELECT user_answer, earned, rubric_scores_json FROM record_answers WHERE question_id = 23", null).use {
                assertTrue(it.moveToFirst())
                Triple(it.getString(0), it.getDouble(1), it.getString(2))
            }
            assertEquals(before.first, after.first)
            assertEquals(before.second, after.second, 0.0001)
            assertNull(after.third)
        }
    }

    @Test
    fun upgrade_16_to_17_preserves_answers_and_adds_lesson_schema() {
        SQLiteDatabase.openOrCreateDatabase(v17File, null).use { db ->
            createMinimalV16(db)
            db.execSQL("PRAGMA user_version = 16")

            QBankDb.get(ctx).onUpgrade(db, 16, 17)

            db.rawQuery(
                """SELECT p.profile, p.config_json, q.response_json, q.grading_json,
                          a.user_answer, a.earned, a.correct, a.review_status, a.self_earned
                   FROM papers p
                   JOIN paper_questions pq ON pq.paper_id = p.id
                   JOIN questions q ON q.id = pq.question_id
                   JOIN record_answers a ON a.question_id = q.id
                   WHERE p.id = 1""",
                null
            ).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("GENERAL", c.getString(0))
                assertEquals("{}", c.getString(1))
                assertNull(c.getString(2))
                assertNull(c.getString(3))
                assertEquals("旧答案原文", c.getString(4))
                assertEquals(7.5, c.getDouble(5), 0.0001)
                assertEquals(1, c.getInt(6))
                assertNull("旧记录不能被改成待评分", c.getString(7))
                assertNull("NULL 表示未经人工确认，不是 0 分", c.getString(8))
            }

            val tables = tableNames(db).toSet()
            assertTrue(tables.containsAll(setOf("lesson_scripts", "lesson_states", "lesson_inks")))
            assertTrue(hasColumn(db, "record_answers", "answer_json"))
            assertTrue(hasColumn(db, "record_answers", "ai_suggestion_json"))

            insertLessonState(db, "record:9", 23, "step-answer")
            insertLessonState(db, "standalone:23", 23, "step-stem")
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonState(db, "0", 23, "bad")
            }
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonState(db, "record:", 23, "bad")
            }
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonState(db, "record:9;DROP TABLE lesson_states", 23, "bad")
            }
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonState(db, "record:09", 23, "bad")
            }
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonState(db, "standalone:99", 23, "bad")
            }

            val stateCount = db.rawQuery(
                "SELECT COUNT(*) FROM lesson_states WHERE question_id = 23", null
            ).use { c -> c.moveToFirst(); c.getInt(0) }
            assertEquals(2, stateCount)
        }
    }

    @Test
    fun fresh_database_has_v18_columns_and_same_lesson_constraints() {
        SQLiteDatabase.openOrCreateDatabase(v17File, null).use { db ->
            QBankDb.get(ctx).onCreate(db)
            assertTrue(hasColumn(db, "papers", "profile"))
            assertTrue(hasColumn(db, "questions", "response_json"))
            assertTrue(hasColumn(db, "record_answers", "self_earned"))
            assertTrue(hasColumn(db, "record_answers", "rubric_scores_json"))
            insertLessonInk(db, "record:9", 23, "step-2", "stem")
            assertThrows(SQLiteConstraintException::class.java) {
                insertLessonInk(db, "record:9", 23, "step-2", "unknown")
            }
        }
    }

    @Test
    fun paper_profile_and_question_specs_round_trip_without_touching_subject() {
        isolatedDir.mkdirs()
        val isolatedContext = object : ContextWrapper(ctx) {
            override fun getDatabasePath(name: String): File = File(isolatedDir, name)
            override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?): SQLiteDatabase =
                SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
        }
        val db = QBankDb(isolatedContext)
        try {
            val response = ResponseSpec(
                kind = "text",
                minChars = 100,
                maxChars = 500,
                recommendedChars = 400
            )
            val grading = GradingSpec(mode = GradingMode.MANUAL)
            val imported = db.importPaper(
                "申论小问", "Task 1", 30,
                listOf(
                    Question(
                        type = QuestionType.SUBJECTIVE,
                        stem = "第一问",
                        answer = "评分要点",
                        subject = "资料分析",
                        score = 20.0,
                        responseJson = response.toJson().toString(),
                        gradingJson = grading.let {
                            org.json.JSONObject().put("version", 1).put("mode", it.mode.code).toString()
                        }
                    )
                )
            )
            assertEquals(1, imported.questionCount)
            assertEquals(1, db.updatePaperProfile(imported.paperId, PaperProfile.SHENLUN, """{"charCount":"including_punctuation"}"""))

            val paper = db.getPaper(imported.paperId)!!
            assertEquals(PaperProfile.SHENLUN, paper.profile)
            assertEquals("including_punctuation", org.json.JSONObject(paper.configJson).getString("charCount"))
            assertEquals(1, paper.questions.size)
            val question = paper.questions.single()
            assertEquals("资料分析", question.subject)
            assertEquals("text", ResponseSpec.fromJson(question.responseJson)?.kind)
            assertEquals(500, ResponseSpec.fromJson(question.responseJson)?.maxChars)
            assertEquals(GradingMode.MANUAL, GradingSpec.fromJson(question.gradingJson)?.mode)
        } finally {
            db.close()
        }
    }

    private fun createMinimalV16(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE papers(
                id INTEGER PRIMARY KEY, name TEXT, description TEXT, created_at INTEGER,
                duration_min INTEGER, mode TEXT, set_id INTEGER DEFAULT 0,
                disabled INTEGER NOT NULL DEFAULT 0
            )"""
        )
        db.execSQL(
            """CREATE TABLE questions(
                id INTEGER PRIMARY KEY, type TEXT, stem TEXT, material TEXT, options TEXT,
                answer TEXT, analysis TEXT, knowledge TEXT, difficulty INTEGER, region TEXT,
                subject TEXT, source TEXT, year TEXT, score REAL, keywords TEXT,
                option_layout TEXT DEFAULT '', disabled INTEGER NOT NULL DEFAULT 0
            )"""
        )
        db.execSQL("CREATE TABLE paper_questions(paper_id INTEGER, question_id INTEGER, position INTEGER)")
        db.execSQL("CREATE TABLE paper_sets(id INTEGER PRIMARY KEY)")
        db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, paper_id INTEGER)")
        db.execSQL(
            """CREATE TABLE record_answers(
                record_id INTEGER, question_id INTEGER, user_answer TEXT,
                earned REAL, correct INTEGER, PRIMARY KEY(record_id, question_id)
            )"""
        )
        db.execSQL("INSERT INTO papers(id, name) VALUES(1, '旧卷')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer, subject) VALUES(23, 'subjective', '题干', '参考答案', '资料分析')")
        db.execSQL("INSERT INTO paper_questions VALUES(1, 23, 0)")
        db.execSQL("INSERT INTO record_answers VALUES(9, 23, '旧答案原文', 7.5, 1)")
    }

    private fun insertLessonState(db: SQLiteDatabase, session: String, questionId: Long, stepId: String) {
        db.insertOrThrow("lesson_states", null, ContentValues().apply {
            put("session_key", session)
            put("question_id", questionId)
            put("current_step_id", stepId)
        })
    }

    private fun insertLessonInk(db: SQLiteDatabase, session: String, questionId: Long, stepId: String, anchor: String) {
        db.insertOrThrow("lesson_inks", null, ContentValues().apply {
            put("session_key", session)
            put("question_id", questionId)
            put("step_id", stepId)
            put("anchor_type", anchor)
        })
    }

    private fun hasColumn(db: SQLiteDatabase, table: String, column: String): Boolean =
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val nameIndex = c.getColumnIndexOrThrow("name")
            while (c.moveToNext()) if (c.getString(nameIndex) == column) return@use true
            false
        }

    private fun tableNames(db: SQLiteDatabase): List<String> {
        val names = ArrayList<String>()
        db.rawQuery("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", null)
            .use { c -> while (c.moveToNext()) names.add(c.getString(0)) }
        return names
    }
}
