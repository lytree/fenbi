package com.lytree.qbank.ui.layout

import android.content.Context
import com.lytree.qbank.ui.exam.EnglishInput
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Local UI coordinates only. Raw account, material and answers are never stored here. */
object MaterialReadingStore {
    private const val PREFS = "english_material_reading_v1"
    private const val MAX_ENTRIES = 100
    private const val MAX_TOP = 10_000_000
    private val hex = Regex("[0-9a-f]{64}")
    fun key(owner: String, session: String, record: Long, question: String, material: String,
            profile: String, subject: String?, surface: String): String {
        if (owner.isBlank() || session.isBlank() || record <= 0 || question.isBlank() || material.isBlank() ||
            (profile.trim().uppercase() != "ENGLISH" && !EnglishInput.isEnglishSubject(subject)) ||
            surface !in setOf("split", "full")) return ""
        val framed = listOf(owner, session, record.toString(), question, material, surface)
            .joinToString("") { "${it.length}:$it" }
        return MessageDigest.getInstance("SHA-256").digest(framed.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
    private fun read(ctx: Context): List<Pair<String, Int>> = runCatching {
        val raw = JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("positions", "[]"))
        (0 until minOf(raw.length(), MAX_ENTRIES)).mapNotNull { i ->
            val item = raw.optJSONObject(i) ?: return@mapNotNull null
            val key = item.optString("key")
            val top = item.opt("top") as? Int ?: return@mapNotNull null
            if (hex.matches(key) && top in 0..MAX_TOP) key to top else null
        }
    }.getOrDefault(emptyList())
    @Synchronized fun load(ctx: Context, key: String): Int =
        if (hex.matches(key)) read(ctx).firstOrNull { it.first == key }?.second ?: 0 else 0
    @Synchronized fun save(ctx: Context, key: String, top: Int) {
        if (!hex.matches(key) || top !in 0..MAX_TOP) return
        runCatching {
            val rows = (listOf(key to top) + read(ctx).filterNot { it.first == key }).take(MAX_ENTRIES)
            val data = JSONArray()
            rows.forEach { (k, t) -> data.put(JSONObject().put("key", k).put("top", t)) }
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("positions", data.toString()).apply()
        }
    }
}