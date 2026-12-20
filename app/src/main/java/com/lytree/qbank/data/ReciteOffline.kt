package com.lytree.qbank.data

import android.content.Context
import android.util.AtomicFile
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.model.Word
import org.json.JSONObject
import org.json.JSONArray
import java.io.File
import java.util.UUID

object ReciteOffline {
    @Synchronized
    fun workspaces(context: Context, session: CloudSync.Session): JSONObject? {
        val target = AtomicFile(file(context, "workspaces-v2", session))
        val previous = runCatching { JSONObject(target.readFully().decodeToString()) }.getOrNull()
        val cursor = previous?.optLong("cursor") ?: 0L
        val next = try {
            CloudSync.fetchWorkspaces(session, cursor) ?: return null
        } catch (_: Exception) {
            return previous
        }
        if (!next.has("spaces")) return previous
        if (next.getLong("since") != 0L) {
            if (next.getLong("since") != cursor || previous == null) return previous
            val items = linkedMapOf<String, JSONObject>()
            for (source in listOf(previous, next)) {
                val rows = source.getJSONArray("items")
                for (i in 0 until rows.length()) {
                    val row = rows.getJSONObject(i)
                    items[row.getString("id")] = row
                }
            }
            val removed = next.getJSONArray("removed")
            for (i in 0 until removed.length()) items.remove(removed.getString(i))
            next.put("items", JSONArray(items.values))
        }
        for (key in listOf("items", "spaces", "tags", "folders", "links")) next.getJSONArray(key)
        val out = target.startWrite()
        try {
            out.write(next.toString().toByteArray())
            target.finishWrite(out)
        } catch (e: Exception) {
            target.failWrite(out)
            throw e
        }
        return next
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
