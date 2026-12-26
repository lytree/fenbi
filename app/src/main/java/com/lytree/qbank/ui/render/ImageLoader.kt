package com.lytree.qbank.ui.render

import com.lytree.qbank.ui.*

import android.content.Context
import android.content.ContextWrapper
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.LruCache
import com.lytree.qbank.data.media.MediaCache
import kotlinx.coroutines.runBlocking
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.util.concurrent.Executors

/**
 * 材料配图加载器。
 *
 * 资料分析里的「图谱类」材料（折线图 / 柱状图 / 饼图）在原始试卷里本来就是一张图，
 * 所以材料可以直接引用图片，而不是把数据翻译成图表。支持的写法见 [MaterialRenderer]：
 *
 * - 本地绝对路径：`/sdcard/Download/题目/图1.png`
 * - `file://`、`content://`（相册 / 文件选择器给的 URI）
 * - `asset://samples/xxx.png`（应用内置图）
 * - `data:image/png;base64,...`（自包含试卷，不用带附件）
 *
 * 只做了本地解码：没有网络权限，也避免刷题时因为图挂了看不到材料。
 * 解码按目标宽度降采样，并用 LruCache 缓存，翻题来回不会重复读盘。
 */
object ImageLoader {

    /** 单边最大解码宽度：再大对手机屏也没有意义，只会吃内存 */
    private const val MAX_WIDTH = 1600

    /**
     * 一次解码的结果：位图 + **原图**像素尺寸。
     *
     * 排版要靠原图尺寸算「这张图本来就多大」（见 [MaterialRenderer] 的自适应配图），
     * 不能拿降采样后的 `bitmap.width` 当原图——那会把大图误判成小图，越排越小。
     */
    class Loaded(val bitmap: Bitmap, val srcWidth: Int, val srcHeight: Int)

    // 键带目标宽度：同一张图在「选项格子里」和「整屏预览」用的精度不一样，
    // 只按路径缓存会让点开的大图复用选项里那份低清位图（放大后一片糊）。
    private val cache = object : LruCache<String, Loaded>(16 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Loaded): Int = value.bitmap.byteCount
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    /** 响应系统内存压力：后台时逐步收缩，严重紧张时清空；正在显示的图片由 View 持有，不受影响。 */
    @Suppress("DEPRECATION")
    fun trimMemory(level: Int) {
        val max = cache.maxSize()
        when {
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> cache.evictAll()
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND ||
                level == android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ->
                cache.trimToSize(max / 2)
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ->
                cache.trimToSize(max * 3 / 4)
        }
    }

    fun clearMemory() = cache.evictAll()

    /** 异步加载；[onReady] 一定在主线程回调，失败给 null */
    fun load(context: Context, src: String, reqWidth: Int, onReady: (Loaded?) -> Unit) {
        val app = context.applicationContext
        val width = reqWidth.coerceIn(320, MAX_WIDTH)
        val key = "$width|$src"
        cache.get(key)?.let {
            onReady(it)
            return
        }
        executor.execute {
            val loaded = try {
                // 服务端媒体（/v1/files/{id}）先落成本地文件再解码；未登录或下载失败按原逻辑返回 null
                val local = resolveServerMedia(app, src)
                decode(app, local, width)
            } catch (_: Throwable) {
                null
            }
            if (loaded != null) cache.put(key, loaded)
            main.post { onReady(loaded) }
        }
    }

    /**
     * 把 `/v1/files/{id}` 这类服务端引用换成本地缓存文件路径。
     * 不是服务端媒体、或确实拿不到文件时原样返回，让 [openStream] 走原有分支（通常会失败并显示错误态）。
     */
    private fun resolveServerMedia(context: Context, src: String): String {
        val fileId = MediaCache.fileIdOf(src) ?: return src
        val cached = MediaCache.cachedFile(context, fileId)
            ?: runBlocking { MediaCache.ensureOne(context, fileId) }
            ?: return src
        return cached.absolutePath
    }

    private fun decode(context: Context, src: String, reqWidth: Int): Loaded? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        openStream(context, src)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sample = 1
        while (bounds.outWidth / (sample * 2) >= reqWidth) sample *= 2

        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bmp = openStream(context, src)?.use { BitmapFactory.decodeStream(it, null, opts) }
            ?: return null
        return Loaded(bmp, bounds.outWidth, bounds.outHeight)
    }

    private fun openStream(context: Context, raw: String): InputStream? {
        val src = raw.trim()
        return when {
            src.startsWith("data:", ignoreCase = true) -> {
                val comma = src.indexOf(',')
                if (comma < 0) null
                else ByteArrayInputStream(Base64.decode(src.substring(comma + 1), Base64.DEFAULT))
            }

            src.startsWith("asset://", ignoreCase = true) ->
                context.assets.open(src.removePrefix("asset://").trimStart('/'))

            src.startsWith("content://", ignoreCase = true) ->
                context.contentResolver.openInputStream(Uri.parse(src))

            src.startsWith("file://", ignoreCase = true) -> {
                val path = Uri.parse(src).path
                if (path.isNullOrBlank()) null else File(path).inputStream()
            }

            else -> File(src).inputStream()
        }
    }
}

/** 从任意 Context 找到宿主 Activity（弹图片预览要用） */
internal fun Context.findActivity(): Activity? {
    var ctx: Context = this
    while (ctx is ContextWrapper) {
        if (ctx is Activity) return ctx
        ctx = ctx.baseContext
    }
    return null
}
