package com.lytree.qbank

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.backup.BackupArchive
import com.lytree.qbank.data.db.QBankDb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * 备份包的打包 / 解包回归。
 *
 * 只测「生成 → 解开 → 校验」这一段，**不动真实数据库**：
 * [BackupArchive.create] 是只读的（先 wal_checkpoint 再读文件），
 * 真正会覆盖数据的 [BackupArchive.install] 不在测试范围里——那条路径一跑就把测试机上
 * 的试卷换掉了，不适合放进自动化测试。
 */
@RunWith(AndroidJUnit4::class)
class BackupArchiveTest {

    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val workDir = File(ctx.cacheDir, "backup-archive-test")

    @Test
    fun package_round_trips() {
        workDir.deleteRecursively()
        workDir.mkdirs()
        val zip = File(workDir, "round-trip.zip")

        val manifest = BackupArchive.create(ctx, zip) { _, _ -> }

        assertTrue("备份包应该写出来了", zip.isFile && zip.length() > 0)
        assertTrue("库文件应该有内容", manifest.dbBytes > 0)
        assertEquals("库版本要对得上", QBankDb.DB_VERSION, manifest.dbVersion)

        val opened = BackupArchive.open(zip, File(workDir, "out"))
        assertEquals("MD5 校验值要一致", manifest.dbMd5, opened.manifest.dbMd5)
        assertEquals("解出来的库要和记录的一致", manifest.dbBytes, opened.dbFile.length())
        assertTrue("库文件要解出来", opened.dbFile.length() > 0)
        assertTrue("manifest 的创建时间要有", opened.manifest.createdAt > 0)

        val db = android.database.sqlite.SQLiteDatabase.openDatabase(
            opened.dbFile.absolutePath, null,
            android.database.sqlite.SQLiteDatabase.OPEN_READONLY
        )
        try {
            val tables = db.rawQuery(
                "SELECT name FROM sqlite_master WHERE type='table' AND name IN " +
                    "('lesson_scripts','lesson_states','lesson_inks')", null
            ).use { cursor ->
                generateSequence { if (cursor.moveToNext()) cursor.getString(0) else null }.toSet()
            }
            assertEquals(setOf("lesson_scripts", "lesson_states", "lesson_inks"), tables)
            db.rawQuery("PRAGMA table_info(record_answers)", null).use { cursor ->
                val names = generateSequence {
                    if (cursor.moveToNext()) cursor.getString(cursor.getColumnIndexOrThrow("name")) else null
                }.toSet()
                assertTrue(names.containsAll(setOf("rubric_scores_json", "ai_suggestion_json", "ai_updated_at")))
            }
        } finally {
            db.close()
        }
        val prefsText = opened.prefsJson?.toString().orEmpty()
        assertTrue("AI 设置/密钥不得进入备份", !prefsText.contains("ai_grading_settings"))
    }

