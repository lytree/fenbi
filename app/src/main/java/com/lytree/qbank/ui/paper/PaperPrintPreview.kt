package com.lytree.qbank.ui.paper

import android.app.AlertDialog
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ScrollView
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.content.FileProvider
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.PaperExportClient
import com.lytree.qbank.ui.widget.FbDialog
import com.lytree.qbank.ui.widget.FbTitleBar
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 试卷「打印版 / 整页预览」（docs/25 §7、Task 8）。
 *
 * 只读查看：选答案模式 → 服务端排版 → 私有缓存 → 应用内分页预览；系统阅读器为显式可选动作。
 * 不改日常答题页，不把教师版放进公共下载目录。
 */
object PaperPrintPreview {

    /**
     * @param paperGid 服务端试卷 gid；为空表示这份卷只在本机，需要先在编辑器发布
     * @param scope 调用方的生命周期作用域（Fragment / Activity）
     */
    fun show(
        context: Context,
        scope: CoroutineScope,
        paperName: String,
        paperGid: String?,
    ) {
        val session = CloudSync.load(context)
        if (session == null) {
            FbDialog.alert(context, "请先在设置里登录服务器，打印版由服务端排版生成。")
            return
        }
        if (paperGid.isNullOrBlank()) {
            FbDialog.alert(
                context,
                "这份试卷还没有服务端版本。先在 Web 编辑器里发布，再回来导出打印版。",
            )
            return
        }
        val modes = PaperExportClient.Mode.entries
        FbDialog.list(
            context,
            title = paperName,
            message = "选择答案模式后生成 A4 PDF，可直接打印或分享。",
            items = modes.map { "${it.label} · ${it.description}" }.toTypedArray(),
        ) { index ->
            val mode = modes.getOrNull(index) ?: return@list
            run(context, scope, paperName, paperGid, mode)
        }
    }

    private fun run(
        context: Context,
        scope: CoroutineScope,
        paperName: String,
        paperGid: String,
        mode: PaperExportClient.Mode,
    ) {
        val session = CloudSync.load(context) ?: return
        val dialog = ProgressDialog(context, "正在生成${mode.label}…")
        dialog.show()
        scope.launch {
            val result = runCatching {
                PaperExportClient.exportPdf(
                    context = context.applicationContext,
                    session = session,
                    paperGid = paperGid,
                    mode = mode,
                ) { label -> dialog.update(label) }
            }
            dialog.dismiss()
            withContext(Dispatchers.Main) {
                result.onSuccess { file ->
                    if (CloudSync.load(context) != session) {
                        return@onSuccess
                    }
                    preview(context, scope, paperName, paperGid, mode, session, file)
                }.onFailure { error ->
                    if (error is CancellationException || CloudSync.load(context) != session) return@onFailure
                    FbDialog.alert(
                        context,
                        (error as? PaperExportClient.ExportException)?.message
                            ?: error.message
                            ?: "导出失败",
                    )
                }
            }
        }
    }

