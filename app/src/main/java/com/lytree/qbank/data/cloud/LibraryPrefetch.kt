package com.lytree.qbank.data.cloud

import android.content.Context
import com.lytree.qbank.data.db.SetImport
import com.lytree.qbank.data.formula.FormulaRepository
import com.lytree.qbank.data.formula.FormulaRequest
import com.lytree.qbank.data.media.MediaCache
import com.lytree.qbank.data.media.MediaPrefs
import com.lytree.qbank.ui.render.LatexSegment
import com.lytree.qbank.ui.render.LatexSegmenter

/**
 * 拉库之后的资源预取（docs/25 §7、Task 7）。
 *
 * 把题库里的公式和配图提前拿到本地，断网时题干、选项、答案解析才能完整显示。
 * 预取永远「尽力而为」：失败只记录数量，不回滚已入库的题目，也不删除已有缓存。
 */
object LibraryPrefetch {

    data class Report(
        val formulas: Int,
        val images: Int,
        val failures: Int,
        /** 因为「仅 Wi-Fi 预取配图」被跳过的图片数；不计入失败。 */
        val skipped: Int = 0,
    )

    /** 只扫题目正文相关的字段；用户输入与外部链接不参与。 */
    private val FILE_REF = Regex("""/v1/files/([A-Za-z0-9._-]{1,128})""")

    suspend fun prefetch(
        context: Context,
        sets: List<SetImport>,
        onProgress: (label: String) -> Unit = {},
    ): Report {
        val formulas = collectFormulas(sets)
        val images = collectImageIds(sets)
        if (formulas.isEmpty() && images.isEmpty()) return Report(0, 0, 0)

        // 公式体积小，始终预取；配图按设置决定是否在移动网络下下载
        val allowImages = MediaPrefs.allowImagePrefetch(context)
        val imageTargets = if (allowImages) images else emptySet()
        val skipped = images.size - imageTargets.size

        onProgress(
            if (skipped > 0) "预取公式 ${formulas.size} 条（配图按设置跳过 $skipped 张）…"
            else "预取公式 ${formulas.size} 条 / 图片 ${images.size} 张…"
        )
        val readyFormulas = if (formulas.isEmpty()) 0 else {
            runCatching { FormulaRepository.ensure(context, formulas) }.getOrDefault(emptySet()).size
        }
        val readyImages = if (imageTargets.isEmpty()) 0 else {
            runCatching {
                MediaCache.ensure(context, imageTargets) { done, total ->
                    if (done == total) onProgress("图片 $done/$total")
                }
            }.getOrDefault(0)
        }
        return Report(
            formulas = readyFormulas,
            images = readyImages,
            failures = (formulas.size - readyFormulas) + (imageTargets.size - readyImages),
            skipped = skipped,
        )
    }

    /** 题干、材料、选项、解析里的公式；按 `tex + display` 去重，主题默认取浅色。 */
    internal fun collectFormulas(sets: List<SetImport>): List<FormulaRequest> {
        val out = LinkedHashMap<String, FormulaRequest>()
        forEachText(sets) { text ->
            LatexSegmenter.split(text).forEach { segment ->
                if (segment is LatexSegment.Math) {
                    val request = FormulaRequest(segment.latex, segment.display)
                    out.putIfAbsent(request.key, request)
                }
            }
        }
        return out.values.toList()
    }

    internal fun collectImageIds(sets: List<SetImport>): List<String> {
        val out = LinkedHashSet<String>()
        forEachText(sets) { text ->
            FILE_REF.findAll(text).forEach { out.add(it.groupValues[1]) }
        }
        return out.toList()
    }

    private inline fun forEachText(sets: List<SetImport>, action: (String) -> Unit) {
        for (set in sets) {
            for (paper in set.papers) {
                for (question in paper.questions) {
                    action(question.stem)
                    action(question.material)
                    action(question.analysis)
                    question.options.forEach { action(it.text) }
                }
            }
        }
    }
}
