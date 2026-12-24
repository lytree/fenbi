package com.lytree.qbank.data.recite
import android.content.Context
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LibraryItem
import com.lytree.qbank.data.model.LibraryTag
import com.lytree.qbank.data.model.ReciteLibrary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 政治理论统一内容库（assets/recite_library.json）。
 *
 * 由 `tools/build_politics_recite.cs` 从《重点背诵（汇总版）》拆出来：一句一条、按节分章，
 * 挖空只取原文里的中文引号短语与年份，再打上「内容标签 + 来源标签」两层。
 * **原来的板块 / 章节分组已经不在资产里**（章只留在标签的 `group` 语义上，不在库里）。
 *
 * 和背诵词库、导图一个套路：设备上可以改，网页 / AI 保存的内容落在 filesDir 的覆盖文件里，
 * 读取时优先于内置资产；删掉覆盖文件就回到内置内容（[resetToAsset]）。
 *
 * 已背进度、折叠状态按库存一份（`lib_done` / `lib_fold`），字号沿用背诵页那一套。
 */
object ReciteLibraryRepository {

    private const val ASSET = "recite_library.json"

    /** 缓存带上覆盖文件的时间戳：被改写后自动重读 */
    private class Cached(val path: String, val stamp: Long, val library: ReciteLibrary)

    @Volatile
    private var cache: Cached? = null

    fun userFile(context: Context): File =
        File(context.applicationContext.filesDir, "recite_library_user.json")

    fun hasUserEdits(context: Context): Boolean = userFile(context).exists()

    /** 内存紧张时释放共享目录；页面自己持有的引用仍可继续使用。 */
    fun clearMemoryCache() {
        cache = null
    }

    fun library(context: Context): ReciteLibrary {
        val file = ReciteOffline.cached(context, "library") ?: userFile(context)
        val stamp = if (file.exists()) file.lastModified() else -1L
        cache?.let { if (it.path == file.path && it.stamp == stamp) return it.library }
        synchronized(this) {
            cache?.let { if (it.path == file.path && it.stamp == stamp) return it.library }
            val text = runCatching {
                if (file.exists()) file.readText(Charsets.UTF_8)
                else context.assets.open(ASSET).bufferedReader(Charsets.UTF_8).use { it.readText() }
            }.getOrElse { return ReciteLibrary.EMPTY }
            val loaded = runCatching { parse(text) }.getOrElse { ReciteLibrary.EMPTY }
            cache = Cached(file.path, stamp, loaded)
            return loaded
        }
    }

    /** 归档用户覆盖文件，回到内置内容 */
    fun resetToAsset(context: Context) {
        userFile(context).archiveOverride()
        cache = null
    }

    /**
     * [library] 的挂起版本：读资产 / 覆盖文件与 `org.json` 解析全放到 IO 线程。
     *
     * 这份库 500KB 上下，解析是逐字段手写循环，主线程首次加载要几百毫秒（低端机更久）。
     * 大纲页 / 聚焦页都在 `onViewCreated` 里取库，同步版等于把这笔开销压在首帧上；
     * 局域网编辑器的调用发生在 HTTP 处理线程，本来就不在 UI 线程，继续用同步版。
     */
    suspend fun libraryAsync(context: Context): ReciteLibrary =
        withContext(Dispatchers.IO) { library(context) }

    /**
     * 保存网页 / AI 送来的整份统一库（结构校验通过后写覆盖文件）。
     *
     * 先写临时文件再改名：写一半被杀最多丢这次保存，不会把旧内容写坏。
     */
    fun saveUserCatalog(context: Context, root: JSONObject) {
        validateUserCatalog(root)
        val file = userFile(context)
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(root.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            tmp.delete()
            throw IllegalStateException("覆盖文件写入失败（重命名没成功）")
        }
        cache = null
    }

