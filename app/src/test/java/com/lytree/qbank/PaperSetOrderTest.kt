package com.lytree.qbank

import android.content.ContentValues
import com.lytree.qbank.data.db.QBankDb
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

    private fun catalogSet(
        gid: String,
        title: String,
        sortOrder: Int,
        updatedAt: Long,
        archived: Boolean = false,
    ) = CatalogSet(
        gid = gid,
        title = title,
        sortOrder = sortOrder,
        archived = archived,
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
