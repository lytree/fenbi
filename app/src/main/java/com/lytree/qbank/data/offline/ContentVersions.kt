package com.lytree.qbank.data.offline

/**
 * 内容版本比较，口径对齐 `tools/contracts/offline.mjs`：
 *
 * 1. `contentRev > 0` 时以它为准；
 * 2. 服务端是旧版（rev = 0）时比内容指纹；
 * 3. 指纹缺失时退回 `updatedAt`，并且**不能**把「双方都是 0」当成没有更新。
 */
data class ContentVersion(
    val contentRev: Int = 0,
    val rev: Int = 0,
    val updatedAt: Long = 0L,
    val contentHash: String = "",
)

fun compareContentVersions(remote: ContentVersion, local: ContentVersion): Int {
    val remoteRev = remote.contentRev
    val localRev = local.contentRev
    if (remoteRev > 0 || localRev > 0) {
        if (remoteRev != localRev) return if (remoteRev > localRev) 1 else -1
    }
    val remoteHash = remote.contentHash.lowercase()
    val localHash = local.contentHash.lowercase()
    if (remoteHash.isNotEmpty() && localHash.isNotEmpty() && remoteHash != localHash) {
        return if (remoteHash > localHash) 1 else -1
    }
    if (remote.updatedAt != local.updatedAt) {
        return if (remote.updatedAt > local.updatedAt) 1 else -1
    }
    return 0
}

/** 远端是否有可下载的新内容；旧服务端缺字段时用指纹/时间兜底。 */
fun hasContentUpdate(remote: ContentVersion, local: ContentVersion?): Boolean {
    if (local == null) return true
    val remoteRev = remote.contentRev
    val localRev = local.contentRev
    if (remoteRev > 0 && remoteRev != localRev) return remoteRev > localRev
    val remoteHash = remote.contentHash.lowercase()
    val localHash = local.contentHash.lowercase()
    if (remoteHash.isNotEmpty() && localHash.isNotEmpty()) return remoteHash != localHash
    return remote.updatedAt > local.updatedAt
}

/**
 * 展开下载范围时用的去重：保持调用顺序，跳过空 gid 与重复项。
 */
fun distinctPaperGids(gids: Collection<String>): List<String> =
    LinkedHashSet(gids.map { it.trim() }.filter { it.isNotEmpty() }).toList()