    /**
     * 整份统一库的结构校验。这些错了 App 里会显示成空白分支 / 挖空对不上答案，
     * 不如存的时候就拦下来。校验失败抛 [IllegalArgumentException]，消息直接给网页看。
     *
     * 口径与导图（[MindMapRepository.validateUserCatalog]）、旧词库
     * （[ReciteRepository.validateUserCatalog]）一致：id 唯一、正文非空、
     * 引用得到东西、`____` 数 = 答案数。
     */
    fun validateUserCatalog(root: JSONObject) {
        val tagsJson = root.optJSONArray("tags")
            ?: throw IllegalArgumentException("tags 缺失或不是数组")
        if (tagsJson.length() == 0) {
            throw IllegalArgumentException("至少要保留一个标签（大纲按内容标签分组）")
        }
        val tagIds = HashSet<String>(tagsJson.length())
        for (i in 0 until tagsJson.length()) {
            val t = tagsJson.optJSONObject(i)
                ?: throw IllegalArgumentException("tags[$i] 不是对象")
            val id = t.optString("id").trim()
            if (id.isEmpty()) throw IllegalArgumentException("tags[$i] 缺少 id")
            if (!tagIds.add(id)) throw IllegalArgumentException("标签 id 重复：$id")
            if (t.optString("name").isBlank()) throw IllegalArgumentException("标签「$id」缺少 name")
            val kind = t.optString("kind", LibraryTag.KIND_TOPIC)
            if (kind != LibraryTag.KIND_TOPIC && kind != LibraryTag.KIND_SOURCE) {
                throw IllegalArgumentException("标签「$id」的 kind 只能是 ${LibraryTag.KIND_TOPIC} / ${LibraryTag.KIND_SOURCE}")
            }
        }

        val itemsJson = root.optJSONArray("items")
            ?: throw IllegalArgumentException("items 缺失或不是数组")
        if (itemsJson.length() == 0) {
            throw IllegalArgumentException("至少要保留一条内容")
        }
        val seen = HashSet<String>(itemsJson.length())
        for (i in 0 until itemsJson.length()) {
            val o = itemsJson.optJSONObject(i)
                ?: throw IllegalArgumentException("items[$i] 不是对象")
            val id = o.optString("id").trim()
            if (id.isEmpty()) throw IllegalArgumentException("items[$i] 缺少 id")
            if (!seen.add(id)) throw IllegalArgumentException("条目 id 重复：$id")
            val text = o.optString("text")
            if (text.isBlank()) throw IllegalArgumentException("条目「$id」正文为空")
            val answers = o.optJSONArray("answers") ?: JSONArray()
            val blanks = blankCount(text)
            if (blanks != answers.length()) {
                throw IllegalArgumentException(
                    "条目「$id」正文有 $blanks 个 ____，但给了 ${answers.length()} 个答案"
                )
            }
            val kind = o.optString("kind", LibraryItem.KIND_CARD)
            if (kind != LibraryItem.KIND_CARD && kind != LibraryItem.KIND_LINE) {
                throw IllegalArgumentException("条目「$id」的 kind 只能是 ${LibraryItem.KIND_CARD} / ${LibraryItem.KIND_LINE}")
            }
            val itemTags = o.optJSONArray("tags") ?: JSONArray()
            for (j in 0 until itemTags.length()) {
                val tid = itemTags.optString(j).trim()
                if (tid.isNotEmpty() && !tagIds.contains(tid)) {
                    throw IllegalArgumentException("条目「$id」引用了不存在的标签：$tid")
                }
            }
        }
    }

    /** 正文里 `____` 的个数（与旧词库同一个口径） */
    private fun blankCount(text: String): Int {
        var n = 0
        var i = text.indexOf(BLANK)
        while (i >= 0) {
            n++
            i = text.indexOf(BLANK, i + BLANK.length)
        }
        return n
    }

    private const val BLANK = "____"

    private fun parse(text: String): ReciteLibrary {
        val root = JSONObject(text)

        val tagsJson = root.optJSONArray("tags")
        val tags = ArrayList<LibraryTag>(tagsJson?.length() ?: 0)
        if (tagsJson != null) {
            for (i in 0 until tagsJson.length()) {
                val o = tagsJson.getJSONObject(i)
                tags.add(
                    LibraryTag(
                        id = o.getString("id"),
                        name = o.getString("name"),
                        kind = o.optString("kind", LibraryTag.KIND_TOPIC),
                        count = o.optInt("count"),
                    )
                )
            }
        }
        val topicIds = tags.filter { it.isTopic }.map { it.id }.toHashSet()

        val itemsJson = root.optJSONArray("items")
        val items = ArrayList<LibraryItem>(itemsJson?.length() ?: 0)
        if (itemsJson != null) {
            for (i in 0 until itemsJson.length()) {
                val o = itemsJson.getJSONObject(i)
                val tagList = ArrayList<String>()
                o.optJSONArray("tags")?.let { a ->
                    for (j in 0 until a.length()) a.optString(j).takeIf { it.isNotBlank() }?.let(tagList::add)
                }
                val answers = ArrayList<String>()
                o.optJSONArray("answers")?.let { a ->
                    for (j in 0 until a.length()) answers.add(a.optString(j))
                }
                val ctx = o.optJSONObject("context")
                items.add(
                    LibraryItem(
                        id = o.getString("id"),
                        kind = o.optString("kind", LibraryItem.KIND_CARD),
                        text = o.optString("text"),
                        answers = answers,
                        source = o.optString("source"),
                        tags = tagList,
                        // 主归组取第一个内容标签：来源标签（超格 / 精编 / 导图）不参与分组
                        mainTag = tagList.firstOrNull { it in topicIds }.orEmpty(),
                        topic = ctx?.optString("topic").orEmpty(),
                        topicName = ctx?.optString("name").orEmpty(),
                        path = ctx?.optString("path").orEmpty(),
                        depth = ctx?.optInt("depth") ?: 0,
                        cloze = clozeSpans(o.optJSONArray("cloze")),
                    )
                )
            }
        }

        return ReciteLibrary(
            title = root.optString("title"),
            updated = root.optString("updated"),
            intro = root.optString("intro"),
            tags = tags,
            items = items,
        )
    }

