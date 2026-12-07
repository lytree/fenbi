package com.lytree.qbank.ui

import android.app.Dialog
import android.content.Context
import android.widget.Toast
import com.lytree.qbank.data.ai.AiException
import com.lytree.qbank.data.ai.AiExplainClient
import com.lytree.qbank.data.ai.CloudAi
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.DialogAiExplainBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * AI 单题解析与连续追问。
 *
 * 只在用户主动打开时发送当前题；API Key 由 [AiSettingsStore] 从 Keystore 读取，
 * 不进入界面、日志或备份。生成结果可以一键写回题目解析。
 */
object AiExplainDialog {

    fun show(
        context: Context,
        question: Question,
        onSave: (String) -> Unit,
    ): Dialog {
        val b = DialogAiExplainBinding.inflate(android.view.LayoutInflater.from(context))
        val dialog = Dialog(context)
        dialog.setContentView(b.root)
        dialog.window?.setLayout(
            android.view.ViewGroup.LayoutParams.MATCH_PARENT,
            android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
        )
        dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        val history = ArrayList<AiExplainClient.Message>()
        val output = StringBuilder()
        var busy = false

        fun render(text: String) {
            // AI 的讲解里常带 `$...$`：含公式时交给 MathRenderer（SVG → RaTeX → 原始 TeX），
            // 纯文字仍用可选中复制的 TextView。两条路径字号与边距一致，切换不跳版。
            b.aiOutputRich.removeAllViews()
            if (text.isNotBlank() && MathRenderer.containsFormula(text)) {
                val view = MathRenderer.buildParagraph(context, text, false, 15f, 6f)
                // 公式 Span 没有文字层，读屏仍需要原始文本
                view.contentDescription = text
                b.aiOutputRich.addView(view)
                b.aiOutputRich.visibility = android.view.View.VISIBLE
                b.tvAiOutput.visibility = android.view.View.GONE
                b.tvAiOutput.text = ""
                return
            }
            b.aiOutputRich.visibility = android.view.View.GONE
            b.tvAiOutput.visibility = android.view.View.VISIBLE
            b.tvAiOutput.text = text
        }

        fun setBusy(value: Boolean, label: String = "") {
            busy = value
            b.btnAiSend.isEnabled = !value
            b.btnAiSave.isEnabled = !value
            b.etAiFollowUp.isEnabled = !value
            b.btnAiSend.text = if (value) "请求中…" else "发送追问"
            if (label.isNotBlank()) {
                b.tvAiHint.text = label
            }
        }

        fun request(followUp: String?) {
            if (busy) return
            setBusy(true, "正在请求 AI…")
            if (followUp != null) {
                output.append("\n\n问：").append(followUp).append("\n")
                render(output.toString())
            } else if (output.isEmpty()) {
                render("正在生成讲解…")
            }
            scope.launch {
                try {
                    val store = AiSettingsStore(context)
                    val settings = withContext(Dispatchers.IO) { store.load() }
                    val answer = if (settings.useServerGateway) {
                        CloudAi(context).explain(
                            question,
                            history.map { CloudAi.Message(it.role, it.content) },
                            followUp,
                        )
                    } else {
                        val key = withContext(Dispatchers.IO) { store.loadApiKey() }.orEmpty()
                        AiExplainClient(context, settings, key).explain(question, history, followUp)
                    }
                    if (followUp != null) {
                        history += AiExplainClient.Message("user", followUp)
                    } else {
                        history += AiExplainClient.Message(
                            "user",
                            "请讲解这道题：${question.stem.take(500)}",
                        )
                    }
                    history += AiExplainClient.Message("assistant", answer)
                    output.append(if (output.isEmpty()) "" else "\n").append(answer)
                    render(output.toString())
                    b.tvAiHint.text = if (settings.useServerGateway) {
                        "由中心服务端统一接入 AI；结果仅作参考。"
                    } else {
                        "讲解内容会发送到你配置的 AI 服务；结果仅作参考。"
                    }
                } catch (e: Exception) {
                    if (e is kotlinx.coroutines.CancellationException) throw e
                    val message = e.message ?: "AI 请求失败"
                    b.tvAiHint.text = "请求失败：$message"
                    if (output.isEmpty()) {
                        render(
                            "无法生成 AI 解析。\n\n$message\n\n" +
                                "请到「设置 → AI 解析」切换服务端 AI，或检查自定义接口与 API Key。",
                        )
                    }
                } finally {
                    setBusy(false)
                }
            }
        }

        b.btnAiSend.setOnClickListener {
            val text = b.etAiFollowUp.text?.toString()?.trim().orEmpty()
            if (text.isEmpty()) {
                Toast.makeText(context, "先输入追问内容", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            b.etAiFollowUp.setText("")
            request(text)
        }
        b.btnAiSave.setOnClickListener {
            val text = output.toString().trim()
            if (text.isEmpty() || text.startsWith("正在生成") || text.startsWith("无法生成")) {
                Toast.makeText(context, "还没有可保存的讲解", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            onSave(text)
            Toast.makeText(context, "已保存到本题解析", Toast.LENGTH_SHORT).show()
            dialog.dismiss()
        }
        b.btnAiClose.setOnClickListener { dialog.dismiss() }
        dialog.setOnDismissListener { scope.cancel() }

        dialog.show()
        request(null)
        return dialog
    }
}
