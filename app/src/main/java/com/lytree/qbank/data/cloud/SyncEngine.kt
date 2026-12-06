package com.lytree.qbank.data.cloud

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.SyncChange
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * 端上同步引擎（docs/20 P4）。
 *
 * 只上行作答记录与逐题结果。收藏、笔记按需求只保存在安卓本地；
 * 题库内容仍以 Web 编辑 / 手机下载为准，内容类变更留在 change_log 里，
 * 等拿到稳定的服务端 rev 后再接内容双向同步。
 */
class SyncEngine(
    private val db: QBankDb,
    private val deviceId: String = "",
) {
    data class Report(
        val pushed: Int,
        val pulled: Int,
        val conflicts: Int,
        val cursor: Long,
        val errors: List<String>,
    )

    private val pushable = listOf("record", "record_answer")

    suspend fun sync(session: CloudSync.Session): Report {
        db.ensureSyncSchema()
        val accountId = session.accountId.trim()
        if (accountId.isBlank()) {
            return Report(0, 0, 0, 0, listOf("账号资料尚未加载，请重新登录后再同步"))
        }
        // 收藏 / 笔记已改为纯本地，清掉旧版本可能留下的待上行记录
        db.purgePendingChanges(listOf("note", "favorite"))
        val errors = ArrayList<String>()
        val pushResult = pushPending(session, accountId, errors)
        val pullResult = pullChanges(session, accountId, errors)
        return Report(
            pushed = pushResult.first,
            pulled = pullResult,
            conflicts = pushResult.second,
            cursor = db.syncState(cursorKey(accountId))?.toLongOrNull() ?: 0L,
            errors = errors,
        )
    }

    private fun cursorKey(accountId: String) = "$KEY_CURSOR:$accountId"
    private fun lastSyncKey(accountId: String) = "$KEY_LAST_SYNC:$accountId"

    // ---------------------------------------------------------------- 上行

    private suspend fun pushPending(
        session: CloudSync.Session,
        accountId: String,
        errors: MutableList<String>,
    ): Pair<Int, Int> {
        var pushed = 0
        var conflicts = 0
        var guard = 0
        while (guard++ < 100) {
            val pending = db.pendingChanges(200, pushable, accountId)
            if (pending.isEmpty()) break
            // 同一实体同一 gid 只上行最后一次；记录逐题再按本地记录 id 区分
            val groups = pending.groupBy {
                Triple(it.entity, it.gid, if (it.entity == "record_answer") it.localId else 0L)
            }
            val items = JSONArray()
            val groupList = ArrayList<List<SyncChange>>()
            var hasUnresolved = false
            groups.values.forEach { group ->
                if (group.isEmpty()) return@forEach
                val change = group.last()
                val item = buildItem(accountId, change)
                if (item == null) {
                    // 不能标记 pushed：记录/题目映射补齐后还要重试，也不能让后续游标掩盖它。
                    hasUnresolved = true
                    errors.add("${change.entity} ${change.gid}：本地数据缺失，已保留待同步")
                    return@forEach
                }
                items.put(item)
                groupList.add(group)
            }
            if (items.length() == 0) break

            val outcomes = try {
                CloudSync.push(session, items, UUID.randomUUID().toString(), deviceId)
            } catch (e: Exception) {
                errors.add("上行失败：${e.message ?: e.javaClass.simpleName}")
                break
            }
            var needsRetry = hasUnresolved || outcomes.size < groupList.size
            outcomes.forEachIndexed { index, outcome ->
                val group = groupList.getOrNull(index) ?: return@forEachIndexed
                val change = group.last()
                when (outcome.status) {
                    "applied", "merged" -> {
                        db.markChangesPushed(group.map { it.id })
                        db.setSyncRev(accountId, change.entity, change.gid, outcome.rev)
                        pushed++
                    }
                    "conflict" -> {
                        // 冲突不阻塞后续：以服务端 rev 为准，下一次拉取会把内容覆盖回来
                        db.markChangesPushed(group.map { it.id })
                        db.setSyncRev(accountId, change.entity, change.gid, outcome.serverRev)
                        conflicts++
                    }
                    else -> {
                        // 失败项保持 pushed=0，下次同步继续重试，绝不能当成已推送。
                        needsRetry = true
                        val message = outcome.error?.optString("message").orEmpty()
                        errors.add("${change.entity} ${change.gid}：${message.ifBlank { outcome.status }}")
                    }
                }
            }
            if (needsRetry) break
        }
        return pushed to conflicts
    }

    private fun buildItem(accountId: String, change: SyncChange): JSONObject? {
        if (change.accountId != accountId) return null
        val item = JSONObject()
            .put("entity", change.entity)
            .put("gid", change.gid)
            .put("op", change.op)
            .put("baseRev", db.syncRevOf(accountId, change.entity, change.gid))
            .put("clientUpdatedAt", change.updatedAt)
        val payload = when (change.entity) {
            "record" -> recordPayload(accountId, change.localId) ?: return null
            "record_answer" -> answerPayload(accountId, change) ?: return null
            else -> return null
        }
        return item.put("payload", payload)
    }

    private fun recordPayload(accountId: String, localId: Long): JSONObject? {
        val record = db.recordById(localId) ?: return null
        if (record.ownerAccountId != accountId) return null
        val paperGid = if (record.paperId > 0) db.gidOf("paper", record.paperId).orEmpty() else ""
        val marked = JSONArray()
        record.marked.forEach { qid -> db.gidOf("question", qid)?.let { marked.put(it) } }
        return JSONObject()
            .put("paperGid", paperGid)
            .put("paperName", db.paperName(record.paperId))
            .put("name", record.name)
            .put("mode", record.mode)
            .put("status", record.status)
            .put("scope", record.scope)
            .put("startedAt", record.startedAt)
            .put("submittedAt", record.submittedAt)
            .put("durationSec", record.durationSec)
            .put("score", record.score)
            .put("fullScore", record.fullScore)
            .put("correctRate", if (record.totalCount > 0) {
                record.correctCount.toDouble() / record.totalCount
            } else {
                0.0
            })
            .put("marked", marked)
    }

    private fun answerPayload(accountId: String, change: SyncChange): JSONObject? {
        val record = db.getRecord(change.localId) ?: return null
        if (record.ownerAccountId != accountId) return null
        val index = record.results.indexOfFirst { it.question.id == change.refId }
        if (index < 0) return null
        val result = record.results[index]
        val questionGid = db.gidOf("question", result.question.id).orEmpty()
        if (questionGid.isBlank()) return null
        val recordGid = db.gidOf("record", change.localId)
            ?: db.ensureGid("record", change.localId)
        val payload = JSONObject()
            .put("recordGid", recordGid)
            .put("questionGid", questionGid)
            .put("position", index)
            .put("userAnswer", result.userAnswer)
            .put("earned", result.effectiveEarned)
            .put("full", result.full)
            .put("correct", result.correct)
            .put("partial", result.partial)
            .put("pending", result.pending)
            .put("pendingReview", result.pendingReview)
            .put("reviewStatus", result.reviewStatus.orEmpty())
        result.selfEarned?.let { payload.put("selfEarned", it) }
        result.rubricScoresJson?.let { payload.put("rubricScoresJson", it) }
        result.aiSuggestionJson?.let { payload.put("aiSuggestionJson", it) }
        result.answerState?.let { payload.put("answerStateJson", it.toEnvelopeJson()) }
        return payload
    }

    // ---------------------------------------------------------------- 下拉

    private suspend fun pullChanges(
        session: CloudSync.Session,
        accountId: String,
        errors: MutableList<String>,
    ): Int {
        val stateCursorKey = cursorKey(accountId)
        var cursor = db.syncState(stateCursorKey)?.toLongOrNull() ?: 0L
        var pulled = 0
        var more: Boolean
        do {
            val page = try {
                CloudSync.changes(session, cursor, 200, expand = true)
            } catch (e: Exception) {
                errors.add("拉取变更失败：${e.message ?: e.javaClass.simpleName}")
                break
            }
            page.changes.forEach { change ->
                if (applyRemote(accountId, change)) pulled++
                db.setSyncRev(accountId, change.entity, change.gid, change.rev)
            }
            cursor = page.nextCursor
            db.setSyncState(stateCursorKey, cursor.toString())
            more = page.hasMore
        } while (more)
        if (pulled > 0 || cursor > 0) {
            db.setSyncState(lastSyncKey(accountId), System.currentTimeMillis().toString())
        }
        return pulled
    }

    private fun applyRemote(accountId: String, change: CloudSync.Change): Boolean {
        val payload = change.payload ?: return false
        return when (change.entity) {
            "record" -> db.applyRemoteRecord(
                accountId = accountId,
                gid = change.gid,
                paperGid = payload.optString("paperGid"),
                paperName = payload.optString("paperName"),
                name = payload.optString("name"),
                mode = payload.optString("mode"),
                status = payload.optString("status"),
                scope = payload.optString("scope"),
                startedAt = payload.optLong("startedAt"),
                submittedAt = payload.optLong("submittedAt"),
                durationSec = payload.optInt("durationSec"),
                score = payload.optDouble("score", 0.0),
                fullScore = payload.optDouble("fullScore", 0.0),
                marked = markedToLocal(
                    if (payload.has("markedJson")) payload.opt("markedJson") else payload.opt("marked")
                ),
                teacherComment = payload.optOptionalString("teacherComment"),
                gradedAt = payload.optOptionalLong("gradedAt"),
                gradedBy = payload.optOptionalString("gradedBy"),
            )
            "record_answer" -> db.applyRemoteRecordAnswer(
                accountId = accountId,
                recordGid = payload.optString("recordGid"),
                questionGid = change.gid,
                userAnswer = payload.optString("userAnswer"),
                earned = payload.optDouble("earned", 0.0),
                full = payload.optDouble("full", 0.0),
                correct = payload.optBoolean("correct"),
                pending = payload.optBoolean("pending"),
                pendingReview = payload.optBoolean("pendingReview"),
                reviewStatus = payload.optString("reviewStatus"),
                selfEarned = payload.optDoubleOrNull("selfEarned"),
                rubricScoresJson = payload.optJsonText("rubricScoresJson"),
                aiSuggestionJson = payload.optJsonText("aiSuggestionJson"),
                answerStateJson = payload.optJsonText("answerStateJson"),
                teacherComment = payload.optOptionalString("teacherComment"),
                updatedAt = payload.optLong("updatedAt", change.updatedAt),
            )
            "question" -> db.applyRemoteQuestion(
                gid = change.gid,
                stem = payload.optStringOrNull("stem"),
                answer = payload.optStringOrNull("answer"),
                analysis = payload.optStringOrNull("analysis"),
                knowledge = payload.optStringOrNull("knowledge"),
                disabled = payload.optBooleanOrNull("disabled"),
                rev = change.rev,
            )
            "paper" -> db.applyRemotePaper(
                gid = change.gid,
                name = payload.optStringOrNull("name"),
                disabled = payload.optBooleanOrNull("disabled"),
                rev = change.rev,
            )
            "set" -> db.applyRemoteSet(
                gid = change.gid,
                title = payload.optStringOrNull("title"),
                archived = payload.optBooleanOrNull("archived"),
                rev = change.rev,
            )
            else -> false
        }
    }

    /** 服务端 marked 用题目 gid；本地 records.marked 存本地题 id。 */
    private fun markedToLocal(raw: Any?): String {
        val gids: List<String> = when (raw) {
            is JSONArray -> (0 until raw.length()).mapNotNull { raw.optString(it).takeIf(String::isNotBlank) }
            is String -> raw.split(",").map { it.trim() }.filter { it.isNotEmpty() }
            else -> emptyList()
        }
        return gids.mapNotNull { gid -> db.questionIdOfGid(gid) ?: gid.toLongOrNull() }
            .joinToString(",")
    }

    private fun JSONObject.optStringOrNull(name: String): String? =
        if (has(name) && !isNull(name)) optString(name) else null

    private fun JSONObject.optBooleanOrNull(name: String): Boolean? =
        if (has(name) && !isNull(name)) optBoolean(name) else null

    private fun JSONObject.optDoubleOrNull(name: String): Double? =
        if (has(name) && !isNull(name)) optDouble(name) else null

    private fun JSONObject.optJsonText(name: String): String? {
        if (!has(name) || isNull(name)) return null
        val value = opt(name) ?: return null
        return if (value is String) value else value.toString()
    }

    /** null = 服务端未提供该字段，本地合并时保留原值；空串表示明确清空。 */
    private fun JSONObject.optOptionalString(name: String): String? =
        if (has(name) && !isNull(name)) optString(name) else null

    private fun JSONObject.optOptionalLong(name: String): Long? =
        if (has(name) && !isNull(name)) optLong(name) else null

    companion object {
        const val KEY_CURSOR = "changeCursor"
        const val KEY_LAST_SYNC = "lastSyncAt"
    }
}
