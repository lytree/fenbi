package com.lytree.qbank.data.offline

/**
 * 按卷排队的离线下载任务（`download_tasks` 一行）。
 *
 * 队列以「卷」为最小单位：单卷、整组、多选最终都展开成若干条 `scope_type = paper`，
 * 同一份卷在任意入口被重复选择时按 `scope_gid` 去重，不会并发下载两次。
 */
data class DownloadTask(
    val id: Long = 0L,
    val scopeType: String = SCOPE_PAPER,
    val scopeGid: String = "",
    val paperGid: String = "",
    val state: String = STATE_QUEUED,
    val progress: Float = 0f,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val errorCode: String = "",
    val errorMessage: String = "",
    val attempts: Int = 0,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
) {
    val active: Boolean
        get() = state in ACTIVE_STATES

    val terminal: Boolean
        get() = state in TERMINAL_STATES

    companion object {
        const val SCOPE_PAPER = "paper"

        const val STATE_QUEUED = "queued"
        const val STATE_DOWNLOADING = "downloading"
        const val STATE_VERIFYING = "verifying"
        const val STATE_INSTALLING = "installing"
        const val STATE_DOWNLOADED = "downloaded"
        const val STATE_FAILED = "failed"
        const val STATE_CANCELLED = "cancelled"

        val ACTIVE_STATES = setOf(STATE_QUEUED, STATE_DOWNLOADING, STATE_VERIFYING, STATE_INSTALLING)
        val RESUMABLE_STATES = setOf(STATE_DOWNLOADING, STATE_VERIFYING, STATE_INSTALLING)
        val TERMINAL_STATES = setOf(STATE_DOWNLOADED, STATE_FAILED, STATE_CANCELLED)
    }
}
