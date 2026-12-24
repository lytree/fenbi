package com.lytree.qbank

import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.offline.CatalogPaper
import com.lytree.qbank.data.offline.CatalogSet
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

/** TR-4.3 / TR-4.4：目录只落元数据、按 gid 安装/更新、删除默认保留学习数据与媒体引用。 */
@RunWith(RobolectricTestRunner::class)
class QBankDbOfflineInstallTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-offline-${System.nanoTime()}")
    private val db = QBankDb(context)

    @Before
    fun setUp() {
        dir.mkdirs()
        db.applyCatalog(
            listOf(
                CatalogSet(
                    gid = "set-1",
                    title = "在线组",
                    contentRev = 3,
                    updatedAt = 1000,
                    papers = listOf(catalogPaper("p-1"), catalogPaper("p-2")),
                )
            )
        )
    }

    @After
    fun tearDown() {
        db.close()
        dir.deleteRecursively()
    }

    @Test
    fun catalogOnlyWritesMetadataAndNoQuestions() {
        val papers = db.listPapers()
        assertEquals(2, papers.size)
        papers.forEach {
            assertEquals(Paper.DOWNLOAD_NOT_DOWNLOADED, it.downloadState)
            assertEquals(0, it.questionCount)
            assertFalse(it.isLocallyUsable)
            assertEquals(5, it.remoteContentRev)
            assertEquals(5000, it.remoteUpdatedAt)
        }
    }

    @Test
    fun installsOnePaperByGidAndLeavesOthersUntouched() {
        val paperId = db.installPaperPackage(
            paperImport("p-1", "hash-1", questions = listOf(question("q-1", "题干一"), question("q-2", "题干二"))),
            setTitle = "在线组",
            manifestJson = "{\"schemaVersion\":1}",
            mediaUrls = listOf("/v1/files/img-1"),
        )
        val installed = db.getPaper(paperId)!!
        assertEquals(Paper.DOWNLOAD_DOWNLOADED, installed.downloadState)
        assertEquals("hash-1", installed.contentHash)
        assertEquals(5, installed.contentRev)
        assertEquals(2, installed.questions.size)
        assertEquals("在线组", db.catalogSetTitleForPaperGid("p-1"))
        assertEquals(1, db.offlineResourceReferenceCount("/v1/files/img-1"))

        val other = db.listPapers().first { it.gid == "p-2" }
        assertEquals(0, other.questionCount)
        assertEquals(Paper.DOWNLOAD_NOT_DOWNLOADED, other.downloadState)
    }

    @Test
    fun updateKeepsQuestionIdsRecordsFavoritesAndNotes() {
        val paperId = db.installPaperPackage(
            paperImport("p-1", "hash-1", listOf(question("q-1", "旧题干"), question("q-2", "题干二"))),
            setTitle = "在线组",
        )
        val before = db.getPaper(paperId)!!
        val q1 = before.questions.first { it.gid == "q-1" }
        val recordId = db.insertRecord(
            com.lytree.qbank.data.model.ExamRecord(
                paperId = paperId,
                name = "旧卷",
                mode = "exam",
                startedAt = 1,
                submittedAt = 2,
                totalCount = 2,
                answeredCount = 1,
                status = "done",
            ),
            emptyList(),
        )
        db.setFavorite(q1.id, true)
        db.ensureDraftRecord(paperId, "exam", 10L, name = "草稿")
        val recordsBefore = db.countRecords()

        db.installPaperPackage(
            paperImport("p-1", "hash-2", listOf(question("q-1", "新题干"), question("q-2", "题干二"))),
            setTitle = "在线组",
        )

        val after = db.getPaper(paperId)!!
        assertEquals("hash-2", after.contentHash)
        assertEquals(2, after.questions.size)
        assertEquals("新题干", after.questions.first { it.gid == "q-1" }.stem)
        assertEquals("题目 id 必须复用", q1.id, after.questions.first { it.gid == "q-1" }.id)
        assertEquals(recordsBefore, db.countRecords())
        assertTrue(recordId > 0)
        assertTrue(db.listFavoriteIds().contains(q1.id))
    }

    @Test
    fun deleteDownloadKeepsLearningDataAndUnreferencedMediaOnly() {
        val paperId = db.installPaperPackage(
            paperImport("p-1", "hash-1", listOf(question("q-1", "题干一"))),
            setTitle = "在线组",
            mediaUrls = listOf("/v1/files/shared"),
        )
        db.installPaperPackage(
            paperImport("p-2", "hash-2", listOf(question("q-2", "题干二"))),
            setTitle = "在线组",
            mediaUrls = listOf("/v1/files/shared"),
        )
        val q1 = db.getPaper(paperId)!!.questions.first()
        db.setFavorite(q1.id, true)
        db.ensureDraftRecord(paperId, "exam", 10L, name = "草稿")
        val recordsBefore = db.countRecords()

        assertTrue(db.deletePaperDownload("p-1"))

        val deleted = db.getPaper(paperId)!!
        assertEquals(Paper.DOWNLOAD_NOT_DOWNLOADED, deleted.downloadState)
        assertEquals(0, deleted.questionCount)
        assertEquals(recordsBefore, db.countRecords())
        assertTrue(db.listFavoriteIds().contains(q1.id))
        assertEquals("另一卷仍引用时不能删媒体", 1, db.offlineResourceReferenceCount("/v1/files/shared"))

        assertTrue(db.deletePaperDownload("p-2"))
        assertEquals(0, db.offlineResourceReferenceCount("/v1/files/shared"))
        assertEquals(recordsBefore, db.countRecords())
    }

    @Test
    fun reimportingSamePackageDoesNotDuplicateQuestions() {
        val pkg = paperImport("p-1", "hash-1", listOf(question("q-1", "题干一"), question("q-2", "题干二")))
        db.installPaperPackage(pkg, setTitle = "在线组")
        db.installPaperPackage(pkg, setTitle = "在线组")
        val paper = db.getPaper(db.listPapers().first { it.gid == "p-1" }.id)!!
        assertEquals(2, paper.questions.size)
        assertEquals(2, paper.questions.map { it.gid }.toSet().size)
        assertTrue(paper.downloadedAt > 0)
    }

    private fun catalogPaper(gid: String) = CatalogPaper(
        gid = gid,
        setGid = "set-1",
        name = "卷 $gid",
        durationMin = 60,
        rev = 2,
        contentRev = 5,
        updatedAt = 5000,
        contentHash = "remote-$gid",
        questionCount = 2,
    )

    private fun paperImport(
        gid: String,
        hash: String,
        questions: List<Question>,
    ) = PaperImport(
        name = "卷 $gid",
        description = "",
        durationMin = 60,
        questions = questions,
        gid = gid,
        setGid = "set-1",
        contentRev = 5,
        rev = 2,
        updatedAt = 5000,
        contentHash = hash,
        completeDownload = true,
        downloadSizeBytes = 1024,
    )

    private fun question(gid: String, stem: String) = Question(
        gid = gid,
        type = QuestionType.SINGLE,
        stem = stem,
        answer = "A",
    )
}
