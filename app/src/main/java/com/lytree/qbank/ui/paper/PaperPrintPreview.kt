package com.lytree.qbank.ui.paper

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.content.FileProvider
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.PaperExportClient
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 试卷「打印版 / 整页预览」（docs/25 §7、Task 8）。
 *
 * 只做只读查看：选答案模式 → 让服务端排版 → 下载 PDF 到私有缓存 → 交给系统 PDF 阅读器。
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
                    FbDialog.confirm(
                        context,
                        message = "${mode.label}已生成（${file.length() / 1024} KB），保存在应用私有缓存。用系统应用打开？",
                        okText = "打开",
                        cancelText = "稍后",
                        onOk = { open(context, file) },
                    )
                }.onFailure { error ->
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
            runCatching { labelView.text = value }
        }

        fun dismiss() {
            runCatching { dialog.dismiss() }
        }
    }
}
