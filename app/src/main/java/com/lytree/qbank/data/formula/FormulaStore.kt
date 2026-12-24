package com.lytree.qbank.data.formula

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * 公式 SVG 的两级缓存（内存 LRU + 账号无关的私有磁盘目录）。
 *
 * 磁盘布局与中心 Server 的 `render-cache` 对齐，便于排障：
 *
 * ```text
 * <filesDir>/formula-cache/v1/<theme>/<key>.svg
 * <filesDir>/formula-cache/v1/<theme>/<key>.json   # widthEm/heightEm/depthEm 等元数据
 * ```
 *
 * 只缓存**已通过校验**的资源：非法键、超过 2 MB、元数据缺失一律不落盘也不命中，
 * 避免一次坏数据长期污染离线体验。
 */
object FormulaStore {

    private const val VERSION = "v1"
    private const val MAX_SVG_BYTES = 2 * 1024 * 1024
    private const val MEMORY_ENTRIES = 96

    data class CachedSvg(
        val key: String,
        val bytes: ByteArray,
        val widthEm: Float,
        val heightEm: Float,
        val depthEm: Float,
    ) {
        val baselineEm: Float get() = heightEm - depthEm
    }

    private val memory = object : LinkedHashMap<String, CachedSvg>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedSvg>?): Boolean =
            size > MEMORY_ENTRIES
    }

    @Synchronized
    fun memoryGet(key: String): CachedSvg? = memory[key]

    @Synchronized
    fun memoryPut(key: String, svg: CachedSvg) {
        memory[key] = svg
    }

    /** 系统内存紧张时释放 SVG 字节；磁盘缓存仍在，重新显示时无需联网。 */
    @Synchronized
    fun clearMemory() = memory.clear()

    /** 保留最近使用的一半条目；LinkedHashMap 的迭代顺序是最旧到最新。 */
    @Synchronized
    fun trimMemory() {
        val target = MEMORY_ENTRIES / 2
        val iterator = memory.entries.iterator()
        while (memory.size > target && iterator.hasNext()) {
            iterator.next()
            iterator.remove()
        }
    }

    /** 先内存再磁盘；都没有返回 null，由调用方决定是否请求服务端。 */
    fun cached(context: Context, key: String, theme: String): CachedSvg? {
        if (!FormulaKey.isValid(key)) return null
        memoryGet(key)?.let { return it }
        val svg = readDisk(context, key, theme) ?: return null
        memoryPut(key, svg)
        return svg
    }

    /** 校验后写入磁盘；任何一步失败都只影响这一条，不抛给上层。 */
    fun store(context: Context, asset: FormulaAsset, bytes: ByteArray): CachedSvg? {
        if (!asset.usable || !FormulaKey.isValid(asset.key)) return null
        if (bytes.isEmpty() || bytes.size > MAX_SVG_BYTES) return null
        if (!looksLikeSvg(bytes)) return null
        val cached = CachedSvg(
            key = asset.key,
            bytes = bytes,
            widthEm = asset.widthEm,
            heightEm = asset.heightEm,
            depthEm = asset.depthEm,
        )
        memoryPut(asset.key, cached)
        writeDisk(context, cached, asset.theme)
        return cached
    }

    fun clear(context: Context) {
        synchronized(this) { memory.clear() }
        runCatching { root(context).deleteRecursively() }
    }

    fun sizeBytes(context: Context): Long = runCatching {
        root(context).walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }.getOrDefault(0L)

    // ---------------------------------------------------------------- 磁盘

    private fun root(context: Context) = File(context.filesDir, "formula-cache/$VERSION")

    private fun svgFile(context: Context, theme: String, key: String) =
        File(File(root(context), theme), "$key.svg")

    private fun metaFile(context: Context, theme: String, key: String) =
        File(File(root(context), theme), "$key.json")

    private fun readDisk(context: Context, key: String, theme: String): CachedSvg? = runCatching {
        val svg = svgFile(context, theme, key)
        val meta = metaFile(context, theme, key)
        if (!svg.isFile || !meta.isFile) return null
        if (svg.length() <= 0 || svg.length() > MAX_SVG_BYTES) return null
        val json = JSONObject(meta.readText(Charsets.UTF_8))
        val width = json.optDouble("widthEm", 0.0).toFloat()
        val height = json.optDouble("heightEm", 0.0).toFloat()
        val depth = json.optDouble("depthEm", 0.0).toFloat()
        if (!width.isFinite() || width <= 0f) return null
        if (!height.isFinite() || height <= 0f) return null
        if (!depth.isFinite() || depth < 0f || depth > height) return null
        val bytes = svg.readBytes()
        if (!looksLikeSvg(bytes)) return null
        CachedSvg(key, bytes, width, height, depth)
    }.getOrNull()

    private fun writeDisk(context: Context, cached: CachedSvg, theme: String) {
        runCatching {
            val dir = File(root(context), theme).apply { mkdirs() }
            val svg = File(dir, "${cached.key}.svg")
            val meta = File(dir, "${cached.key}.json")
            writeAtomically(svg, cached.bytes)
            val json = JSONObject()
                .put("key", cached.key)
                .put("theme", theme)
                .put("widthEm", cached.widthEm.toDouble())
                .put("heightEm", cached.heightEm.toDouble())
                .put("depthEm", cached.depthEm.toDouble())
            writeAtomically(meta, json.toString().toByteArray(Charsets.UTF_8))
        }
    }

    /** 先写 `.tmp` 再改名；中断留下的临时文件永远不会被读成有效缓存。 */
    private fun writeAtomically(target: File, bytes: ByteArray) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) {
            target.delete()
            if (!tmp.renameTo(target)) tmp.delete()
        }
    }

    /** 只接受 SVG 根元素，挡掉被代理或错误端点返回的 HTML/JSON。 */
    private fun looksLikeSvg(bytes: ByteArray): Boolean {
        val head = String(bytes, 0, minOf(bytes.size, 512), Charsets.UTF_8)
        return head.contains("<svg", ignoreCase = true) && !head.contains("<html", ignoreCase = true)
    }
}
