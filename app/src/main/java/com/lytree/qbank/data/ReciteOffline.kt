package com.lytree.qbank.data

import android.content.Context
import android.util.AtomicFile
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.model.Word
import org.json.JSONObject
import java.io.File
import java.util.UUID

object ReciteOffline {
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
