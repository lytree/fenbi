package com.lytree.qbank.data.offline

import com.lytree.qbank.data.model.PaperKind
import com.lytree.qbank.data.model.PaperProfile

/** 服务端目录里的一卷：只有元数据与版本，不含题目正文。 */
data class CatalogPaper(
    val gid: String,
    val setGid: String,
    val name: String,
    val description: String = "",
    val durationMin: Int = 0,
    val profile: PaperProfile = PaperProfile.GENERAL,
    val configJson: String = "{}",
    val sourceKind: PaperKind = PaperKind.OTHER,
    val examYear: String = "",
    val examRegion: String = "",
    val rev: Int = 0,
    val contentRev: Int = 0,
    val updatedAt: Long = 0L,
    val contentHash: String = "",
    val questionCount: Int = 0,
    val missingAnswers: Int = 0,
    val subjectiveCount: Int? = null,
)

/** 服务端目录里的一个组（导入标题）。 */
data class CatalogSet(
    val gid: String,
    val title: String,
    val source: String = "",
    val archived: Boolean = false,
    /** 父套卷 gid；空串 = 顶层。套卷可以任意层级嵌套 */
    val parentGid: String = "",
    /** 服务端列表里的位次：网页编辑器拖动后写入，App 首页按它排（跨设备一致） */
    val sortOrder: Int = 0,
    val rev: Int = 0,
    val contentRev: Int = 0,
    val updatedAt: Long = 0L,
    val papers: List<CatalogPaper> = emptyList(),
)

/** 按需下载选择范围：单卷 / 整组 / 多选。 */
sealed interface DownloadScope {
    data class Paper(val gid: String) : DownloadScope
    data class Set(val setGid: String) : DownloadScope
    data class Papers(val gids: List<String>) : DownloadScope
}
