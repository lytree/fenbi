package com.lytree.qbank.ui.settings

import com.lytree.qbank.ui.*

import android.content.Context
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.view.isVisible
import com.lytree.qbank.data.ai.AiSettings
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.databinding.DialogAiSettingsBinding

/** AI 接入设置：服务端统一网关或自定义直连；直连密钥交给 Keystore 加密保存。 */
object AiSettingsDialog {

    fun show(context: Context) {
        val b = DialogAiSettingsBinding.inflate(android.view.LayoutInflater.from(context))
        val store = AiSettingsStore(context)
        val current = store.load()
        b.etAiBaseUrl.setText(current.baseUrl)
        b.etAiModel.setText(current.model)
        b.cbAllowHttp.isChecked = current.allowInsecureHttp
        b.rbAiSourceServer.isChecked = current.useServerGateway
        b.rbAiSourceDirect.isChecked = !current.useServerGateway

        fun renderSource() {
            val server = b.rbAiSourceServer.isChecked
            b.boxAiDirect.isVisible = !server
            b.tvAiServerHint.isVisible = server
        }
        b.rgAiSource.setOnCheckedChangeListener { _, _ -> renderSource() }
        renderSource()

        val dialog = AlertDialog.Builder(context)
            .setTitle("AI 设置")
            .setView(b.root)
            .setPositiveButton("保存", null)
            .setNegativeButton("取消", null)
            .create()

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val server = b.rbAiSourceServer.isChecked
                val baseUrl = b.etAiBaseUrl.text?.toString()?.trim().orEmpty()
                val model = b.etAiModel.text?.toString()?.trim().orEmpty()
                val key = b.etAiKey.text?.toString()?.trim().orEmpty()
                val settings = current.copy(
                    baseUrl = baseUrl,
                    model = model,
                    apiKey = key.takeIf { it.isNotBlank() } ?: current.apiKey,
                    allowInsecureHttp = b.cbAllowHttp.isChecked,
                    source = if (server) AiSettings.SOURCE_SERVER else AiSettings.SOURCE_DIRECT,
                )
                try {
                    settings.validateForRequest(requireApiKey = false)
                    store.save(settings)
                    Toast.makeText(
                        context,
                        if (server) "已切换为服务端 AI；请先登录云同步" else "AI 设置已保存",
                        Toast.LENGTH_SHORT,
                    ).show()
                    dialog.dismiss()
                } catch (e: Exception) {
                    Toast.makeText(context, e.message ?: "保存失败", Toast.LENGTH_LONG).show()
                }
            }
        }
        dialog.show()
    }
}
