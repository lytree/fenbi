package com.lytree.qbank.data.recite
import android.content.Context
import android.util.AtomicFile
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.model.Word
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

object ReciteOffline {
    fun copyFile(context: Context, session: CloudSync.Session, space: String) =
        AtomicFile(file(context, "workspace-" + UUID.nameUUIDFromBytes(space.toByteArray()), session))

    @Synchronized
    fun local(context: Context, session: CloudSync.Session, space: String): JSONObject? =
        runCatching { JSONObject(copyFile(context, session, space).readFully().decodeToString()) }.getOrNull()
            ?: if (space.isEmpty()) migrateCache(context, session) else null

    // 旧版只存一份全量快照。按工作集拆分后，目录不再持有正文。
    private fun migrateCache(context: Context, session: CloudSync.Session): JSONObject? = runCatching {
        val legacy = AtomicFile(file(context, "workspaces-v2", session))
        val doc = JSONObject(legacy.readFully().decodeToString())
        fun rows(key: String) = doc.getJSONArray(key).let { a -> List(a.length()) { a.getJSONObject(it) } }
        val groups = listOf("folders", "tags", "items").associateWith { key ->
            rows(key).groupBy { it.getString("workspaceId") }
        }
        val links = rows("links")
        for (w in rows("spaces")) {
            val id = w.getString("id")
            if (copyFile(context, session, id).baseFile.exists()) continue
            val copy = JSONObject().put("spaces", JSONArray().put(w))
            groups.forEach { (key, entries) -> copy.put(key, JSONArray(entries[id].orEmpty())) }
            val ids = groups.getValue("items")[id].orEmpty().map { it.getString("id") }.toSet()
            copy.put("links", JSONArray(links.filter { it.optString("firstId") in ids && it.optString("secondId") in ids }))
            saveCopy(context, session, id, copy)
        }
        val catalog = JSONObject().put("spaces", doc.getJSONArray("spaces")).put("items",
            JSONArray(rows("items").map { JSONObject(it, arrayOf("id", "workspaceId")) }))
        saveCopy(context, session, "", catalog)
        legacy.delete()
        catalog
    }.getOrNull()

    @Synchronized
    fun saveCopy(context: Context, session: CloudSync.Session, space: String, next: JSONObject) {
        val target = copyFile(context, session, space)
        val out = target.startWrite()
        try {
            out.write(next.toString().toByteArray())
            target.finishWrite(out)
        } catch (e: Exception) {
            target.failWrite(out)
            throw e
        }
    }

    fun file(context: Context, kind: String, session: CloudSync.Session): File {
        val key = UUID.nameUUIDFromBytes("${session.baseUrl}\n${session.identifier}".toByteArray())
        return File(context.noBackupFilesDir, "$kind-$key.json")
    }

    fun cached(context: Context, kind: String): File? =
        CloudSync.load(context)?.let { file(context, kind, it) }?.takeIf { it.exists() }

    fun refresh(context: Context, session: CloudSync.Session) {
        val bundle = CloudSync.fetchReciteOffline(session)
        bundle.getJSONObject("library").apply { getJSONArray("tags"); getJSONArray("items") }
        bundle.getJSONObject("common").apply { getJSONArray("categories"); getJSONArray("cards") }
        bundle.getJSONObject("mindmap").getJSONArray("sections")
        parseWords(bundle.getJSONObject("words"))
        synchronized(this) {
            if (CloudSync.load(context) != session) return
            for (kind in listOf("mindmap", "library", "common", "words")) {
                val target = AtomicFile(file(context, kind, session))
                val out = target.startWrite()
                try {
                    out.write(bundle.getJSONObject(kind).toString().toByteArray())
                    target.finishWrite(out)
                } catch (e: Exception) {
                    target.failWrite(out)
                    throw e
                }
            }
            MindMapRepository.clearMemoryCache()
            ReciteLibraryRepository.clearMemoryCache()
            ReciteRepository.clearMemoryCache()
        }
    }

    fun words(context: Context): List<Word>? {
        val source = cached(context, "words") ?: return null
        return runCatching { parseWords(JSONObject(source.readText())) }.getOrNull()
    }

    private fun parseWords(doc: JSONObject): List<Word> {
        val rows = doc.getJSONArray("words")
        return List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            Word(id = row.getLong("id"), text = row.getString("text"),
                pinyin = row.optString("pinyin"), initial = row.optString("initial", "#"),
                category = row.optString("category"), tag = row.optString("tag"),
                meaning = row.optString("meaning"), example = row.optString("example"),
                source = row.optString("source"))
        }.sortedWith(compareBy({ it.initial }, { it.pinyin }, { it.text }))
    }
}
