package com.lytree.qbank.data.cloud

import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.db.PrivateQuestionEvidence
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
    private val pushTransport: suspend (CloudSync.Session, JSONArray, String, String) -> List<CloudSync.PushOutcome> =
        { session, items, key, device -> CloudSync.push(session, items, key, device) },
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

    suspend fun sync(session: CloudSync.Session, pushOnly: Boolean = false): Report {
        db.ensureSyncSchema()
        // 收藏 / 笔记已改为纯本地，清掉旧版本可能留下的待上行记录
        db.purgePendingChanges(listOf("note", "favorite"))
        val errors = ArrayList<String>()
        db.prepareRecordSyncQueue()
        val pushResult = pushPending(session, errors)
        val pullResult = if (pushOnly || errors.isNotEmpty()) 0 else pullChanges(session, errors)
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
            // The server requires the parent record before any item, draft or answer.
            // Separate requests also allow a merged parent gid to be applied before building children.
            val parents = db.pendingChanges(200, listOf("record"))
            val pending = parents.ifEmpty { db.pendingChanges(200, pushable.filter { it != "record" }) }
            if (pending.isEmpty()) break
            val groups = pending.groupBy {
                Triple(it.entity, it.localId, if (it.entity in listOf("record_answer", "record_item", "draft_answer")) it.refId else 0L)
                    .let { key -> if (it.entity in listOf("record", "record_answer", "record_item", "draft_answer")) key
                    else Triple(it.entity + ":" + it.gid, it.localId, 0L) }
            }
            val items = JSONArray()
            val groupList = ArrayList<List<SyncChange>>()
            val revKeys = ArrayList<String>()
            val provenanceChecks=HashMap<Long,Boolean>()
            groups.values.forEach { group ->
                val change = group.last()
                if(change.entity in listOf("record","record_item","record_answer","draft_answer") &&
                    !provenanceChecks.getOrPut(change.localId){db.privateEvidenceOwned(change.localId,PrivateQuestionEvidence.Owner.of(session))}) {
                    errors.add("权威题面所属中心或账号不匹配，保留本机记录")
                    return@forEach
                }
                val item = buildItem(change)
                if (item == null) {
                    // A deleted record or closed draft has no payload; its tombstone/answer is a separate change.
                    if (change.entity in listOf("record", "record_answer", "record_item") &&
                        db.recordById(change.localId) != null) {
                        errors.add("${change.entity} ${change.gid}: 本地载荷缺失，保留待同步")
                    } else {
                        db.markChangesPushed(group.map { it.id })
                    }
                    return@forEach
                }
                items.put(item)
                groupList.add(group)
                revKeys.add(revisionKey(change, item.getJSONObject("payload")))
            }
            if (items.length() == 0) { if (errors.isNotEmpty()) break else continue }
            val outcomes = try {
                pushTransport(session, items, UUID.randomUUID().toString(), deviceId)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                errors.add("上行失败： ${e.message ?: e.javaClass.simpleName}")
                break
            }
            val results = outcomes.associateBy { it.index }
            var retry = false
            groupList.forEachIndexed { index, group ->
                val change = group.last()
                val key = revKeys[index]
                val outcome = results[index]
                when (outcome?.status) {
                    "applied", "merged" -> {
                        val sent=items.getJSONObject(index).getJSONObject("payload")
                        if(change.entity=="record_item" && sent.optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION) {
                            val owner=PrivateQuestionEvidence.Owner.of(session)
                            if(owner==null || !db.acknowledgePrivateEvidence(change.localId,change.refId,owner,outcome.value)) {
                                errors.add("中心未确认权威题面来源/版本；保留待同步")
                                return@forEachIndexed
                            }
                        }
                        if(change.entity=="record" && runCatching{JSONObject(sent.optString("selectionJson")).optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION}.getOrDefault(false)) {
                            val returned=outcome.value?.optString("recordGid").orEmpty()
                            if(returned.isNotBlank()&&returned!=change.gid) {
                                errors.add("权威答卷标识不匹配，保留本机记录")
                                return@forEachIndexed
                            }
                        }
                        if(change.entity == "record_answer") db.acknowledgeRecordAnswer(change.localId,change.refId,items.getJSONObject(index).getJSONObject("payload").optInt("rev"))
                        db.markChangesPushed(group.map { it.id })
                        db.setSyncRev(change.entity, key, outcome.rev)
                        if (change.entity == "record") {
                            val serverGid = outcome.value?.optString("recordGid").orEmpty()
                            if (serverGid.isNotBlank() && serverGid != change.gid) {
                                db.remapRecordGid(change.localId, serverGid)
                                db.setSyncRev("record", serverGid, outcome.rev)
                            }
                        }
                        pushed++
                    }
                    "conflict" -> {
                        conflicts++

                        val server = outcome.serverPayload
                        val local = items.getJSONObject(index).getJSONObject("payload")
                        if(change.entity=="record_item" && local.optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION) {
                            errors.add("权威题面冲突，保留下载版本与本机答卷；不降级旧协议")
                        } else if (change.entity == "record" && server != null &&
                            local.optString("clientSessionId").isNotBlank() &&
                            local.optString("clientSessionId") == server.optString("clientSessionId") &&
                            local.optString("status") == "done" && server.optString("status") == "ongoing") {
                            // A response may have been lost while posting the ongoing header. Keep the submitted version.
                            db.setSyncRev(change.entity, key, outcome.serverRev)
                            retry = true
                        } else if (outcome.serverRev == 0 && server == null) {
                            // A stale legacy base revision must not silently discard an uncreated row.
                            db.setSyncRev(change.entity, key, outcome.serverRev)
                            retry = true
                        } else if (change.entity == "record_answer" && server != null &&
                            server.optString("userAnswer") == local.optString("userAnswer")) {
                            // Same text does not authorize overwriting conflicting human scores or reports.
                            if(applyRemote(cloudChange(change, server, outcome.serverRev))) {
                                db.setSyncRev(change.entity,key,outcome.serverRev)
                                db.markChangesPushed(group.map { it.id })
                            } else errors.add("record_answer $key: 评分修订冲突，已保留原基准，请人工核对")
                        } else if (change.entity == "record" && server != null &&
                            local.optString("clientSessionId") == server.optString("clientSessionId") &&
                            local.optString("status") == server.optString("status") &&
                            local.optLong("submittedAt") == server.optLong("submittedAt")) {
                            if(applyRemote(cloudChange(change,server,outcome.serverRev))) {
                                db.setSyncRev(change.entity,key,outcome.serverRev)
                                db.markChangesPushed(group.map { it.id })
                            } else errors.add("record $key: 评分修订冲突，已保留原基准")
                        } else if (change.entity == "record_item" && server != null && server.optInt("position") == local.optInt("position")) {
                            db.setSyncRev(change.entity, key, outcome.serverRev)
                            db.markChangesPushed(group.map { it.id })
                        } else {
                            errors.add("${change.entity} ${change.gid}: 修订冲突，已保留本地记录")
                        }
                    }
                    else -> {
                        // A rejected or 服务端未确认 is not a successful upload.
                        errors.add("${change.entity} ${change.gid}: ${outcome?.error?.optString("message").orEmpty().ifBlank { outcome?.status ?: "服务端未确认" }}")
                    }
                }
            }
            if (errors.isNotEmpty()) break
            if (retry && pushed == 0 && guard >= 2) { errors.add("同步待重试，已保留本地数据"); break }
        }
        return pushed to conflicts
    }

    private fun revisionKey(change: SyncChange, payload: JSONObject): String =
        when (change.entity) {
            "record_answer", "record_item", "draft_answer" ->
                "${payload.optString("recordGid")}:${payload.optString("questionGid")}"
            "record" -> db.gidOf("record", change.localId) ?: change.gid
            else -> change.gid
        }
    private fun buildItem(change: SyncChange): JSONObject? {
        val item = JSONObject()
            .put("entity", change.entity)
            .put("gid", change.gid)
            .put("op", change.op)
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
        val key = revisionKey(change, payload)
        item.put("baseRev", db.syncRevOf(change.entity, key))
        item.put("gid", when (change.entity) {
            "record_answer" -> payload.optString("questionGid")
            "record", "record_item", "draft_answer" -> key
            else -> change.gid
        })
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
        val selection=runCatching{JSONObject(header?.selectionJson?:"{}")}.getOrNull()
        val authoritative=selection?.optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION
        val ids=if(authoritative)selection!!.optJSONArray("questionGids")?:return null else null
        val wireFingerprint=if(authoritative) {
            val selected=ids?:return null
            paperGid+":private-paper:"+(0 until selected.length()).joinToString(","){selected.getString(it)}
        } else header?.contentFingerprint.orEmpty()
        return JSONObject()
            .put("clientSessionId", header?.clientSessionId.orEmpty())
            .put("sessionMode", header?.sessionMode.orEmpty().ifBlank { record.mode })
            .put("sourceType", header?.sourceType.orEmpty().ifBlank { "paper" })
            .put("sourceKey", if(authoritative)"private-paper" else header?.sourceKey.orEmpty())
            .put("preset", header?.preset.orEmpty())
            .put("gradingStatus", header?.gradingStatus.orEmpty().ifBlank { "not_required" })
            .put("paperKindSnapshot", header?.paperKindSnapshot.orEmpty())
            .put("profileSnapshot", header?.profileSnapshot.orEmpty())
            .put("settingsJson", header?.settingsJson.orEmpty().ifBlank { "{}" })
            .put("selectionJson", header?.selectionJson.orEmpty().ifBlank { "{}" })
            .put("contentFingerprint", wireFingerprint)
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
            .put("scope", if(authoritative)"paper" else record.scope)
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
                val accepted=applyRemote(change)
                if(accepted) pulled++
                if(accepted || change.entity !in setOf("record","record_answer")) {
                    // Never regress a transport base when replaying stale changes.
                    if(change.rev > db.syncRevOf(change.entity,change.gid)) db.setSyncRev(change.entity,change.gid,change.rev)
                } else errors.add("${change.entity} ${change.gid}: 本机修订未覆盖，请人工核对")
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
                scope = if(payload.optString("scope")=="paper"&&payload.optString("sourceKey")=="private-paper" &&
                    runCatching { JSONObject(payload.optJsonText("selectionJson")?:"{}").optInt("privateSnapshotVersion")==PrivateQuestionEvidence.VERSION }.getOrDefault(false))
                    "private-paper" else payload.optString("scope"),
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
