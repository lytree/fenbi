package com.lytree.qbank

import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.offline.ContentVersion
import com.lytree.qbank.data.offline.compareContentVersions
import com.lytree.qbank.data.offline.distinctPaperGids
import com.lytree.qbank.data.offline.hasContentUpdate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** TR-4.1 / TR-4.2：版本比较、范围去重与旧数据可用性。 */
class OfflineContentVersionTest {

    @Test
    fun positiveContentRevIsAuthoritative() {
        assertEquals(
            1,
            compareContentVersions(
                ContentVersion(contentRev = 4, updatedAt = 10),
                ContentVersion(contentRev = 3, updatedAt = 99),
            ),
        )
        assertEquals(
            -1,
            compareContentVersions(
                ContentVersion(contentRev = 2),
                ContentVersion(contentRev = 3),
            ),
        )
        assertTrue(
            hasContentUpdate(
                ContentVersion(contentRev = 4),
                ContentVersion(contentRev = 3),
            )
        )
        // rev 相同时按契约继续用更新时间兜底：旧服务端不能因为 rev 相等就假装最新。
        assertTrue(
            hasContentUpdate(
                ContentVersion(contentRev = 3, updatedAt = 100),
                ContentVersion(contentRev = 3, updatedAt = 50),
            )
        )
    }

    @Test
    fun oldServerWithoutRevFallsBackToHashThenUpdatedAt() {
        assertTrue(
            hasContentUpdate(
                ContentVersion(updatedAt = 1, contentHash = "bbbb"),
                ContentVersion(updatedAt = 1, contentHash = "aaaa"),
            )
        )
        assertFalse(
            hasContentUpdate(
                ContentVersion(updatedAt = 1, contentHash = "same"),
                ContentVersion(updatedAt = 1, contentHash = "same"),
            )
        )
        // 旧服务端缺 rev / hash：用更新时间兜底，不把「都为 0」当成最新。
        assertTrue(
            hasContentUpdate(
                ContentVersion(updatedAt = 20),
                ContentVersion(updatedAt = 10),
            )
        )
        assertFalse(
            hasContentUpdate(
                ContentVersion(updatedAt = 10),
                ContentVersion(updatedAt = 10),
            )
        )
        assertTrue(hasContentUpdate(ContentVersion(updatedAt = 0), null))
    }

    @Test
    fun scopeGidsAreDeduplicatedWithoutLosingOrder() {
        assertEquals(
            listOf("a", "b", "c"),
            distinctPaperGids(listOf(" a ", "b", "a", "", "c", "b")),
        )
    }

    @Test
    fun legacyLocalContentIsUsableButCatalogOnlyRowIsNot() {
        val legacy = Paper(
            id = 1,
            name = "旧全量导入",
            questionCount = 12,
            downloadState = Paper.DOWNLOAD_NOT_DOWNLOADED,
        )
        assertTrue("旧数据已有正文，应视为本地可用", legacy.isLocallyUsable)
        assertFalse(legacy.needsDownload)

        val catalogOnly = Paper(
            id = 2,
            name = "只在目录里",
            questionCount = 0,
            downloadState = Paper.DOWNLOAD_NOT_DOWNLOADED,
            remoteContentRev = 7,
        )
        assertFalse(catalogOnly.isLocallyUsable)
        assertTrue(catalogOnly.needsDownload)
        assertEquals(7, catalogOnly.displayContentRev)
    }
}
