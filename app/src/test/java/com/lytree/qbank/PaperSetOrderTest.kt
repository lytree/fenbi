package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.offline.CatalogPaper
import com.lytree.qbank.data.offline.CatalogSet
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * 首页组列表的次序：跟服务端 `sort_order` 一致，跨设备一样。
 *
 * 网页编辑器里拖出来的次序存在服务端，App 只能靠「刷新目录」拿到（改顺序不算内容版本，
 * 同步变更流里没有它）。这里钉住三件事：
 * - 目录里的 sortOrder 决定显示次序，跟导入时间无关；
 * - 重复刷新不会重建组行（id 稳定，卷与记录都还挂在上面）；
 * - 没排过序的本地组（整列 0）退回旧的「导入时间倒序」，升级后不会突然乱排。
 */
@RunWith(RobolectricTestRunner::class)
class PaperSetOrderTest {

    private val context = RuntimeEnvironment.getApplication()
    private val db = QBankDb(context)

    @Before
    fun setUp() {
        clearSets()
    }

    @After
    fun tearDown() {
        clearSets()
        db.close()
    }

    @Test
    fun order_comes_from_server_sort_order_not_import_time() {
        // 入库顺序 = A、B、C（created_at 递增），服务端次序却是 B、C、A
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "A", sortOrder = 2, updatedAt = 300),
                catalogSet("set-b", "B", sortOrder = 0, updatedAt = 100),
                catalogSet("set-c", "C", sortOrder = 1, updatedAt = 200),
            )
        )
        assertEquals(listOf("B", "C", "A"), db.listPaperSets(withPapers = false).map { it.title })
    }

    @Test
    fun refreshing_catalog_moves_rows_and_keeps_ids() {
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "A", sortOrder = 0, updatedAt = 100),
                catalogSet("set-b", "B", sortOrder = 1, updatedAt = 200),
            )
        )
        val idsBefore = db.listPaperSets(withPapers = false).associate { it.title to it.id }

        // 编辑器里把 B 拖到了最前，App 下次刷新目录应当立刻换过来
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "A", sortOrder = 1, updatedAt = 100),
                catalogSet("set-b", "B", sortOrder = 0, updatedAt = 200),
            )
        )

        val after = db.listPaperSets(withPapers = false)
        assertEquals(listOf("B", "A"), after.map { it.title })
        assertEquals("只是换位，不该重建组行", idsBefore, after.associate { it.title to it.id })
    }

    @Test
    fun catalog_refresh_preserves_sheet_order_and_breaks_set_ties_by_gid() {
        val a = catalogSet("a", "A", 0, 100).copy(
            papers = listOf(CatalogPaper("one", "a", "一"), CatalogPaper("two", "a", "二")))
        val b = catalogSet("b", "B", 0, 200)
        db.applyCatalog(listOf(b, a))
        db.applyCatalog(listOf(b, a.copy(papers = a.papers.reversed())))
        val sets = db.listPaperSets()
        assertEquals(listOf("A", "B"), sets.map { it.title })
        assertEquals(listOf("二", "一"), sets.first().papers.map { it.name })
    }

    @Test
    fun unranked_local_sets_keep_newest_first() {
        // 纯本地导入、从没刷过目录：sort_order 全是默认 0，退回按导入时间倒序
        insertLocalSet("先导的", createdAt = 100)
        insertLocalSet("后导的", createdAt = 200)

        assertEquals(listOf("后导的", "先导的"), db.listPaperSets(withPapers = false).map { it.title })
    }

    @Test
    fun archived_set_keeps_its_order_but_hides_from_active_list() {
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "在用", sortOrder = 0, updatedAt = 100),
                catalogSet("set-b", "归档了", sortOrder = 1, updatedAt = 200, archived = true),
                catalogSet("set-c", "在用二", sortOrder = 2, updatedAt = 300),
            )
        )

        assertEquals(listOf("在用", "在用二"), db.listPaperSets(withPapers = false).map { it.title })
        assertEquals(
            listOf("在用", "归档了", "在用二"),
            db.listPaperSets(withPapers = false, includeArchived = true).map { it.title },
        )
    }

    @Test
    fun catalog_parent_gid_builds_multi_level_tree() {
        // 子套卷排在父套卷前面下发：第二趟按 gid 找父行，次序不影响挂载
        db.applyCatalog(
            listOf(
                catalogSet("set-c", "孙", sortOrder = 0, updatedAt = 300, parentGid = "set-b"),
                catalogSet("set-b", "子", sortOrder = 0, updatedAt = 200, parentGid = "set-a"),
                catalogSet("set-a", "根", sortOrder = 0, updatedAt = 100),
            )
        )
        val flat = db.listPaperSets(withPapers = false).associateBy { it.title }
        assertEquals(flat.getValue("根").id, flat.getValue("子").parentId)
        assertEquals(flat.getValue("子").id, flat.getValue("孙").parentId)

        val roots = com.lytree.qbank.data.model.PaperSetTree.roots(
            db.listPaperSets(withPapers = false)
        )
        assertEquals(listOf("根"), roots.map { it.title })
        assertEquals(listOf("子"), roots[0].children.map { it.title })
        assertEquals(listOf("孙"), roots[0].children[0].children.map { it.title })
    }

    @Test
    fun moving_set_back_to_top_level_clears_parent() {
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "根", sortOrder = 0, updatedAt = 100),
                catalogSet("set-b", "子", sortOrder = 0, updatedAt = 200, parentGid = "set-a"),
            )
        )
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "根", sortOrder = 0, updatedAt = 100),
                catalogSet("set-b", "子", sortOrder = 1, updatedAt = 300),
            )
        )
        val sets = db.listPaperSets(withPapers = false)
        assertEquals(0L, sets.first { it.title == "子" }.parentId)
    }

    @Test
    fun deleting_parent_set_removes_children() {
        db.applyCatalog(
            listOf(
                catalogSet("set-a", "根", sortOrder = 0, updatedAt = 100),
                catalogSet("set-b", "子", sortOrder = 0, updatedAt = 200, parentGid = "set-a"),
                catalogSet("set-c", "孙", sortOrder = 0, updatedAt = 300, parentGid = "set-b"),
            )
        )
        val rootId = db.listPaperSets(withPapers = false).first { it.title == "根" }.id
        db.deletePaperSet(rootId)
        assertEquals(emptyList<String>(), db.listPaperSets(withPapers = false).map { it.title })
    }

    @Test
    fun local_archive_survives_catalog_and_incremental_sync_without_orphans() {
        val root = CatalogSet("parent", "父组")
        val child = CatalogSet("child", "子组", parentGid = root.gid,
            papers = listOf(CatalogPaper("paper", "child", "试卷")))
        val catalog = listOf(root, child)
        db.applyCatalog(catalog)
        val id = db.listPaperSets().first { it.title == root.title }.id
        db.setPaperSetArchived(id, true)
        db.applyCatalog(catalog)
        db.applyRemoteSet(root.gid, null, archived = false, rev = 2)
        assertEquals(emptyList<String>(), db.listPaperSets().map { it.title })
        db.setPaperSetArchived(id, false)
        assertEquals("试卷", db.listPaperSets().flatMap { it.papers }.single().name)
        db.applyCatalog(listOf(root.copy(archived = true), child))
        assertEquals(0, db.listPaperSets().size)
        db.applyCatalog(catalog)
        assertEquals(2, db.listPaperSets().size)
    }

    private fun catalogSet(
        gid: String,
        title: String,
        sortOrder: Int,
        updatedAt: Long,
        archived: Boolean = false,
        parentGid: String = "",
    ) = CatalogSet(
        gid = gid,
        title = title,
        sortOrder = sortOrder,
        archived = archived,
        parentGid = parentGid,
        updatedAt = updatedAt,
    )

    private fun insertLocalSet(title: String, createdAt: Long) {
        db.writableDatabase.insert(
            "paper_sets",
            null,
            ContentValues().apply {
                put("title", title)
                put("source", "")
                put("created_at", createdAt)
            },
        )
    }

    private fun clearSets() {
        db.listPaperSets(withPapers = true, includeArchived = true).forEach { set ->
            if (set.id > 0) db.deletePaperSet(set.id)
        }
    }
}
