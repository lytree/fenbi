package com.lytree.qbank

import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.PaperSetTree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 套卷允许任意层级嵌套：父套卷既能直接挂试卷，也能挂子套卷。
 *
 * 这里只钉树的形状（不碰数据库）：
 * - 同级保持输入次序；
 * - 父级缺失当顶层，不让子树消失；
 * - 脏数据成环也能收敛，界面不会互相套死；
 * - 归档的父套卷整棵子树一起收起。
 */
class PaperSetTreeTest {

    @Test
    fun nests_children_in_input_order() {
        val roots = PaperSetTree.roots(
            listOf(
                set(1, "根一"),
                set(2, "子一", parent = 1),
                set(3, "根二"),
                set(4, "孙一", parent = 2),
                set(5, "子二", parent = 1),
            )
        )

        assertEquals(listOf(1L, 3L), roots.map { it.id })
        assertEquals(listOf(2L, 5L), roots[0].children.map { it.id })
        assertEquals(listOf(4L), roots[0].children[0].children.map { it.id })
        assertNull(roots[0].papers.firstOrNull())
    }

    @Test
    fun missing_parent_is_treated_as_top_level() {
        val roots = PaperSetTree.roots(listOf(set(1, "孤儿", parent = 99)))
        assertEquals(listOf(1L), roots.map { it.id })
    }

    @Test
    fun cycle_does_not_hang_or_nest_into_itself() {
        val roots = PaperSetTree.roots(
            listOf(
                set(1, "A", parent = 2),
                set(2, "B", parent = 1),
                set(3, "C", parent = 1),
            )
        )
        // 环上的组各自当顶层；挂在环下面的 C 也跟着落回顶层，不会有节点被套两次
        assertEquals(listOf(1L, 2L, 3L), roots.map { it.id })
        assertEquals(0, roots.sumOf { it.children.size })
    }

    @Test
    fun archived_parent_hides_its_whole_subtree() {
        val sets = listOf(
            set(1, "归档根", archived = true),
            set(2, "子", parent = 1),
            set(3, "在用的根"),
        )
        assertEquals(listOf(3L), PaperSetTree.roots(sets).map { it.id })

        val all = PaperSetTree.roots(sets, includeArchived = true)
        assertEquals(listOf(1L, 3L), all.map { it.id })
        assertEquals(listOf(2L), all[0].children.map { it.id })
    }

    @Test
    fun local_archive_marks_server_subtree_and_restores_without_changing_downloads() {
        val paper = Paper(id = 1, gid = "p", downloadedAt = 1)
        val parent = set(1, "根", archived = true)
        val child = set(2, "子组", parent = 1).copy(papers = listOf(paper))
        fun tree(root: PaperSet) = PaperSetTree.roots(listOf(root, child), includeArchived = true)
        fun server(root: PaperSet) = PaperSetTree.forSource(tree(root), false, setOf("p"))

        assertEquals(0, PaperSetTree.forSource(tree(parent), true).size)
        val archived = server(parent).single()
        assertEquals(true, archived.archived)
        assertEquals(true, archived.children.single().archived)
        assertEquals(listOf(paper), archived.children.single().papers)
        assertEquals(0, PaperSetTree.forSource(tree(parent), false, emptySet()).size)
        assertEquals(listOf(paper), server(parent.copy(serverArchived = true)).single().children.single().papers)

        val restored = parent.copy(archived = false)
        assertEquals(false, server(restored).single().children.single().archived)
        assertEquals(listOf(paper), PaperSetTree.forSource(tree(restored), true).single().children.single().papers)
    }

    @Test
    fun catalog_overrides_stale_local_disabled_flag_only_on_server_tab() {
        val paper = Paper(id = 1, gid = "allowed", downloadedAt = 1, disabled = true)
        val tree = listOf(set(1, "组").copy(papers = listOf(paper)))
        assertEquals(0, PaperSetTree.forSource(tree, true).size)
        assertEquals(listOf(paper), PaperSetTree.forSource(tree, false, setOf("allowed")).single().papers)
        assertEquals(0, PaperSetTree.forSource(tree, false, setOf("other")).size)
    }

    @Test
    fun server_catalog_retains_downloaded_papers_and_excludes_unlisted_papers() {
        val pending = Paper(id = 1, gid = "p")
        val legacy = Paper(id = 2, questionCount = 5)
        val unlisted = Paper(id = 3, gid = "old", downloadedAt = 1)
        val child = set(2, "子组", parent = 1).copy(papers = listOf(pending, legacy, unlisted))
        val archived = set(3, "已归档", archived = true).copy(papers = child.papers)
        val root = set(1, "根")
        val tree = PaperSetTree.roots(listOf(root, child, archived))
        val catalog = setOf("p")
        fun papers(local: Boolean) = PaperSetTree.forSource(tree, local, catalog).single().children.single().papers
        assertEquals(listOf(legacy, unlisted), papers(true))
        assertEquals(listOf(pending), papers(false))
        assertEquals(0, PaperSetTree.forSource(tree, false, emptySet()).size)
        val downloaded = pending.copy(downloadedAt = 1)
        val installed = child.copy(papers = listOf(downloaded, legacy, unlisted))
        val updated = PaperSetTree.roots(listOf(root, installed, archived))
        assertEquals(listOf(downloaded), PaperSetTree.forSource(updated, false, catalog).single().children.single().papers)
        assertEquals(3, PaperSetTree.forSource(updated, true).single().children.single().paperCount)
    }

    private fun set(id: Long, title: String, parent: Long = 0, archived: Boolean = false) =
        PaperSet(id = id, title = title, parentId = parent, archived = archived)
}
