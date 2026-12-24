package com.lytree.qbank.data.backup

import android.database.Cursor
import android.util.JsonReader
import android.util.JsonToken
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.QBankDb
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** V2 uses the record detail payload and stable question IDs, never SQLite row IDs. */
internal class PortableRecords(private val db: QBankDb) {
    private val engine = SyncEngine(db)
    private val sql get() = db.readableDatabase

    fun write(file: File, beforeRestore: Boolean) {
        file.bufferedWriter().use { out ->
            out.write("""{"schemaVersion":2,"source":"android","beforeRestore":$beforeRestore,"records":[""")
            sql.rawQuery("SELECT id, server_rev FROM active_records ORDER BY id", null).use { cursor ->
                while (cursor.moveToNext()) {
                    if (!cursor.isFirst) out.write(",")
                    out.write(export(cursor.getLong(0)).put("rev", cursor.getInt(1)).toString())
                }
            }
            out.write("]}")
        }
    }

    private fun export(id: Long): JSONObject {
        val record = checkNotNull(engine.recordPayload(id))
        val gid = db.gidOf("record", id) ?: "legacy:android:${record.optLong("startedAt")}:$id"
        val frozen = db.sessionQuestions(id).associateBy { it.id }
        val header = checkNotNull(db.recordById(id))
        if (header.paperId > 0 && record.optString("paperGid").isBlank() && db.getPaper(header.paperId, true) != null) {
            record.put("paperGid", db.ensureGid("paper", header.paperId))
        }
        val gids = mutableMapOf<Long, String>()
        fun questionGid(q: Long) = gids.getOrPut(q) {
            frozen[q]?.gid?.takeIf { it.isNotBlank() } ?: db.gidOf("question", q)
                ?: if (db.getQuestion(q) != null) db.ensureGid("question", q) else "$gid:q:$q"
        }
        fun snapshot(q: Long) = (frozen[q] ?: db.getQuestion(q))?.let { db.questionSnapshot(it) }
        val answered = mutableSetOf<Long>()
        val answers = JSONArray()
        sql.rawQuery("SELECT * FROM record_answers WHERE record_id = ? ORDER BY position, question_id",
            arrayOf(id.toString())).use { c ->
            while (c.moveToNext()) {
                val q = c.getLong(c.getColumnIndexOrThrow("question_id"))
                answered.add(q)
                val answer = JSONObject().put("questionGid", questionGid(q))
                    .put("questionSnapshot", snapshot(q)).put("snapshotVersion", if (q in frozen) 1 else 0)
                c.columnNames.forEachIndexed { i, column ->
                    if (c.isNull(i) || column in setOf("record_id", "question_id", "gid", "server_rev")) return@forEachIndexed
                    val name = when (column) {
                        "answer_json" -> "answerStateJson"
                        "answer_rev" -> "rev"
                        else -> column.replace(snakeCase) { it.value.last().uppercase() }
                    }
                    when {
                        column == "answer_json" -> answer.put(name, portableState(c.getString(i)))
                        column in flags -> answer.put(name, c.getInt(i) != 0)
                        c.getType(i) == Cursor.FIELD_TYPE_INTEGER -> answer.put(name, c.getLong(i))
                        c.getType(i) == Cursor.FIELD_TYPE_FLOAT -> answer.put(name, c.getDouble(i))
                        else -> answer.put(name, c.getString(i))
                    }
                }
                answers.put(answer)
            }
        }
        val items = db.listSessionItems(id).map { item ->
            JSONObject().put("questionGid", questionGid(item.questionId)).put("position", item.position)
                .put("sourcePaperGid", db.gidOf("paper", item.sourcePaperId).orEmpty())
                .put("sourcePaperKindSnapshot", item.paperKindSnapshot)
                .put("sourceProfileSnapshot", item.profileSnapshot)
                .put("sourceKind", item.sourceKind).put("materialGroup", item.materialGroup).put("pinnedRight", item.pinnedRight)
                .apply { if (item.questionId !in answered) put("questionSnapshot", snapshot(item.questionId)) }
        }
        val drafts = db.recordDraftRows(id).map { draft ->
            JSONObject().put("questionGid", questionGid(draft.questionId)).put("answerJson", portableState(draft.answerJson))
                .put("userAnswer", draft.userAnswer).put("marked", draft.marked).put("spentSec", draft.spentSec)
                .put("updatedAt", draft.clientUpdatedAt)
        }
        val inks = db.listInkForRecord(id).map {
            JSONObject().put("kind", it.kind).put("questionGid", questionGid(it.targetId)).put("strokes", it.strokes)
        }
        val times = db.getQuestionTimes(id).map { (q, seconds) ->
            JSONObject().put("questionGid", questionGid(q)).put("seconds", seconds)
        }
        return record.put("gid", gid).put("answers", answers).put("items", JSONArray(items))
            .put("drafts", JSONArray(drafts)).put("inks", JSONArray(inks)).put("times", JSONArray(times))
            .put("markedJson", JSONArray(header.marked.map { questionGid(it) }))
            .put("total", header.totalCount).put("answered", header.answeredCount)
            .apply { remove("marked") }
    }