    /** Local page images only. No copy to shared storage, no automatic external viewer. */
    private fun preview(
        context: Context, scope: CoroutineScope, paperName: String, paperGid: String,
        mode: PaperExportClient.Mode, owner: CloudSync.Session, file: File,
    ) {
        fun dp(n: Int) = (n * context.resources.displayMetrics.density + .5f).toInt()
        val dialog = Dialog(context)
        var bitmap: Bitmap? = null
        var operation: Job? = null
        var ownership: Job? = null
        var page = 0
        var count = 0
        var fitWidth = false
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(context.getColor(R.color.fb_page_bg))
        }
        val bar = FbTitleBar(context).apply {
            setTitle("试卷打印预览")
            showBack(true)
            onBack = { dialog.dismiss() }
        }
        val caption = TextView(context).apply {
            text = "$paperName · ${mode.label}"
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(context.getColor(R.color.fb_text_secondary))
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        val image = ImageView(context).apply {
            adjustViewBounds = true
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = "PDF 预览"
        }
        val frame = FrameLayout(context).apply {
            addView(image, FrameLayout.LayoutParams(-1, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL))
        }
        val scroll = ScrollView(context).apply {
            addView(frame, LinearLayout.LayoutParams(-1, -2))
            setPadding(dp(12), dp(4), dp(12), dp(12))
            clipToPadding = false
        }
        val status = TextView(context).apply {
            textSize = 14f
            gravity = Gravity.CENTER
            setTextColor(context.getColor(R.color.fb_text_secondary))
        }
        fun navigation(label: String) = Button(context).apply {
            text = label; textSize = 14f; isAllCaps = false; isEnabled = false
            val states = arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf())
            setTextColor(ColorStateList(states, intArrayOf(context.getColor(R.color.fb_text_secondary), context.getColor(R.color.fb_primary))))
            backgroundTintList = ColorStateList(states, intArrayOf(context.getColor(R.color.fb_border), context.getColor(R.color.fb_primary_soft)))
        }
        val previous = navigation("上一页")
        val next = navigation("下一页")
        val controls = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(4))
            addView(previous, LinearLayout.LayoutParams(-2, dp(48)))
            addView(status, LinearLayout.LayoutParams(0, -1, 1f))
            addView(next, LinearLayout.LayoutParams(-2, dp(48)))
        }
        column.addView(bar, LinearLayout.LayoutParams(-1, context.resources.getDimensionPixelSize(R.dimen.fb_bar_h)))
        column.addView(caption, LinearLayout.LayoutParams(-1, -2))
        column.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        column.addView(controls, LinearLayout.LayoutParams(-1, -2))

        fun active(): Boolean {
            if (dialog.isShowing && CloudSync.load(context) == owner) return true
            if (dialog.isShowing) dialog.dismiss()
            return false
        }
        fun adjustWidth() {
            val width = scroll.width - scroll.paddingLeft - scroll.paddingRight
            if (width <= 0) return
            val availableHeight = (scroll.height - scroll.paddingTop - scroll.paddingBottom).coerceAtLeast(dp(100))
            val fit = bitmap?.let { (availableHeight.toDouble() * it.width / it.height).toInt() } ?: width
            val target = if (fitWidth) width else minOf(width, fit, dp(760))
            val params = image.layoutParams as FrameLayout.LayoutParams
            if (params.width != target.coerceAtLeast(1)) {
                params.width = target.coerceAtLeast(1)
                image.layoutParams = params
            }
        }
        fun load(target: Int) {
            if (!active() || operation?.isActive == true) return
            previous.isEnabled = false; next.isEnabled = false
            status.text = "正在读取第 $target 页…"
            operation = scope.launch {
                var rendered: Bitmap? = null
                try {
                    val result = withContext(Dispatchers.IO) {
                        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                            PdfRenderer(fd).use { renderer ->
                                require(target in 1..renderer.pageCount)
                                renderer.openPage(target - 1).use { pdf ->
                                    val scale = minOf(2.0, 1200.0 / pdf.width, 1600.0 / pdf.height)
                                    val b = Bitmap.createBitmap(
                                        maxOf(1, (pdf.width * scale).toInt()),
                                        maxOf(1, (pdf.height * scale).toInt()), Bitmap.Config.ARGB_8888,
                                    )
                                    try { b.eraseColor(Color.WHITE); pdf.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
                                    catch (e: Throwable) { b.recycle(); throw e }
                                    rendered = b
                                    renderer.pageCount to b
                                }
                            }
                        }
                    }
                    rendered = result.second
                    if (!active()) return@launch
                    image.setImageDrawable(null)
                    bitmap?.recycle()
                    bitmap = rendered
                    rendered = null
                    count = result.first; page = target
                    image.setImageBitmap(bitmap)
                    image.contentDescription = "第 $page 页 PDF 预览"
                    status.text = "$page / $count"
                    adjustWidth()
                    scroll.scrollTo(0, 0)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) {
                    if (active()) status.text = "无法读取此页，可用系统应用打开。"
                } finally {
                    rendered?.recycle()
                    if (dialog.isShowing && CloudSync.load(context) == owner) {
                        previous.isEnabled = page > 1
                        next.isEnabled = page in 1 until count
                    }
                }
            }
        }
        previous.setOnClickListener { load(page - 1) }
        next.setOnClickListener { load(page + 1) }
        bar.addIconAction(R.drawable.ic_fb_download, "用系统应用打开 PDF／打印") {
            if (active()) open(context, file)
        }
        bar.addIconAction(R.drawable.ic_fb_material_expand, "切换适页／适宽") {
            if (active()) { fitWidth = !fitWidth; adjustWidth() }
        }
        bar.addTextAction("答案") {
            if (active()) { dialog.dismiss(); show(context, scope, paperName, paperGid) }
        }
        scroll.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> adjustWidth() }
        dialog.setContentView(column)
        dialog.setOnDismissListener {
            operation?.cancel(); ownership?.cancel()
            image.setImageDrawable(null); bitmap?.recycle(); bitmap = null
        }
        dialog.show()
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(context.getColor(R.color.fb_page_bg)))
            clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
        }
        ownership = scope.launch {
            try {
                while (isActive && dialog.isShowing) {
                    if (!active()) break
                    delay(500)
                }
            } finally { if (dialog.isShowing) dialog.dismiss() }
        }
        load(1)
    }
    private fun open(context: Context, file: File) {
        val uri = runCatching {
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        }.getOrNull()
        if (uri == null) {
            FbDialog.alert(context, "无法读取生成的 PDF")
            return
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/pdf")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val opened = runCatching {
            context.startActivity(intent)
            true
        }.getOrDefault(false)
        if (!opened) {
            FbDialog.alert(context, "没有找到可以打开 PDF 的应用，可以先安装一个 PDF 阅读器。")
        }
    }

    /** 极简进度框：只显示一行文案，不可取消，避免用户在排版中途关掉导致状态错乱。 */
    private class ProgressDialog(context: Context, initialLabel: String) {

        private val labelView = TextView(context).apply {
            text = initialLabel
            setPadding(48, 40, 48, 40)
        }

        private val dialog = AlertDialog.Builder(context)
            .setView(
                LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(
                        ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
                            isIndeterminate = true
                        },
                        LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { topMargin = 40 },
                    )
                    addView(labelView)
                }
            )
            .setCancelable(false)
            .create()

        fun show() {
            runCatching { dialog.show() }
        }

        fun update(value: String) {
            labelView.post { if (dialog.isShowing) labelView.text = value }
        }

        fun dismiss() {
            runCatching { dialog.dismiss() }
        }
    }
}