    @Test
    fun full_restore_round_trips_answers_grading_lessons_and_favorites() {
        workDir.deleteRecursively()
        workDir.mkdirs()
        val db = QBankDb(ctx)
        val suffix = System.nanoTime()
        val paperId = 9_991_000_000L + (suffix % 1000)
        val qid = 9_992_000_000L + (suffix % 1000)
        val otherQid = qid + 1
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL(
            "INSERT INTO papers(id,name,description,created_at,duration_min,mode,profile) " +
                "VALUES($paperId,'备份恢复测试','', $now,30,'exam','SHENLUN')"
        )
        w.execSQL(
            "INSERT INTO questions(id,type,stem,answer,score) VALUES" +
                "($qid,'subjective','备份题干','参考答案',20)," +
                "($otherQid,'single','另一个题','A',2)"
        )
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES($paperId,$qid,0),($paperId,$otherQid,1)")
        val recordId = db.ensureDraftRecord(paperId, "exam", now, "备份记录")
        val answerState = com.lytree.qbank.data.model.AnswerState(
            questionId = qid,
            kind = "text",
            payload = "我的作答\n第二行 \\ 特殊分隔 \u001f",
            summary = "我的作答",
            updatedAt = now
        )
        val result = com.lytree.qbank.data.model.AnswerResult(
            question = db.getQuestion(qid)!!,
            userAnswer = "我的作答\n第二行 \\ 特殊分隔 \u001f",
            earned = 16.0,
            full = 20.0,
            correct = false,
            partial = true,
            pendingReview = false,
            selfEarned = 16.0,
            reviewStatus = "CONFIRMED",
            rubricScoresJson = """{"content":12,"structure":4}""",
            answerState = answerState
        )
        val other = com.lytree.qbank.data.model.AnswerResult(
            question = db.getQuestion(otherQid)!!, userAnswer = "A", earned = 2.0,
            full = 2.0, correct = true, partial = false
        )
        db.finalizeRecord(
            recordId,
            com.lytree.qbank.data.model.ExamRecord(
                id = recordId, paperId = paperId, name = "备份记录", mode = "exam",
                startedAt = now, submittedAt = now, status = "done", marked = setOf(qid)
            ),
            listOf(result, other),
            mapOf(qid to answerState)
        )
        val aiJson = """{"suggestedScore":15.5,"uncertainty":0.2}"""
        assertTrue(db.saveAiSuggestion(recordId, qid, aiJson, now))
        db.setFavorite(qid, true)

        val question = db.getQuestion(qid)!!
        val version = com.lytree.qbank.engine.LessonScripts.contentFingerprint(question)
        val script = com.lytree.qbank.data.model.LessonScript(
            questionId = qid, contentVersion = version, updatedAt = now,
            steps = listOf(
                com.lytree.qbank.data.model.LessonStep("stem", com.lytree.qbank.data.model.LessonStepType.STEM, "题干", "讲稿"),
                com.lytree.qbank.data.model.LessonStep("answer", com.lytree.qbank.data.model.LessonStepType.ANSWER, "答案", showAnswer = true)
            )
        )
        db.upsertLessonScript(script)
        val session = "record:$recordId"
        db.saveLessonState(
            com.lytree.qbank.data.model.LessonState(
                session, qid, "answer", setOf("stem", "answer"),
                listOf(com.lytree.qbank.data.model.LessonBookmark("answer", "重点页", now)),
                scriptMode = "keypoints", updatedAt = now
            )
        )
        val ink = """[[[1.0,2.0],[3.0,4.0]]]"""
        db.saveLessonInk(
            com.lytree.qbank.data.model.LessonInk(
                session, qid, "answer", "stepCard", version, ink, now
            )
        )
        val standalone = "standalone:$qid"
        db.saveLessonState(
            com.lytree.qbank.data.model.LessonState(standalone, qid, "stem", setOf("stem"), emptyList(), updatedAt = now)
        )
        db.saveLessonInk(
            com.lytree.qbank.data.model.LessonInk(standalone, qid, "stem", "stepCard", version, ink, now)
        )

        val before = db.getRecord(recordId)!!
        val beforeState = before.results.single { it.question.id == qid }.answerState!!.toEnvelopeJson().toString()
        db.close()
        QBankDb.closeInstance()

        val zip = File(workDir, "full-restore.zip")
        BackupArchive.create(ctx, zip)
        val opened = BackupArchive.open(zip, File(workDir, "full-out"))
        BackupArchive.install(ctx, opened)
        QBankDb.closeInstance()
        val restored = QBankDb(ctx)
        try {
            val after = restored.getRecord(recordId)!!
            assertEquals("备份记录", after.name)
            assertEquals(setOf(qid), after.marked)
            val answer = after.results.single { it.question.id == qid }
            assertEquals(16.0, answer.selfEarned!!, 0.0001)
            assertEquals("CONFIRMED", answer.reviewStatus)
            assertEquals("""{"content":12,"structure":4}""", answer.rubricScoresJson)
            assertEquals(aiJson, answer.aiSuggestionJson)
            assertEquals(beforeState, answer.answerState!!.toEnvelopeJson().toString())
            assertTrue(restored.isFavorite(qid))
            assertEquals(script.toJsonString(), restored.getLessonScript(qid)!!.toJsonString())
            val recordState = restored.getLessonState(session, qid)!!
            assertEquals("answer", recordState.currentStepId)
            assertEquals(setOf("stem", "answer"), recordState.viewedStepIds)
            assertEquals("重点页", recordState.bookmarks.single().label)
            assertEquals("keypoints", recordState.scriptMode)
            assertEquals(ink, restored.getLessonInk(session, qid, "answer", "stepCard")!!.strokesJson)
            assertEquals("stem", restored.getLessonState(standalone, qid)!!.currentStepId)
            assertEquals(ink, restored.getLessonInk(standalone, qid, "stem", "stepCard")!!.strokesJson)
        } finally {
            restored.close()
            QBankDb.closeInstance()
            // 只清理本用例插入的负数 id；恢复出来的其它用户数据保持原样。
            val cleanup = QBankDb(ctx)
            cleanup.writableDatabase.rawQuery("SELECT 1", null).use { it.moveToFirst() }
            cleanup.writableDatabase.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
            cleanup.readableDatabase.rawQuery("SELECT COUNT(*) FROM questions", null).use { it.moveToFirst() }
            cleanup.writableDatabase.use { database ->
                database.execSQL("DELETE FROM favorites WHERE question_id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
                database.execSQL("DELETE FROM lesson_inks WHERE question_id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
                database.execSQL("DELETE FROM lesson_states WHERE question_id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
                database.execSQL("DELETE FROM lesson_scripts WHERE question_id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
                database.execSQL("DELETE FROM record_answers WHERE record_id = ?", arrayOf(recordId.toString()))
                database.execSQL("DELETE FROM records WHERE id = ?", arrayOf(recordId.toString()))
                database.execSQL("DELETE FROM paper_questions WHERE paper_id = ?", arrayOf(paperId.toString()))
                database.execSQL("DELETE FROM papers WHERE id = ?", arrayOf(paperId.toString()))
                database.execSQL("DELETE FROM questions WHERE id IN (?,?)", arrayOf(qid.toString(), otherQid.toString()))
            }
            cleanup.close()
        }
    }

    @Test
    fun junk_zip_is_rejected() {
        workDir.mkdirs()
        val bad = File(workDir, "junk.zip")
        ZipOutputStream(bad.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("readme.txt"))
            zip.write("not a backup".toByteArray())
            zip.closeEntry()
        }

        val error = runCatching { BackupArchive.open(bad, File(workDir, "junk-out")) }
            .exceptionOrNull()
        assertTrue("缺 manifest 的包必须拒绝", error is BackupArchive.BackupException)
    }

    @Test
    fun foreign_manifest_is_rejected() {
        workDir.mkdirs()
        val bad = File(workDir, "foreign.zip")
        ZipOutputStream(bad.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write("""{"app":"someone-else","schema":1}""".toByteArray())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("qbank.db"))
            zip.write(ByteArray(16))
            zip.closeEntry()
        }

        val error = runCatching { BackupArchive.open(bad, File(workDir, "foreign-out")) }
            .exceptionOrNull()
        assertTrue("别的 App 的包必须拒绝", error is BackupArchive.BackupException)
    }

    @Test
    fun older_backup_with_db_version_11_is_accepted() {
        workDir.mkdirs()
        val zip = File(workDir, "v11.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("manifest.json"))
            z.write("""{"app":"qbank","schema":1,"dbVersion":11}""".toByteArray())
            z.closeEntry()
            z.putNextEntry(ZipEntry("qbank.db"))
            z.write(ByteArray(16))
            z.closeEntry()
        }

        val opened = BackupArchive.open(zip, File(workDir, "v11-out"))
        assertEquals("改动前的 v11 备份要继续允许恢复", 11, opened.manifest.dbVersion)
    }

    @Test
    fun backup_from_newer_db_version_is_rejected() {
        workDir.mkdirs()
        val zip = File(workDir, "newer.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("manifest.json"))
            z.write(
                """{"app":"qbank","schema":1,"dbVersion":${QBankDb.DB_VERSION + 1}}""".toByteArray()
            )
            z.closeEntry()
            z.putNextEntry(ZipEntry("qbank.db"))
            z.write(ByteArray(16))
            z.closeEntry()
        }

        val error = runCatching { BackupArchive.open(zip, File(workDir, "newer-out")) }
            .exceptionOrNull()
        assertTrue("比当前库更新的备份必须拒绝，避免降级恢复静默读丢", error is BackupArchive.BackupException)
        assertTrue("提示里要说清是版本问题", error?.message?.contains("更新") == true)
    }
}