    private fun portableState(raw: String): Any {
        val state = runCatching { JSONObject(raw) }.getOrNull() ?: return raw
        if (state.optInt("version") == 1 && state.has("payload")) {
            state.remove("questionId")
            val key = when (state.optString("kind")) {
                "match" -> "pairs"
                "blanks", "order" -> state.getString("kind")
                else -> "text"
            }
            state.put(key, state.opt("payload"))
        }
        return state
    }

    private fun bindState(row: JSONObject, key: String, qid: Long) {
        val state = row.optJSONObject(key) ?: runCatching { JSONObject(row.optString(key)) }.getOrNull() ?: return
        if (!state.has("payload")) {
            val kind = when {
                (state.optJSONArray("blanks")?.length() ?: 0) > 0 -> "blanks"
                (state.optJSONArray("order")?.length() ?: 0) > 0 -> "order"
                (state.optJSONObject("pairs")?.length() ?: 0) > 0 -> "match"
                state.has("text") -> "text"
                else -> return
            }
            state.put("kind", kind).put("version", 1).put("summary", row.optString("userAnswer"))
                .put("payload", state.get(if (kind == "match") "pairs" else kind))
        }
        row.put(key, state.put("questionId", qid))
    }

    private fun apply(entity: String, gid: String, data: JSONObject) {
        check(engine.applyRemote(CloudSync.Change(0, entity, gid, "upsert", data.optInt("rev"),
            data.optLong("updatedAt"), data))) { "无法恢复 $entity，请检查题目快照或先下载对应题库" }
    }

