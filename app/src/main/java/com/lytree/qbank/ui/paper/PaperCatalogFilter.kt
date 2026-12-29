package com.lytree.qbank.ui.paper

import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.model.Paper

internal enum class CatalogType(val label: String) {
    ALL("全部题型"), OBJECTIVE("客观题"), SUBJECTIVE("主观题"), MIXED("混合题型")
}

internal fun catalogType(total: Int, subjective: Int?): CatalogType? = when {
    total <= 0 || subjective == null || subjective !in 0..total -> null
    subjective == 0 -> CatalogType.OBJECTIVE
    subjective == total -> CatalogType.SUBJECTIVE
    else -> CatalogType.MIXED
}

internal fun filterPaperCatalog(
    roots: List<PaperSet>,
    query: String,
    matchesStatus: (Paper) -> Boolean,
): List<PaperSet> {
    fun matching(set: PaperSet, parentMatch: Boolean): PaperSet? {
        val includeAll = parentMatch || set.title.contains(query, ignoreCase = true)
        val children = set.children.mapNotNull { matching(it, includeAll) }
        val papers = set.papers.filter {
            (includeAll || it.name.contains(query, ignoreCase = true)) && matchesStatus(it)
        }
        if (children.isEmpty() && papers.isEmpty()) return null
        return set.copy(papers = papers, children = children)
    }
    return roots.mapNotNull { matching(it, false) }
}
