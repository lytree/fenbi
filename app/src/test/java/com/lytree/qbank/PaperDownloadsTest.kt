package com.lytree.qbank

import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.offline.CatalogPaper
import com.lytree.qbank.data.offline.CatalogSet
import com.lytree.qbank.data.offline.DownloadTask
import com.lytree.qbank.data.offline.PaperDownloadRepository
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

/** TR-4.2：队列去重、整组范围、取消/重试与重启恢复。 */
@RunWith(RobolectricTestRunner::class)
class PaperDownloadsTest {

    private val context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "qbank-queue-${System.nanoTime()}")
    private val db = QBankDb(context)

    @Before
    fun setUp() {
        dir.mkdirs()
        db.applyCatalog(
            listOf(
                CatalogSet(
                    gid = "set-1",
                    title = "在线组",
                    papers = listOf(catalogPaper("p-1"), catalogPaper("p-2"), catalogPaper("p-3")),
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
    fun refreshedCatalogHidesWithdrawnEntriesAndRestoresTheirIds() {
        val previous = db.listPapers().associate { it.gid to it.id }
        val set = CatalogSet(gid = "set-1", title = "在线组", papers = listOf(catalogPaper("p-1")))
        db.applyCatalog(listOf(set))
        assertEquals(listOf("p-1"), db.listPapers().map { it.gid })
        assertEquals(listOf("p-1"), db.paperGidsForSetGid(set.gid))
        db.applyCatalog(listOf(set.copy(papers = previous.keys.map(::catalogPaper))))
        assertEquals(previous, db.listPapers().associate { it.gid to it.id })
    }

    @Test
    fun duplicateSelectionsShareOneTaskAndCancelRetryArePersistent() = runBlocking {
        val repo = PaperDownloadRepository(context, db, autoStart = false)
        repo.enqueuePapers(listOf("p-1", "p-1", "p-2"))
        repo.enqueuePapers(listOf("p-2"))
        assertEquals(2, db.listDownloadTasks().size)

        assertTrue(repo.cancel("p-1"))
        assertEquals(DownloadTask.STATE_CANCELLED, db.findDownloadTask("p-1")!!.state)

        assertTrue(repo.retry("p-1"))
        assertEquals(DownloadTask.STATE_QUEUED, db.findDownloadTask("p-1")!!.state)
        assertEquals(2, db.listDownloadTasks().size)
    }

    @Test
    fun setScopeExpandsOnlyMemberPapers() = runBlocking {
        val repo = PaperDownloadRepository(context, db, autoStart = false)
        repo.enqueueSet("set-1")
        assertEquals(
            listOf("p-1", "p-2", "p-3"),
            db.listDownloadTasks().map { it.paperGid }.sorted(),
        )
    }

    @Test
    fun downloadingOnePaperDoesNotFetchLetAloneInstallOthers() = runBlocking {
        val fake = FakeFetcher()
        val repo = PaperDownloadRepository(context, db, autoStart = true)
        repo.bind(fake)
        repo.enqueuePaper("p-1")
        repo.awaitIdle(listOf("p-1"))

        assertEquals(setOf("p-1"), fake.requested)
        assertEquals(DownloadTask.STATE_DOWNLOADED, db.findDownloadTask("p-1")!!.state)
        val p1 = db.getPaper(db.listPapers().first { it.gid == "p-1" }.id)!!
        assertEquals(2, p1.questionCount)
        val p2 = db.getPaper(db.listPapers().first { it.gid == "p-2" }.id)!!
        assertEquals(0, p2.questionCount)
    }

    @Test
    fun interruptedTaskIsRequeuedAndCompletedAfterRestart() = runBlocking {
        val seeded = db.enqueueDownloadTask("p-1")!!
        db.updateDownloadTask(seeded.copy(state = DownloadTask.STATE_DOWNLOADING))

        val fake = FakeFetcher()
        val repo = PaperDownloadRepository(context, db, autoStart = true)
        assertEquals(1, repo.resume(fake))
        repo.awaitIdle(listOf("p-1"))

        val task = db.findDownloadTask("p-1")!!
        assertEquals(DownloadTask.STATE_DOWNLOADED, task.state)
        assertTrue(task.attempts >= 1)
        assertEquals(2, db.getPaper(db.listPapers().first { it.gid == "p-1" }.id)!!.questionCount)
    }

    @Test
    fun failedTaskKeepsOldPackageAndCanBeRetried() = runBlocking {
        val fake = FakeFetcher(failFor = mutableSetOf("p-3"))
        val repo = PaperDownloadRepository(context, db, autoStart = true)
        repo.bind(fake)
        repo.enqueuePaper("p-3")
        repo.awaitIdle(listOf("p-3"))
        assertEquals(DownloadTask.STATE_FAILED, db.findDownloadTask("p-3")!!.state)
        // 失败不产生半份正文
        assertEquals(0, db.getPaper(db.listPapers().first { it.gid == "p-3" }.id)!!.questionCount)

        fake.failFor.clear()
        repo.retry("p-3")
        repo.awaitIdle(listOf("p-3"))
        assertEquals(DownloadTask.STATE_DOWNLOADED, db.findDownloadTask("p-3")!!.state)
        assertEquals(2, db.getPaper(db.listPapers().first { it.gid == "p-3" }.id)!!.questionCount)
    }

    private fun catalogPaper(gid: String) = CatalogPaper(
        gid = gid,
        setGid = "set-1",
        name = "卷 $gid",
        contentRev = 5,
        updatedAt = 5000,
        contentHash = "hash-$gid",
    )

    private class FakeFetcher(var failFor: MutableSet<String> = mutableSetOf()) :
        PaperDownloadRepository.PaperFetcher {

        val requested = LinkedHashSet<String>()

        override suspend fun fetch(paperGid: String): CloudSync.FetchedPaper {
            requested.add(paperGid)
            if (paperGid in failFor) throw IllegalStateException("模拟网络失败")
            val paper = PaperImport(
                name = "卷 $paperGid",
                description = "",
                durationMin = 60,
                questions = listOf(
                    Question(gid = "$paperGid-q1", type = QuestionType.SINGLE, stem = "题干一", answer = "A"),
                    Question(gid = "$paperGid-q2", type = QuestionType.SINGLE, stem = "题干二", answer = "B"),
                ),
                gid = paperGid,
                setGid = "set-1",
                contentRev = 5,
                rev = 2,
                updatedAt = 5000,
                contentHash = "hash-$paperGid",
                completeDownload = true,
                downloadSizeBytes = 2048,
            )
            return CloudSync.FetchedPaper(paper, "hash-$paperGid", 2048)
        }
    }
}