    private fun importRecord(record: JSONObject) {
        val gid = record.getString("gid")
        require(gid.isNotBlank() && db.recordIdOfGid(gid) == null) { "记录编号无效或重复" }
        sql.delete("record_tombstones", "record_gid = ?", arrayOf(gid))
        val marked = record.opt("markedJson") ?: record.opt("marked")
        val marks = when (marked) {
            is JSONObject -> marked.optJSONArray("gids")
            is String -> when (marked.trimStart().firstOrNull()) {
                '{' -> JSONObject(marked).optJSONArray("gids")
                '[' -> JSONArray(marked)
                else -> JSONArray(marked.split(','))
            }
            is JSONArray -> marked
            else -> null
        }
        record.remove("markedJson")
        apply("record", gid, record)
        val rid = checkNotNull(db.recordIdOfGid(gid))
        val answers = record.objects("answers")
        val entries = record.objects("items")
        val items = entries.associateBy { it.getString("questionGid") }.toMutableMap()
        require(items.size == entries.size && items.keys.none { it.isBlank() }) { "题目编号无效或重复" }
        val seen = mutableSetOf<String>()
        fun item(q: String, data: JSONObject, position: Int, snapshot: JSONObject?) {
            data.put("recordGid", gid).put("questionGid", q)
            if (!data.has("position")) data.put("position", position)
            if (snapshot != null) {
                snapshot.optJSONArray("options")?.let { options ->
                    for (index in 0 until options.length()) {
                        val text = options.get(index) as? String ?: continue
                        val match = optionPrefix.find(text)
                        val key = match?.groupValues?.get(1)?.uppercase() ?: ('A' + index).toString()
                        options.put(index, JSONObject().put("key", key).put("text", text.replaceFirst(optionPrefix, "")))
                    }
                }
                data.put("questionSnapshot", snapshot.put("gid", q))
            } else if (db.questionIdOfGid(q) == null) data.put("questionSnapshot", JSONObject().put("gid", q))
            apply("record_item", gid, data)
            sql.execSQL("""UPDATE session_items SET material_group=?, pinned_right=?, source_kind=?
                WHERE record_id=? AND question_gid=?""", arrayOf(data.optString("materialGroup"),
                if (data.optBoolean("pinnedRight", true)) 1 else 0, data.optString("sourceKind", "other"), rid, q))
        }
        answers.forEachIndexed { index, a ->
            val q = a.optString("questionGid").ifBlank { a.optString("gid").ifBlank { "legacy:$gid:q:$index" } }
            require(seen.add(q)) { "备份中存在重复题目" }
            val entry = items.remove(q) ?: JSONObject()
            val snapshot = a.optJSONObject("questionSnapshot") ?: entry.optJSONObject("questionSnapshot")
                ?: if (a.has("stem") || a.has("type")) JSONObject(a.toString()) else null
            val position = a.optInt("position", index)
            val content = snapshot ?: if (db.questionIdOfGid(q) == null) JSONObject() else null
            if (content != null && !content.has("score")) content.put("score", a.optDouble("full", 0.0))
            item(q, entry, position, content)
            bindState(a, "answerStateJson", checkNotNull(db.questionIdOfGid(q)))
            a.put("recordGid", gid).put("questionGid", q).put("position", position)
            a.remove("questionSnapshot")
            apply("record_answer", gid, a)
        }
        items.forEach { (q, entry) -> item(q, entry, entry.optInt("position"), entry.optJSONObject("questionSnapshot")) }
        fun local(row: JSONObject): Long {
            val q = row.getString("questionGid")
            if (db.questionIdOfGid(q) == null) item(q, JSONObject(), seen.size + items.size, null)
            return checkNotNull(db.questionIdOfGid(q)) { "题目映射缺失" }
        }
        record.objects("drafts").forEach { draft ->
            bindState(draft, "answerJson", local(draft))
            apply("draft_answer", gid, draft.put("recordGid", gid))
            sql.execSQL("UPDATE draft_answers SET user_answer=? WHERE record_id=? AND question_id=?",
                arrayOf(draft.optString("userAnswer"), rid, local(draft)))
        }
        record.objects("times").forEach { db.addQuestionTime(rid, local(it), it.getInt("seconds")) }
        record.objects("inks").forEach { db.setInk(rid, it.getString("kind"), local(it), it.getString("strokes")) }
        val markedIds = marks?.let { list -> (0 until list.length()).mapNotNull { db.questionIdOfGid(list.getString(it)) } }.orEmpty()
        sql.rawQuery("SELECT COUNT(*) FROM record_answers WHERE record_id=?", arrayOf(rid.toString())).use {
            check(it.moveToFirst() && it.getInt(0) == answers.size) { "作答恢复不完整，已回滚" }
        }
        sql.execSQL("""UPDATE records SET marked=?, source_key=?, has_question_snapshot=?,
            total_count=MAX(total_count, ?), answered_count=MAX(answered_count, ?) WHERE id=?""",
            arrayOf(markedIds.joinToString(","), record.optString("sourceKey"), if (seen.isEmpty() && items.isEmpty()) 0 else 1,
                record.optInt("total", entries.size), record.optInt("answered"), rid))
    }

    private fun JSONObject.objects(key: String): List<JSONObject> {
        if (key != "answers" && !has(key)) return emptyList()
        val array = getJSONArray(key)
        return List(array.length()) { array.getJSONObject(it) }
    }

    // Bound memory to one exam even for a full account backup.
    fun read(input: JsonReader, count: Int) {
        var seen = 0
        input.beginArray()
        while (input.hasNext()) {
            importRecord(value(input) as JSONObject)
            seen++
        }
        input.endArray()
        require(seen == count) { "备份记录数不匹配" }
    }

    private fun value(input: JsonReader): Any = when (input.peek()) {
        JsonToken.BEGIN_OBJECT -> JSONObject().apply {
            input.beginObject()
            while (input.hasNext()) put(input.nextName(), value(input))
            input.endObject()
        }
        JsonToken.BEGIN_ARRAY -> JSONArray().apply {
            input.beginArray()
            while (input.hasNext()) put(value(input))
            input.endArray()
        }
        JsonToken.BOOLEAN -> input.nextBoolean()
        JsonToken.NUMBER -> input.nextString().let { it.toLongOrNull() ?: it.toDouble() }
        JsonToken.STRING -> input.nextString()
        JsonToken.NULL -> { input.nextNull(); JSONObject.NULL }
        else -> error("备份格式错误")
    }

    private companion object {
        val snakeCase = Regex("_[a-z]")
        val optionPrefix = Regex("""^\s*([A-H])[.、．:：]\s*""", RegexOption.IGNORE_CASE)
        val flags = setOf("correct", "partial", "pending", "pending_review")
    }
}
