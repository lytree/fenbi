package com.lytree.qbank.data.model

/**
 * 会话固化题集的一条：开考时把动态题集（错题/收藏/到期复习/范围）落成不可变计划，
 * 之后原卷改题、停用题或重新随机都不影响这场会话的历史。
 */
data class SessionItem(
    val id: Long = 0L,
    val recordId: Long = 0L,
    /** 0 起算的会话位置；报告与续做都按它排序，不再用原卷位置。 */
    val position: Int = 0,
    val questionId: Long = 0L,
    val sourcePaperId: Long = 0L,
    val sourceKind: String = "other",
    val paperKindSnapshot: String = "",
    val profileSnapshot: String = "",
    val materialGroup: String = "",
    val pinnedRight: Boolean = true,
    val createdAt: Long = 0L,
)

/** 创建会话时提交的题目规格；[questionId] 重复时只保留第一次出现的顺序。 */
data class SessionItemSpec(
    val questionId: Long,
    val sourcePaperId: Long = 0L,
    val sourceKind: String = "other",
    val paperKindSnapshot: String = "",
    val profileSnapshot: String = "",
    val materialGroup: String = "",
    val pinnedRight: Boolean = true,
)

/** 会话头（records 表 v21 新列），与旧记录字段分开读取，避免影响旧列表查询。 */
data class SessionHeader(
    val recordId: Long,
    val clientSessionId: String,
    val sessionMode: String,
    val sourceType: String,
    val sourceKey: String,
    val preset: String,
    val settingsJson: String,
    val gradingStatus: String,
    val selectionJson: String,
    val paperKindSnapshot: String,
    val profileSnapshot: String,
    val contentFingerprint: String,
    val lastPosition: Int,
    val lastSavedAt: Long,
    val syncRev: Long,
)
