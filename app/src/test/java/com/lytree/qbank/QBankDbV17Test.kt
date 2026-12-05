package com.lytree.qbank

import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteConstraintException
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.GradingMode
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.ReviewStatus
import org.json.JSONObject
import org.junit.After
import org.junit.Before
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

@RunWith(RobolectricTestRunner::class)
class QBankDbV17Test {

    private val context: Context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-v17-test-${System.nanoTime()}")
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
    fun upgrade_16_to_18_preserves_all_old_rows_and_matches_fresh_schema() {
        dir.mkdirs()
        val upgradedFile = File(dir, "upgraded.db")
        val freshFile = File(dir, "fresh.db")
        val oldTables: Map<String, List<String>>

        SQLiteDatabase.openOrCreateDatabase(upgradedFile, null).use { db ->
            helper.onCreate(db)
            downgradeToV16(db)
            db.execSQL("PRAGMA user_version = 16")
            insertLegacyData(db)
            oldTables = userTables(db).associateWith { tableColumns(db, it) }
            val before = oldTables.mapValues { (table, columns) -> snapshot(db, table, columns) }

            helper.onUpgrade(db, 16, 18)

            before.forEach { (table, rows) ->
                assertEquals("升级不应改变 $table 的旧列内容", rows, snapshot(db, table, oldTables.getValue(table)))
            }
            db.rawQuery(
                """SELECT p.profile, p.config_json, q.response_json, q.grading_json,
                          a.answer_json, a.review_status, a.self_earned,
                          a.ai_suggestion_json, a.ai_updated_at, a.updated_at
                   FROM papers p, questions q, record_answers a
                   WHERE p.id = 1 AND q.id = 23 AND a.record_id = 9 AND a.question_id = 23""",
                null
            ).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("GENERAL", c.getString(0))
                assertEquals("{}", c.getString(1))
                assertNull(c.getString(2))
                assertNull(c.getString(3))
                assertNull(c.getString(4))
                assertNull(c.getString(5))
                assertNull("NULL 与人工确认 0 分必须可区分", c.getString(6))
                assertNull(c.getString(7))
                assertEquals(0L, c.getLong(8))
                assertEquals(0L, c.getLong(9))
            }
            assertLessonSchema(db)

            // 模拟异常中断后的再次补列：必须幂等，且不能改动已有数据。
            helper.onUpgrade(db, 16, 18)
            before.forEach { (table, rows) ->
                assertEquals(rows, snapshot(db, table, oldTables.getValue(table)))
            }
        }