    /** 挖空区间：[start, end) 转成含头含尾的 IntRange；越界的直接丢掉，坏数据不该让页面崩 */
    private fun clozeSpans(array: JSONArray?): List<IntRange> {
        if (array == null || array.length() == 0) return emptyList()
        val out = ArrayList<IntRange>(array.length())
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            val start = o.optInt("start", -1)
            val end = o.optInt("end", -1)
            if (start in 0 until end) out.add(start until end)
        }
        return out
    }

    // ---------------------------------------------------------------- 已背进度

    /**
     * 已背条目 id。
     *
     * 第一次读时把老卡片流背过的（`recite_mastered`）并进来：合并后卡片 id 没变，
     * 不该因为换了界面就把进度清零。只迁一次，之后以 `lib_done` 为准。
     */
    fun doneIds(context: Context): Set<String> {
        val db = QBankDb.get(context)
        val raw = db.getSetting(KEY_DONE)
        if (raw == null && db.getSetting(KEY_MIGRATED) == null) {
            db.setSetting(KEY_MIGRATED, "1")
            val legacy = db.getSetting(KEY_LEGACY_MASTERED).orEmpty()
            if (legacy.isNotBlank()) {
                db.setSetting(KEY_DONE, legacy)
                return legacy.split(',').filter { it.isNotBlank() }.toHashSet()
            }
        }
        if (raw.isNullOrBlank()) return emptySet()
        return raw.split(',').filter { it.isNotBlank() }.toHashSet()
    }

    fun setDone(context: Context, id: String, done: Boolean): Set<String> {
        val ids = doneIds(context).toMutableSet()
        if (done) ids.add(id) else ids.remove(id)
        writeSet(context, KEY_DONE, ids)
        return ids
    }

    fun clearDone(context: Context) {
        QBankDb.get(context).setSetting(KEY_DONE, "")
    }

    // ---------------------------------------------------------------- 折叠状态

    /** 折叠起来的标签 id；没记过时返回 null，让页面自己定默认折叠 */
    fun foldedTags(context: Context): Set<String>? {
        val raw = QBankDb.get(context).getSetting(KEY_FOLD)
        if (raw == null) return null
        return raw.split(',').filter { it.isNotBlank() }.toHashSet()
    }

    fun saveFoldedTags(context: Context, ids: Set<String>) {
        QBankDb.get(context).setSetting(KEY_FOLD, ids.joinToString(","))
    }

    // ---------------------------------------------------------------- 筛选

    /** 只看未背：大纲页的开关，切走再回来保持 */
    fun onlyUnmastered(context: Context): Boolean =
        QBankDb.get(context).getSetting(KEY_ONLY_UNMASTERED) == "1"

    fun setOnlyUnmastered(context: Context, on: Boolean) {
        QBankDb.get(context).setSetting(KEY_ONLY_UNMASTERED, if (on) "1" else "0")
    }

    /**
     * 遮答预览：遮住挖空、点行才揭示。
     *
     * 和背诵页的 `recite_mode` 是两件事：那边默认就遮（那边就是用来背的），
     * 大纲页默认**不遮**——打开一屏全是下划线没法读，用户会以为页面坏了。
     */
    fun blind(context: Context): Boolean =
        QBankDb.get(context).getSetting(KEY_BLIND) == "1"

    fun setBlind(context: Context, on: Boolean) {
        QBankDb.get(context).setSetting(KEY_BLIND, if (on) "1" else "0")
    }

    // ---------------------------------------------------------------- 滚动位置

    /** 上次停在第几行（行号只对同一套折叠状态有意义，切筛选后会回到顶部） */
    fun lastScroll(context: Context): Int =
        QBankDb.get(context).getSetting(KEY_SCROLL)?.toIntOrNull() ?: -1

    fun rememberScroll(context: Context, position: Int) {
        QBankDb.get(context).setSetting(KEY_SCROLL, position.toString())
    }

    // ---------------------------------------------------------------- 背诵流位置

    /** 上次背到哪一条（`lib_last`）：聚焦背诵页每切一条写一次，大纲页「继续」读它 */
    fun lastDrill(context: Context): String? =
        QBankDb.get(context).getSetting(KEY_LAST)?.takeIf { it.isNotBlank() }

    fun rememberDrill(context: Context, itemId: String) {
        QBankDb.get(context).setSetting(KEY_LAST, itemId)
    }

    // ---------------------------------------------------------------- 小工具

    private fun writeSet(context: Context, key: String, ids: Set<String>) {
        QBankDb.get(context).setSetting(key, ids.joinToString(","))
    }

    private const val KEY_DONE = "lib_done"
    private const val KEY_FOLD = "lib_fold"
    private const val KEY_ONLY_UNMASTERED = "lib_only_unmastered"
    private const val KEY_BLIND = "lib_blind"
    private const val KEY_SCROLL = "lib_scroll"
    private const val KEY_LAST = "lib_last"
    private const val KEY_MIGRATED = "lib_migrated"

    /** 老卡片流的「已掌握」集合，只在新库第一次读时搬一次 */
    private const val KEY_LEGACY_MASTERED = "recite_mastered"
}
