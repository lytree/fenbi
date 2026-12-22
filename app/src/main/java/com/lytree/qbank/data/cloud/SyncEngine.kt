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

    private val pushable = listOf(
        "record", "record_answer", "record_item", "draft_answer",
        "review_event", "review_preference", "record_tombstone",
    )

    suspend fun sync(session: CloudSync.Session): Report {
        db.ensureSyncSchema()
        // 收藏 / 笔记已改为纯本地，清掉旧版本可能留下的待上行记录
        db.purgePendingChanges(listOf("note", "favorite"))
        val errors = ArrayList<String>()
        val pushResult = pushPending(session, errors)
        val pullResult = pullChanges(session, errors)
        return Report(
            pushed = pushResult.first,
            pulled = pullResult,
            conflicts = pushResult.second,
            cursor = db.syncState(KEY_CURSOR)?.toLongOrNull() ?: 0L,
            errors = errors,
        )
    }

    // ---------------------------------------------------------------- 上行

    private suspend fun pushPending(
        session: CloudSync.Session,
        errors: MutableList<String>,
    ): Pair<Int, Int> {
        var pushed = 0
        var conflicts = 0
        var guard = 0
        while (guard++ < 100) {
            val pending = db.pendingChanges(200, pushable)
            if (pending.isEmpty()) break
            // 同一实体同一 gid 只上行最后一次；记录逐题再按本地记录 id 区分
            val groups = pending.groupBy {
                Triple(it.entity, it.gid, if (it.entity == "record_answer") it.localId else 0L)
            }
            val items = JSONArray()
            val groupList = ArrayList<List<SyncChange>>()
            groups.values.forEach { group ->
                if (group.isEmpty()) return@forEach
                val change = group.last()
                val item = buildItem(change)
                if (item == null) {
                    db.markChangesPushed(group.map { it.id })
                    errors.add("${change.entity} ${change.gid}：本地数据缺失，已跳过")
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
            outcomes.forEachIndexed { index, outcome ->
                val group = groupList.getOrNull(index) ?: return@forEachIndexed
                val change = group.last()
                when (outcome.status) {
                    "applied", "merged" -> {
                        db.markChangesPushed(group.map { it.id })
                        db.setSyncRev(change.entity, change.gid, outcome.rev)
                        if (change.entity == "record") {
                            val serverGid = outcome.value?.optString("recordGid").orEmpty()
                            if (serverGid.isNotBlank() && serverGid != change.gid) {
                                db.remapRecordGid(change.localId, serverGid)
                            }
                        }
                        pushed++
                    }
                    "conflict" -> {
                        if (change.entity == "draft_answer") {
                            // 跨设备同题草稿冲突：本机是用户刚输入的内容，不能静默丢。
                            // 采用服务端 rev 作为新基线、保留 dirty，下次同步用本机值覆盖；
                            // 本机/云端内容都由服务端 drafts[] 可查，设置页会显示冲突条数。
                            db.setSyncRev(change.entity, change.gid, outcome.serverRev)
                            errors.add("草稿 ${change.gid}：云端版本较新，已保留本机，将在下次同步覆盖")
                        } else {
                            // 记录/答案冲突立即合并服务端成绩；不能只记 rev 后把本地变更标记完成。
                            if (change.entity == "record_answer") {
                                outcome.serverPayload?.let { applyRemote(cloudChange(change, it, outcome.serverRev)) }
                            } else if (change.entity == "record") {
                                outcome.serverPayload?.let { applyRemote(cloudChange(change, it, outcome.serverRev)) }
                            }
                            // 内容实体冲突仍以服务端为准，避免误覆盖其他设备的结构化编辑。
                            db.markChangesPushed(group.map { it.id })
                            db.setSyncRev(change.entity, change.gid, outcome.serverRev)
                        }
                        conflicts++
                    }
                    else -> {
                        db.markChangesPushed(group.map { it.id })
                        val message = outcome.error?.optString("message").orEmpty()
                        errors.add("${change.entity} ${change.gid}：${message.ifBlank { outcome.status }}")
                    }
                }
            }
        }
        return pushed to conflicts
    }

    private fun buildItem(change: SyncChange): JSONObject? {
        val item = JSONObject()
            .put("entity", change.entity)
            .put("gid", change.gid)
            .put("op", change.op)
            .put("baseRev", db.syncRevOf(change.entity, change.gid))
            .put("clientUpdatedAt", change.updatedAt)
        val payload = when (change.entity) {
            "record" -> recordPayload(change.localId) ?: return null
            "record_answer" -> answerPayload(change) ?: return null
            "record_item" -> db.recordItemJson(change.localId, change.refId) ?: return null
            "draft_answer" -> draftPayload(change) ?: return null
            "review_event" -> db.reviewEventJson(change.localId) ?: return null
            "review_preference" -> JSONObject().put("value", db.reviewPreference(change.gid))
            "record_tombstone" -> db.tombstoneJson(change.gid) ?: return null
            else -> return null
        }
        return item.put("payload", payload)
    }

    /** 草稿按“记录 + 题目”上行；answer 保持结构化 envelope，不做长文截断。 */
    private fun draftPayload(change: SyncChange): JSONObject? {
        val recordGid = db.gidOf("record", change.localId) ?: return null
        val questionGid = db.gidOf("question", change.refId) ?: return null
        if (recordGid.isBlank() || questionGid.isBlank()) return null
        val row = db.loadDraftAnswers(change.localId).firstOrNull { it.questionId == change.refId } ?: return null
        val answer = runCatching { JSONObject(row.answerJson) }.getOrElse {
            JSONObject().put("value", row.answerJson)
        }
        return JSONObject()
            .put("recordGid", recordGid)
            .put("questionGid", questionGid)
            .put("answer", answer)
            .put("marked", row.marked)
            .put("spentSec", row.spentSec)
            .put("dirty", row.dirty)
            .put("localUpdatedAt", row.clientUpdatedAt)
            .put("deviceId", deviceId)
    }

    internal fun recordPayload(localId: Long): JSONObject? {
        val record = db.recordById(localId) ?: return null
        val paperGid = if (record.paperId > 0) db.gidOf("paper", record.paperId).orEmpty() else ""
        val marked = JSONArray()
        record.marked.forEach { qid -> db.gidOf("question", qid)?.let { marked.put(it) } }
        val header = db.sessionHeader(localId)
        return JSONObject()
            .put("clientSessionId", header?.clientSessionId.orEmpty())
            .put("sessionMode", header?.sessionMode.orEmpty().ifBlank { record.mode })
            .put("sourceType", header?.sourceType.orEmpty().ifBlank { "paper" })
            .put("sourceKey", header?.sourceKey.orEmpty())
            .put("preset", header?.preset.orEmpty())
            .put("gradingStatus", header?.gradingStatus.orEmpty().ifBlank { "not_required" })
            .put("paperKindSnapshot", header?.paperKindSnapshot.orEmpty())
            .put("profileSnapshot", header?.profileSnapshot.orEmpty())
            .put("settingsJson", header?.settingsJson.orEmpty().ifBlank { "{}" })
            .put("selectionJson", header?.selectionJson.orEmpty().ifBlank { "{}" })
            .put("contentFingerprint", header?.contentFingerprint.orEmpty())
            .put("lastPosition", header?.lastPosition ?: 0)
            .put("lastSavedAt", header?.lastSavedAt ?: 0)
            .put("gradingVersion", record.gradingVersion)
            .put("gradingSource", record.gradingSource)
            .put("gradedAt", record.gradedAt)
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

    private fun answerPayload(change: SyncChange): JSONObject? {
        val record = db.getRecord(change.localId) ?: return null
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
            .put("questionSnapshot", db.questionSnapshot(result.question))
            .put("userAnswer", result.userAnswer)
            .put("earned", result.effectiveEarned)
            .put("full", result.full)
            .put("correct", result.correct)
            .put("partial", result.partial)
            .put("pending", result.pending)
            .put("pendingReview", result.pendingReview)
            .put("reviewStatus", result.reviewStatus.orEmpty())
            .put("gradingVersion", result.gradingVersion)
            .put("gradingSource", result.gradingSource)
            .put("gradedAt", result.gradedAt)
            .put("comment", result.comment)
            .put("rev", result.answerRev)
        result.selfEarned?.let { payload.put("selfEarned", it) }
        result.rubricScoresJson?.let { payload.put("rubricScoresJson", it) }
        result.aiSuggestionJson?.let { payload.put("aiSuggestionJson", it) }
        result.answerState?.let { payload.put("answerStateJson", it.toEnvelopeJson()) }
        return payload
    }

    // ---------------------------------------------------------------- 下拉

    private suspend fun pullChanges(session: CloudSync.Session, errors: MutableList<String>): Int {
        var cursor = db.syncState(KEY_CURSOR)?.toLongOrNull() ?: 0L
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
                if (applyRemote(change)) pulled++
                db.setSyncRev(change.entity, change.gid, change.rev)
            }
            // 整页处理完再推进游标。中途写库失败时，下次仍能从上一页的边界重新拉取。
            cursor = page.nextCursor
            db.setSyncState(KEY_CURSOR, cursor.toString())
            more = page.hasMore
        } while (more)
        if (pulled > 0 || cursor > 0) {
            db.setSyncState(KEY_LAST_SYNC, System.currentTimeMillis().toString())
        }
        return pulled
    }

    private fun cloudChange(
        local: SyncChange,
        payload: JSONObject,
        rev: Int,
    ): CloudSync.Change = CloudSync.Change(
        seq = 0L,
        entity = local.entity,
        gid = local.gid,
        op = local.op,
        rev = rev,
        updatedAt = local.updatedAt,
        payload = payload,
    )

    internal fun applyRemote(change: CloudSync.Change): Boolean {
        if (change.op == "delete" && (change.entity == "paper" || change.entity == "set")) {
            return db.applyRemoteContentDeletion(change.entity, change.gid)
        }
        val payload = change.payload ?: return false
        return when (change.entity) {
            "record" -> db.applyRemoteRecord(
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
                marked = markedToLocal(payload.opt("markedJson")),
                clientSessionId = payload.optString("clientSessionId"),
                sessionMode = payload.optString("sessionMode"),
                sourceType = payload.optString("sourceType"),
                preset = payload.optString("preset"),
                gradingStatus = payload.optString("gradingStatus"),
                paperKindSnapshot = payload.optString("paperKindSnapshot"),
                profileSnapshot = payload.optString("profileSnapshot"),
                contentFingerprint = payload.optString("contentFingerprint"),
                settingsJson = payload.optJsonText("settingsJson") ?: "{}",
                selectionJson = payload.optJsonText("selectionJson") ?: "{}",
                lastPosition = payload.optInt("lastPosition"),
                lastSavedAt = payload.optLong("lastSavedAt"),
                rev = change.rev,
                gradingVersion = payload.optString("gradingVersion"),
                gradingSource = payload.optString("gradingSource"),
                gradedAt = payload.optLong("gradedAt"),
            )
            "record_answer" -> {
                val recordGid = payload.optString("recordGid")
                // change.gid 是 recordGid:questionGid；绝不能拿复合 ID 查题目映射。
                val questionGid = remoteQuestionGid(change.gid, payload.optString("questionGid"))
                if (recordGid.isBlank() || questionGid.isBlank()) false else db.applyRemoteRecordAnswer(
                    snapshot = payload.optJSONObject("questionSnapshot")?.let { CloudSync.toQuestion(it) },
                    recordGid = recordGid,
                    questionGid = questionGid,
                    userAnswer = payload.optString("userAnswer"),
                    earned = payload.optDouble("earned", 0.0),
                    full = payload.optDouble("full", 0.0),
                    correct = payload.optBoolean("correct"),
                    partial = payload.optBoolean("partial"),
                    pending = payload.optBoolean("pending"),
                    pendingReview = payload.optBoolean("pendingReview"),
                    reviewStatus = payload.optString("reviewStatus"),
                    selfEarned = payload.optDoubleOrNull("selfEarned"),
                    rubricScoresJson = payload.optJsonText("rubricScoresJson"),
                    aiSuggestionJson = payload.optJsonText("aiSuggestionJson"),
                    answerStateJson = payload.optJsonText("answerStateJson"),
                    updatedAt = payload.optLong("updatedAt", change.updatedAt),
                    rev = payload.optInt("rev", change.rev).takeIf { it > 0 } ?: change.rev,
                    position = payload.optInt("position", -1),
                    gradingVersion = payload.optString("gradingVersion"),
                    gradingSource = payload.optString("gradingSource"),
                    gradedAt = payload.optLong("gradedAt"),
                    comment = payload.optString("comment"),
                    selfEarnedProvided = payload.has("selfEarned"),
                )
            }
            "record_item" -> {
                val recordGid = payload.optString("recordGid")
                val questionGid = payload.optString("questionGid")
                if (recordGid.isBlank() || questionGid.isBlank()) false else db.applyRemoteRecordItem(
                    snapshot = payload.optJSONObject("questionSnapshot")?.let { CloudSync.toQuestion(it) },
                    recordGid = recordGid,
                    questionGid = questionGid,
                    position = payload.optInt("position"),
                    sourcePaperGid = payload.optString("sourcePaperGid"),
                    sourcePaperName = payload.optString("sourcePaperNameSnapshot"),
                    sourceSubject = payload.optString("sourceSubjectSnapshot"),
                    sourceProfile = payload.optString("sourceProfileSnapshot"),
                    sourcePaperKind = payload.optString("sourcePaperKindSnapshot"),
                )
            }
            "draft_answer" -> {
                val recordGid = payload.optString("recordGid")
                val questionGid = payload.optString("questionGid")
                if (recordGid.isBlank() || questionGid.isBlank()) false else db.applyRemoteDraftAnswer(
                    recordGid = recordGid,
                    questionGid = questionGid,
                    answerJson = payload.optJsonText("answerJson") ?: "{}",
                    marked = payload.optBoolean("marked"),
                    spentSec = payload.optInt("spentSec"),
                    rev = payload.optInt("rev"),
                    updatedAt = payload.optLong("updatedAt", change.updatedAt),
                )
            }
            "review_event" -> db.applyRemoteReviewEvent(
                eventId = payload.optString("eventId", change.gid),
                dedupeKey = payload.optString("dedupeKey", change.gid),
                eventType = payload.optString("eventType"),
                outcome = payload.optString("outcome"),
                recordGid = payload.optString("recordGid"),
                questionGid = payload.optString("questionGid"),
                recordAnswerRev = payload.optInt("recordAnswerRev"),
                occurredAt = payload.optLong("occurredAt"),
                accountSeq = payload.optLong("accountSeq"),
                payloadJson = payload.optJsonText("payload") ?: "{}",
            )
            "review_preference" -> db.applyRemoteReviewPreference(
                key = change.gid,
                value = payload.optJsonText("value") ?: payload.optString("value"),
            )
            "record_tombstone" -> db.applyRemoteRecordTombstone(change.gid)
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
                sourceKind = payload.optStringOrNull("sourceKind"),
                examYear = payload.optStringOrNull("examYear"),
                examRegion = payload.optStringOrNull("examRegion"),
            )
            "set" -> db.applyRemoteSet(
                gid = change.gid,
                title = payload.optStringOrNull("title"),
                archived = payload.optBooleanOrNull("archived"),
                parentGid = payload.optStringOrNull("parentGid"),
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

    companion object {
        const val KEY_CURSOR = "changeCursor"
        const val KEY_LAST_SYNC = "lastSyncAt"

        /** record_answer 的 change.gid 是 `recordGid:questionGid`，题目以 payload 为准。 */
        internal fun remoteQuestionGid(changeGid: String, payloadQuestionGid: String): String =
            payloadQuestionGid.trim().ifBlank {
                changeGid.substringAfter(':', "").trim()
            }
    }
}