        SQLiteDatabase.openOrCreateDatabase(freshFile, null).use { fresh ->
            helper.onCreate(fresh)
            SQLiteDatabase.openOrCreateDatabase(upgradedFile, null).use { upgraded ->
                assertEquals(schemaSignature(fresh), schemaSignature(upgraded))
                assertEquals(
                    "业务索引应一致；fresh=${indexNames(fresh)} upgraded=${indexNames(upgraded)}",
                    indexNames(fresh).filterNot { it.startsWith("sqlite_") },
                    indexNames(upgraded).filterNot { it.startsWith("sqlite_") }
                )
            }
        }
    }

    @Test
    fun lesson_sessions_reject_zero_empty_foreign_and_non_numeric_ids() {
        SQLiteDatabase.openOrCreateDatabase(File(dir, "sessions.db"), null).use { db ->
            helper.onCreate(db)
            insertState(db, "record:9", 23)
            insertState(db, "standalone:23", 23)
            listOf(
                "0", "record:", "record:0", "record:09", "record:-9",
                "record:9;DROP TABLE lesson_states", "standalone:99",
                "other:9", " record:9"
            ).forEach { session ->
                assertThrows("非法 session 应被拒绝：$session", SQLiteConstraintException::class.java) {
                    insertState(db, session, 23)
                }
            }
            assertThrows(SQLiteConstraintException::class.java) {
                insertInk(db, "record:9", 23, "step", "unknown")
            }
            insertInk(db, "record:9", 23, "step", "stem")
            insertInk(db, "record:9", 23, "step", "material")
            insertInk(db, "record:9", 23, "step", "stepCard")
            assertEquals(
                3,
                db.rawQuery("SELECT COUNT(*) FROM lesson_inks", null).use { c ->
                    c.moveToFirst(); c.getInt(0)
                }
            )
        }
    }

    @Test
    fun profile_and_response_grading_specs_round_trip_without_changing_subject_or_scope() {
        dir.mkdirs()
        val isolated = object : ContextWrapper(context) {
            override fun getDatabasePath(name: String): File = File(dir, name)
            override fun openOrCreateDatabase(
                name: String,
                mode: Int,
                factory: SQLiteDatabase.CursorFactory?
            ): SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
        }
        val db = QBankDb(isolated)
        try {
            val response = ResponseSpec(
                kind = "text",
                taskKind = com.lytree.qbank.data.model.TaskKind.COUNTERMEASURE,
                minChars = 100,
                maxChars = 500,
                recommendedChars = 400
            )
            val gradingJson = JSONObject()
                .put("version", 1)
                .put("mode", GradingMode.RUBRIC.code)
                .put("keywordHintsOnly", true)
                .toString()
            val imported = db.importPaper(
                "申论卷", "v17 test", 30,
                listOf(
                    Question(
                        type = QuestionType.SUBJECTIVE,
                        stem = "请提出对策",
                        answer = "参考要点",
                        subject = "资料分析",
                        score = 20.0,
                        responseJson = response.toJson().toString(),
                        gradingJson = gradingJson
                    )
                )
            )
            assertEquals(1, db.updatePaperProfile(imported.paperId, PaperProfile.SHENLUN, """{"charCount":"excluding_punctuation"}"""))

            val paper = db.getPaper(imported.paperId)!!
            assertEquals(PaperProfile.SHENLUN, paper.profile)
            assertEquals("excluding_punctuation", JSONObject(paper.configJson).getString("charCount"))
            val question = paper.questions.single()
            assertEquals("资料分析", question.subject)
            val decodedResponse = ResponseSpec.fromJson(question.responseJson)!!
            assertEquals(100, decodedResponse.minChars)
            assertEquals(500, decodedResponse.maxChars)
            assertEquals(com.lytree.qbank.data.model.TaskKind.COUNTERMEASURE, decodedResponse.taskKind)
            val decodedGrading = GradingSpec.fromJson(question.gradingJson)!!
            assertEquals(GradingMode.RUBRIC, decodedGrading.mode)
            assertTrue(decodedGrading.keywordHintsOnly)

            val scope = com.lytree.qbank.data.model.ExamScope(anchorQuestionId = question.id)
            assertEquals("s:${question.id}", scope.key)
            assertEquals(question.id, com.lytree.qbank.data.model.ExamScope.fromKey(scope.key).anchorQuestionId)
        } finally {
            db.close()
        }
    }

    @Test
    fun discipline_template_survives_import_db_export_reimport_and_config_stays_object() {
        dir.mkdirs()
        val db = QBankDb(isolatedContext(dir))
        try {
            val bytes = com.lytree.qbank.data.importer.XlsxWriter.write(
                com.lytree.qbank.ui.disciplineTemplateQuestions(),
                PaperProfile.SHENLUN
            )
            val parsed = com.lytree.qbank.data.importer.Importer.build(
                com.lytree.qbank.data.importer.ImportFormat.XLSX, bytes,
                fileName = "学科试卷模板.xlsx"
            )
            assertEquals(parsed.issues.joinToString("\n"), 5, parsed.imported)
            val draft = parsed.papers.single()
            assertEquals(PaperProfile.SHENLUN, draft.profile)
            val imported = db.importSets(
                listOf(SetImport("学科模板", "", listOf(PaperImport(
                    "学科模板", "", 0, draft.questions,
                    profile = draft.profile, configJson = draft.configJson
                )))), replace = false
            ).single().papers.single()

            val stored = db.getPaper(imported.paperId)!!
            assertEquals(PaperProfile.SHENLUN, stored.profile)
            assertEquals(5, stored.questions.size)
            val exported = com.lytree.qbank.data.importer.XlsxWriter.write(stored.questions, stored.profile)
            val again = com.lytree.qbank.data.importer.Importer.build(
                com.lytree.qbank.data.importer.ImportFormat.XLSX, exported
            )
            assertEquals(again.issues.joinToString("\n"), 5, again.imported)
            val blanksQuestion = again.questions.first { it.type == QuestionType.FILL && it.stem.startsWith("【多空】") }
            val numberQuestion = again.questions.first { it.stem.startsWith("【数值】") }
            val essay = again.questions.first { it.stem.startsWith("【申论】") }
            assertEquals("甲||乙|乙二||丙", blanksQuestion.answer)
            assertEquals(3.0, blanksQuestion.score, 0.0001)
            assertEquals(2.0, numberQuestion.score, 0.0001)
            assertEquals(20.0, essay.score, 0.0001)
            assertEquals(4.0, again.questions.first { it.type == QuestionType.MATCH }.score, 0.0001)
            assertEquals(3.0, again.questions.first { it.type == QuestionType.ORDER }.score, 0.0001)
            val number = ResponseSpec.fromJson(numberQuestion.responseJson)
            assertEquals("m", number!!.number!!.unit)
            assertEquals(500, ResponseSpec.fromJson(essay.responseJson)!!.maxChars)
            assertEquals(2, ResponseSpec.fromJson(again.questions.first { it.type == QuestionType.MATCH }.responseJson)!!.expectedCount)
            assertEquals(3, ResponseSpec.fromJson(again.questions.first { it.type == QuestionType.ORDER }.responseJson)!!.expectedCount)

            assertEquals(1, db.updatePaperProfile(imported.paperId, PaperProfile.SHENLUN, """{"charCount":"including_punctuation"}"""))
            assertThrows(IllegalArgumentException::class.java) {
                db.updatePaperProfile(imported.paperId, PaperProfile.SHENLUN, "[]")
            }
            assertEquals(
                "including_punctuation",
                JSONObject(db.getPaper(imported.paperId)!!.configJson).getString("charCount")
            )
        } finally {
            db.close()
        }
    }

    @Test
    fun progress_survives_reopen_and_submitted_answers_keep_structural_payload() {
        dir.mkdirs()
        val context = isolatedContext(dir)
        val first = QBankDb(context)
        var reopened: QBankDb? = null
        val longText = "甲;乙\n" + "字".repeat(5000)
        try {
            val imported = first.importPaper(
                "答案恢复", "test", 60,
                listOf(
                    Question(type = QuestionType.SUBJECTIVE, stem = "长文", answer = "要点", score = 10.0),
                    Question(type = QuestionType.MATCH, stem = "配对", answer = "l1=r1", score = 5.0),
                    Question(type = QuestionType.ORDER, stem = "排序", answer = "a,b,c", score = 5.0)
                )
            )
            val paperId = imported.paperId
            val questions = first.getPaper(paperId)!!.questions
            val subjectiveId = questions.first { it.type == QuestionType.SUBJECTIVE }.id
            val matchId = questions.first { it.type == QuestionType.MATCH }.id
            val orderId = questions.first { it.type == QuestionType.ORDER }.id
            first.saveProgress(
                paperId,
                mapOf(subjectiveId to longText, matchId to "l1=r1", orderId to "b,a,c"),
                setOf(subjectiveId), 42,
                answerStates = mapOf(
                    subjectiveId to AnswerState.text(subjectiveId, longText, AnswerState.KIND_SUBJECTIVE, 100),
                    matchId to AnswerState.match(matchId, mapOf("l1" to "r1"), 100),
                    orderId to AnswerState.order(orderId, listOf("b", "a", "c"), 100)
                ),
                mergeAnswers = true
            )

            // 旧页面的整卷快照晚到时，不能覆盖同题较新的输入，也不能删掉其它题。
            first.saveProgress(
                paperId,
                mapOf(subjectiveId to "旧短文本"),
                setOf(subjectiveId), 10,
                answerStates = mapOf(
                    subjectiveId to AnswerState.text(subjectiveId, "旧短文本", AnswerState.KIND_SUBJECTIVE, 50)
                ),
                mergeAnswers = true,
                mergeMarked = false
            )
            first.close()

            reopened = QBankDb(context)
            val db = reopened!!
            val progress = db.getProgress(paperId)!!
            assertEquals(longText, progress.answerStates[subjectiveId]!!.payload)
            assertEquals(mapOf("l1" to "r1"), progress.answerStates[matchId]!!.payload)
            assertEquals(listOf("b", "a", "c"), progress.answerStates[orderId]!!.payload)
            assertEquals(setOf(subjectiveId), progress.marked)
            assertEquals(42, progress.elapsedSec)

            val recordId = db.ensureDraftRecord(paperId, "exam", 1L, "答案恢复", total = 3)
            val results = db.getPaper(paperId)!!.questions.map { question ->
                com.lytree.qbank.data.model.AnswerResult(
                    question = question,
                    userAnswer = progress.answers[question.id].orEmpty(),
                    earned = 0.0,
                    full = question.score,
                    correct = false,
                    partial = false
                )
            }
            val record = com.lytree.qbank.data.model.ExamRecord(
                paperId = paperId,
                name = "答案恢复",
                startedAt = 1L,
                submittedAt = 2L,
                durationSec = 42,
                totalCount = 3,
                answeredCount = 3,
                status = QBankDb.STATUS_DONE
            )
            db.finishSubmission(paperId, recordId, record, results, answerStates = progress.answerStates)
            val saved = db.getRecord(recordId)!!
            val byQuestion = saved.results.associateBy { it.question.id }
            assertEquals(longText, byQuestion.getValue(subjectiveId).answerState!!.payload)
            assertEquals(mapOf("l1" to "r1"), byQuestion.getValue(matchId).answerState!!.payload)
            assertEquals(listOf("b", "a", "c"), byQuestion.getValue(orderId).answerState!!.payload)
            assertNull("交卷事务应清除本范围草稿", db.getProgress(paperId))
        } finally {
            reopened?.close()
            runCatching { first.close() }
        }
    }

    @Test
    fun subjective_confirmation_validates_zero_full_rubric_and_rejudge() {
        dir.mkdirs()
        val db = QBankDb(isolatedContext(dir))
        try {
            val rubricJson = JSONObject().apply {
                put("version", 1)
                put("mode", "rubric")
                put("rubric", org.json.JSONArray().apply {
                    put(JSONObject().put("id", "content").put("text", "要点").put("maxScore", 12.0))
                    put(JSONObject().put("id", "language").put("text", "表达").put("maxScore", 8.0))
                })
            }.toString()
            val imported = db.importPaper(
                "人工评分", "test", 30,
                listOf(
                    Question(
                        type = QuestionType.SUBJECTIVE, stem = "作文", answer = "参考",
                        score = 20.0, gradingJson = rubricJson
                    )
                )
            )
            val question = db.getPaper(imported.paperId)!!.questions.single()
            val recordId = db.ensureDraftRecord(imported.paperId, "exam", 1L, "人工评分", total = 1)
            val judged = com.lytree.qbank.engine.Judge.judge(question, "我的作答")
            val record = com.lytree.qbank.data.model.ExamRecord(
                paperId = imported.paperId, name = "人工评分", startedAt = 1L,
                submittedAt = 2L, durationSec = 60, totalCount = 1, answeredCount = 1,
                status = QBankDb.STATUS_DONE
            )
            db.finishSubmission(imported.paperId, recordId, record, listOf(judged))

            val pending = db.getRecord(recordId)!!.results.single()
            assertTrue(pending.pendingReview)
            assertNull(pending.selfEarned)
            assertThrows(IllegalArgumentException::class.java) {
                db.confirmSubjectiveScore(recordId, question.id, 20.01)
            }
            assertThrows(IllegalArgumentException::class.java) {
                db.confirmSubjectiveScore(recordId, question.id, Double.NaN)
            }
            assertThrows(IllegalArgumentException::class.java) {
                db.confirmSubjectiveScore(recordId, question.id, 12.0, mapOf("content" to 12.0))
            }
            val badRubric = JSONObject(rubricJson).apply {
                getJSONArray("rubric").getJSONObject(1).put("maxScore", 7.0)
            }.toString()
            db.writableDatabase.execSQL(
                "UPDATE questions SET grading_json = ? WHERE id = ?",
                arrayOf(badRubric, question.id)
            )
            assertThrows("维度上限 12+7 不等于题目满分 20", IllegalArgumentException::class.java) {
                db.confirmSubjectiveScore(
                    recordId, question.id, null,
                    mapOf("content" to 12.0, "language" to 7.0)
                )
            }
            db.writableDatabase.execSQL(
                "UPDATE questions SET grading_json = ? WHERE id = ?",
                arrayOf(rubricJson, question.id)
            )
            val nineteen = db.confirmSubjectiveScore(
                recordId, question.id, null,
                mapOf("content" to 12.0, "language" to 7.0)
            )!!.results.single()
            assertEquals("各维度实际上限为 20，本次合计 19 是合法得分", 19.0, nineteen.selfEarned!!, 0.0001)

            val zero = db.confirmSubjectiveScore(recordId, question.id, 0.0)!!.results.single()
            assertEquals(ReviewStatus.CONFIRMED.code, zero.reviewStatus)
            assertEquals(0.0, zero.selfEarned!!, 0.0001)
            assertEquals(0.0, zero.effectiveEarned, 0.0001)

            val decimal = db.confirmSubjectiveScore(recordId, question.id, 12.5)!!
            assertEquals(12.5, decimal.score, 0.0001)
            assertEquals(12.5, decimal.results.single().selfEarned!!, 0.0001)

            val full = db.confirmSubjectiveScore(recordId, question.id, 20.0)!!
            assertEquals(20.0, full.score, 0.0001)
            assertTrue(full.results.single().correct)

            val rubric = db.confirmSubjectiveScore(
                recordId, question.id, null,
                mapOf("content" to 10.0, "language" to 8.0)
            )!!.results.single()
            assertEquals(18.0, rubric.earned, 0.0001)
            assertEquals(18.0, rubric.selfEarned!!, 0.0001)
            val savedRubric = JSONObject(rubric.rubricScoresJson!!)
            assertEquals(10.0, savedRubric.getDouble("content"), 0.0001)
            assertEquals(8.0, savedRubric.getDouble("language"), 0.0001)

            val rejudged = db.rejudgeRecord(recordId)!!.results.single()
            assertEquals("重判不能覆盖人工确认分", 18.0, rejudged.earned, 0.0001)
            assertEquals(ReviewStatus.CONFIRMED.code, rejudged.reviewStatus)

            val withdrawn = db.confirmSubjectiveScore(recordId, question.id, null)!!.results.single()
            assertTrue(withdrawn.pendingReview)
            assertNull(withdrawn.selfEarned)
            assertNull(withdrawn.rubricScoresJson)
            assertEquals(0.0, withdrawn.earned, 0.0001)
        } finally {
            db.close()
        }
    }

    private fun isolatedContext(dir: File): Context = object : ContextWrapper(context) {
        override fun getDatabasePath(name: String): File = File(dir, name)
        override fun openOrCreateDatabase(
            name: String,
            mode: Int,
            factory: SQLiteDatabase.CursorFactory?
        ): SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
    }

    private fun downgradeToV16(db: SQLiteDatabase) {
        db.execSQL("DROP TABLE lesson_inks")
        db.execSQL("DROP TABLE lesson_states")
        db.execSQL("DROP TABLE lesson_scripts")

        // Robolectric 的 legacy SQLite 不支持 DROP COLUMN；按 v16 列定义重建三张表。
        db.execSQL(
            """CREATE TABLE papers_v16(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0,
                duration_min INTEGER DEFAULT 0,
                mode TEXT DEFAULT '',
                set_id INTEGER DEFAULT 0,
                disabled INTEGER NOT NULL DEFAULT 0
            )"""
        )
        db.execSQL(
            """INSERT INTO papers_v16(id, name, description, created_at, duration_min, mode, set_id, disabled)
               SELECT id, name, description, created_at, duration_min, mode, set_id, disabled FROM papers"""
        )
        db.execSQL("DROP TABLE papers")
        db.execSQL("ALTER TABLE papers_v16 RENAME TO papers")
        db.execSQL("CREATE INDEX idx_paper_set ON papers(set_id)")

        db.execSQL(
            """CREATE TABLE questions_v16(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL,
                stem TEXT NOT NULL,
                material TEXT DEFAULT '',
                options TEXT DEFAULT '',
                answer TEXT NOT NULL,
                analysis TEXT DEFAULT '',
                knowledge TEXT DEFAULT '',
                difficulty INTEGER DEFAULT 0,
                region TEXT DEFAULT '',
                subject TEXT DEFAULT '',
                source TEXT DEFAULT '',
                year TEXT DEFAULT '',
                score REAL DEFAULT 1.0,
                keywords TEXT DEFAULT '',
                option_layout TEXT NOT NULL DEFAULT '',
                disabled INTEGER NOT NULL DEFAULT 0
            )"""
        )
        db.execSQL(
            """INSERT INTO questions_v16(
                   id, type, stem, material, options, answer, analysis, knowledge, difficulty,
                   region, subject, source, year, score, keywords, option_layout, disabled
               )
               SELECT id, type, stem, material, options, answer, analysis, knowledge, difficulty,
                   region, subject, source, year, score, keywords, option_layout, disabled
               FROM questions"""
        )
        db.execSQL("DROP TABLE questions")
        db.execSQL("ALTER TABLE questions_v16 RENAME TO questions")
        db.execSQL("CREATE INDEX idx_q_knowledge ON questions(knowledge)")
        db.execSQL("CREATE INDEX idx_q_type ON questions(type)")

        db.execSQL(
            """CREATE TABLE record_answers_v16(
                record_id INTEGER NOT NULL,
                question_id INTEGER NOT NULL,
                user_answer TEXT DEFAULT '',
                earned REAL DEFAULT 0.0,
                correct INTEGER DEFAULT 0,
                PRIMARY KEY(record_id, question_id)
            )"""
        )
        db.execSQL(
            """INSERT INTO record_answers_v16(record_id, question_id, user_answer, earned, correct)
               SELECT record_id, question_id, user_answer, earned, correct FROM record_answers"""
        )
        db.execSQL("DROP TABLE record_answers")
        db.execSQL("ALTER TABLE record_answers_v16 RENAME TO record_answers")
    }

    private fun insertLegacyData(db: SQLiteDatabase) {
        db.execSQL("INSERT INTO papers(id, name, description) VALUES(1, '旧卷', '旧描述')")
        db.execSQL(
            """INSERT INTO questions(id, type, stem, material, options, answer, analysis, subject, score)
               VALUES(23, 'subjective', '旧题干', '旧材料', '', '旧答案', '旧解析', '资料分析', 12.5)"""
        )
        db.execSQL("INSERT INTO paper_questions(paper_id, question_id, position) VALUES(1, 23, 0)")
        db.execSQL("INSERT INTO records(id, paper_id, name, score, status) VALUES(9, 1, '旧记录', 7.5, 'done')")
        db.execSQL(
            "INSERT INTO record_answers(record_id, question_id, user_answer, earned, correct) VALUES(9, 23, '旧作答', 7.5, 1)"
        )
        db.execSQL("INSERT INTO notes(question_id, note) VALUES(23, '旧笔记')")
        db.execSQL("INSERT INTO inks(question_id, strokes) VALUES(23, '[[1,2,3]]')")
        db.execSQL(
            "INSERT INTO record_inks(record_id, kind, target_id, strokes) VALUES(9, 'question', 23, '[[4,5,6]]')"
        )
    }

    private fun assertLessonSchema(db: SQLiteDatabase) {
        val tables = userTables(db)
        assertTrue(tables.containsAll(listOf("lesson_scripts", "lesson_states", "lesson_inks")))
        assertEquals(
            listOf("question_id"),
            primaryKeyColumns(db, "lesson_scripts")
        )
        assertEquals(
            listOf("session_key", "question_id"),
            primaryKeyColumns(db, "lesson_states")
        )
        assertEquals(
            listOf("session_key", "question_id", "step_id", "anchor_type"),
            primaryKeyColumns(db, "lesson_inks")
        )
        assertTrue(hasColumn(db, "record_answers", "self_earned"))
        assertTrue(hasColumn(db, "record_inks", "strokes"))
    }

    private fun insertState(db: SQLiteDatabase, session: String, questionId: Long) {
        db.insertOrThrow("lesson_states", null, ContentValues().apply {
            put("session_key", session)
            put("question_id", questionId)
            put("current_step_id", "step-1")
        })
    }

    private fun insertInk(db: SQLiteDatabase, session: String, questionId: Long, stepId: String, anchor: String) {
        db.insertOrThrow("lesson_inks", null, ContentValues().apply {
            put("session_key", session)
            put("question_id", questionId)
            put("step_id", stepId)
            put("anchor_type", anchor)
        })
    }

    private fun userTables(db: SQLiteDatabase): List<String> =
        db.rawQuery(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            null
        ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }

    private fun tableColumns(db: SQLiteDatabase, table: String): List<String> =
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val index = c.getColumnIndexOrThrow("name")
            buildList { while (c.moveToNext()) add(c.getString(index)) }
        }

    private fun snapshot(db: SQLiteDatabase, table: String, columns: List<String>): List<List<String?>> {
        val result = ArrayList<List<String?>>()
        db.query(table, columns.toTypedArray(), null, null, null, null, "rowid ASC").use { c ->
            while (c.moveToNext()) {
                result.add(columns.indices.map { index ->
                    if (c.isNull(index)) null else c.getString(index)
                })
            }
        }
        return result
    }

    private fun schemaSignature(db: SQLiteDatabase): Map<String, List<String>> =
        userTables(db).associateWith { table ->
            db.rawQuery("PRAGMA table_info($table)", null).use { c ->
                val name = c.getColumnIndexOrThrow("name")
                val type = c.getColumnIndexOrThrow("type")
                val notNull = c.getColumnIndexOrThrow("notnull")
                val defaultValue = c.getColumnIndexOrThrow("dflt_value")
                val primaryKey = c.getColumnIndexOrThrow("pk")
                buildList {
                    while (c.moveToNext()) {
                        add(
                            listOf(
                                c.getString(name), c.getString(type), c.getInt(notNull).toString(),
                                c.getString(defaultValue) ?: "NULL", c.getInt(primaryKey).toString()
                            ).joinToString("|")
                        )
                    }
                }
            }
        }

    private fun indexNames(db: SQLiteDatabase): List<String> =
        db.rawQuery(
            "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            null
        ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }

    private fun primaryKeyColumns(db: SQLiteDatabase, table: String): List<String> =
        db.rawQuery("PRAGMA table_info($table)", null).use { c ->
            val name = c.getColumnIndexOrThrow("name")
            val pk = c.getColumnIndexOrThrow("pk")
            buildList {
                while (c.moveToNext()) if (c.getInt(pk) > 0) add(c.getString(name) to c.getInt(pk))
            }.sortedBy { it.second }.map { it.first }
        }

    private fun hasColumn(db: SQLiteDatabase, table: String, column: String): Boolean =
        column in tableColumns(db, table)
}
