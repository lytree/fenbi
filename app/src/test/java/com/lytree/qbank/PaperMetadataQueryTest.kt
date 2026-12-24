package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.PaperFilter
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.PaperProfile
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** TR-2.1 / TR-2.2：卷种元数据、AND 组合筛选与旧卷默认 OTHER。 */
@RunWith(RobolectricTestRunner::class)
class PaperMetadataQueryTest {

    private val context = RuntimeEnvironment.getApplication()
    private val helper = QBankDb(context)
    private val db get() = helper.writableDatabase

    @Before
    fun setUp() {
        context.deleteDatabase(QBankDb.DB_NAME)
        // 取一次可写库触发 onCreate，后续插入与查询共用同一个文件。
        helper.writableDatabase
    }

    @After
    fun tearDown() {
        helper.close()
        context.deleteDatabase(QBankDb.DB_NAME)
    }

    private fun insertPaper(
        name: String,
        kind: String? = null,
        year: String? = null,
        region: String? = null,
        profile: String = "GENERAL",
        disabled: Boolean = false,
    ): Long {
        val values = ContentValues().apply {
            put("name", name)
            put("created_at", System.currentTimeMillis())
            put("profile", profile)
            put("disabled", if (disabled) 1 else 0)
            if (kind != null) put("source_kind", kind)
            if (year != null) put("exam_year", year)
            if (region != null) put("exam_region", region)
        }
        return db.insert("papers", null, values)
    }

    private fun insertQuestion(stem: String, subject: String = ""): Long =
        db.insert("questions", null, ContentValues().apply {
            put("type", "single")
            put("stem", stem)
            put("answer", "A")
            put("subject", subject)
        })

    private fun link(paperId: Long, questionId: Long, position: Int = 0) {
        db.insert("paper_questions", null, ContentValues().apply {
            put("paper_id", paperId)
            put("question_id", questionId)
            put("position", position)
        })
    }

    @Test
    fun combined_filters_use_and_and_exclude_disabled_by_default() {
        val real2024 = insertPaper("2024国考行测真题", "real", "2024", "国考", "XINGCE")
        insertPaper("2024浙江省考模拟", "mock", "2024", "浙江省考", "XINGCE")
        insertPaper("2023国考专项", "section", "2023", "国考", "XINGCE")
        insertPaper("练习集", "exercise", "2024", "国考", "GENERAL")
        insertPaper("停用真题", "real", "2024", "国考", "XINGCE", disabled = true)

        assertEquals(4, helper.queryPapers().size)
        assertEquals(listOf(real2024), helper.queryPapers(PaperFilter(sourceKind = PaperKind.REAL)).map { it.id })
        assertEquals(
            listOf(real2024),
            helper.queryPapers(
                PaperFilter(sourceKind = PaperKind.REAL, examYear = "2024", examRegion = "国考")
            ).map { it.id },
        )
        assertEquals(
            2,
            helper.queryPapers(PaperFilter(examYear = "2024", examRegion = "国考")).size,
        )
        assertEquals(
            2,
            helper.queryPapers(
                PaperFilter(sourceKind = PaperKind.REAL, includeDisabled = true)
            ).size,
        )
    }

    @Test
    fun subject_filter_matches_questions_and_profile_filter_is_separate() {
        val xingce = insertPaper("行测卷", "real", "2024", "国考", "XINGCE")
        val general = insertPaper("通用卷", "other", "", "", "GENERAL")
        link(xingce, insertQuestion("行测题", subject = "资料分析"))
        link(general, insertQuestion("通用题", subject = "常识"))

        assertEquals(
            listOf(xingce),
            helper.queryPapers(PaperFilter(subject = "资料分析")).map { it.id },
        )
        assertEquals(
            listOf(xingce),
            helper.queryPapers(PaperFilter(profile = PaperProfile.XINGCE)).map { it.id },
        )
    }

    @Test
    fun old_paper_defaults_to_other_and_never_guesses_from_name() {
        val id = insertPaper("2024国考真题")
        val paper = helper.getPaper(id)!!
        assertEquals(PaperKind.OTHER, paper.sourceKind)
        assertEquals("", paper.examYear)
        assertEquals("", paper.examRegion)
        assertEquals(PaperKind.OTHER, PaperKind.parse("不认识的卷种"))
        assertNull(PaperKind.parseOrNull("不认识的卷种"))
        assertEquals(PaperKind.REAL, PaperKind.parseOrNull("真题"))
    }

    @Test
    fun metadata_update_keeps_questions_subject_scope_records_and_scores() {
        val paperId = insertPaper("原始卷", "other")
        val questionId = insertQuestion("材料分析题", subject = "资料分析")
        link(paperId, questionId, 0)
        val recordId = db.insert("records", null, ContentValues().apply {
            put("paper_id", paperId)
            put("name", "整卷练习")
            put("scope", "s:$questionId")
            put("score", 3.5)
        })
        val beforeQuestion = db.rawQuery(
            "SELECT q.stem, q.subject FROM questions q JOIN paper_questions pq ON pq.question_id = q.id " +
                "WHERE pq.paper_id = ? ORDER BY pq.position",
            arrayOf(paperId.toString()),
        ).use { c ->
            c.moveToFirst()
            c.getString(0) to c.getString(1)
        }
        val beforeRecord = db.rawQuery(
            "SELECT id, scope, score FROM records WHERE id = ?",
            arrayOf(recordId.toString()),
        ).use { c ->
            c.moveToFirst()
            Triple(c.getLong(0), c.getString(1), c.getDouble(2))
        }

        helper.updatePaperMetadata(
            paperId,
            sourceKind = PaperKind.REAL,
            examYear = "2025",
            examRegion = "国考",
            contentRev = 2,
        )

        val after = helper.getPaper(paperId)!!
        assertEquals(PaperKind.REAL, after.sourceKind)
        assertEquals("2025", after.examYear)
        assertEquals("国考", after.examRegion)
        assertEquals(2, after.contentRev)
        assertEquals(1, after.questions.size)

        val afterQuestion = db.rawQuery(
            "SELECT q.stem, q.subject FROM questions q JOIN paper_questions pq ON pq.question_id = q.id " +
                "WHERE pq.paper_id = ? ORDER BY pq.position",
            arrayOf(paperId.toString()),
        ).use { c ->
            c.moveToFirst()
            c.getString(0) to c.getString(1)
        }
        val afterRecord = db.rawQuery(
            "SELECT id, scope, score FROM records WHERE id = ?",
            arrayOf(recordId.toString()),
        ).use { c ->
            c.moveToFirst()
            Triple(c.getLong(0), c.getString(1), c.getDouble(2))
        }
        assertEquals(beforeQuestion, afterQuestion)
        assertEquals(beforeRecord, afterRecord)
        assertTrue(after.questions[0].subject == "资料分析")
    }
}
