package com.lytree.qbank.data.model

import com.lytree.qbank.data.db.PaperSet

/**
 * 套卷树：**套卷可以任意层级嵌套**，父套卷既能直接挂试卷，也能挂子套卷。
 *
 * 输入是 [com.lytree.qbank.data.db.QBankDb.listPaperSets] 的平铺列表（已按
 * sort_order / updated_at 排好），这里只负责按 `parentId` 建树：
 * - 同级保持输入次序；
 * - 父级缺失（被删 / 没同步下来）的组当顶层处理，不让整棵子树消失；
 * - 脏数据成环时，环上的组各自当顶层，界面不会互相套死；
 * - 归档的父套卷整棵子树一起收起，恢复父套卷时子套卷原样回来。
 */
object PaperSetTree {

    /** 本地按可用性筛选，服务端按当前目录筛选，已下载的卷可以同时出现在两栏。 */
    fun forSource(
        roots: List<PaperSet>,
        local: Boolean,
        catalogGids: Set<String> = emptySet(),
        parentArchived: Boolean = false,
    ): List<PaperSet> = roots.mapNotNull { set ->
        val archived = parentArchived || set.archived
        if (local && archived) return@mapNotNull null
        val papers = set.papers.filter {
            if (local) !it.disabled && it.isLocallyUsable else it.gid.isNotBlank() && it.gid in catalogGids
        }
        val children = forSource(set.children, local, catalogGids, archived)
        if (papers.isEmpty() && children.isEmpty()) null else set.copy(
            archived = archived,
            papers = papers,
            children = children,
            paperCount = papers.size,
            questionCount = papers.sumOf { it.questionCount },
            missingAnswers = papers.sumOf { it.missingAnswers },
        )
    }

    /** 建树，返回顶层套卷；子套卷在 [PaperSet.children] 里。 */
    fun roots(sets: List<PaperSet>, includeArchived: Boolean = false): List<PaperSet> {
        if (sets.isEmpty()) return emptyList()
        val byId = sets.filter { it.id > 0L }.associateBy { it.id }
        val childrenOf = HashMap<Long, MutableList<PaperSet>>()
        val topLevel = ArrayList<PaperSet>()
        sets.forEach { set ->
            val parent = set.parentId
                .takeIf { it > 0L && it != set.id }
                ?.let { byId[it] }
            if (parent != null && !wouldCycle(set, byId)) {
                childrenOf.getOrPut(parent.id) { ArrayList() }.add(set)
            } else {
                topLevel.add(set)
            }
        }
        return attach(topLevel, childrenOf, includeArchived)
    }

    private fun attach(
        sets: List<PaperSet>,
        childrenOf: Map<Long, List<PaperSet>>,
        includeArchived: Boolean,
    ): List<PaperSet> = sets
        .filter { includeArchived || !it.archived }
        .map { set ->
            set.copy(children = attach(childrenOf[set.id].orEmpty(), childrenOf, includeArchived))
        }

    /** 沿父链往上走：父级会不会绕回自己（脏数据兜底，服务端也会拒绝成环）。 */
    private fun wouldCycle(set: PaperSet, byId: Map<Long, PaperSet>): Boolean {
        val seen = HashSet<Long>()
        seen.add(set.id)
        var cursor = set.parentId
        while (cursor > 0L) {
            if (!seen.add(cursor)) return true
            cursor = byId[cursor]?.parentId ?: 0L
        }
        return false
    }
}
