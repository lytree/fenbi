package com.lytree.qbank.ui

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.widget.Toast
import com.lytree.qbank.data.ai.AiInvalidSettings
import com.lytree.qbank.data.ai.AiSettings
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.databinding.ActivityAiSettingsBinding

class AiSettingsActivity : Activity() {
    private lateinit var b: ActivityAiSettingsBinding
    private lateinit var store: AiSettingsStore
    private var loaded: AiSettings? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityAiSettingsBinding.inflate(layoutInflater)
        setContentView(b.root)
        store = AiSettingsStore(this)
        val current = store.load()
        loaded = current
        b.titleBar.setTitle("AI 初评设置")
        b.titleBar.onBack = { finish() }
        b.editBaseUrl.setText(current.baseUrl)
        b.editModel.setText(current.model)
        b.checkWifiOnly.isChecked = current.wifiOnly
        b.checkMaterial.isChecked = current.sendMaterialByDefault
        b.editApiKey.hint = if (current.hasApiKey) "已保存 Key；留空保持不变" else "填写 API Key"
        b.tvStatus.text = if (current.hasApiKey) "已保存加密 API Key；可留空继续使用。" else "尚未保存 API Key。"
        b.btnSave.setOnClickListener { confirmIfInsecureHttp() }
        b.btnClearKey.setOnClickListener { confirmClearKey() }
    }

    private fun readInput(): AiSettings {
        val old = loaded ?: AiSettings()
        return AiSettings(
            baseUrl = b.editBaseUrl.text?.toString().orEmpty().trim(),
            model = b.editModel.text?.toString().orEmpty().trim(),
            apiKey = b.editApiKey.text?.toString(),
            timeoutSec = old.timeoutSec,
            wifiOnly = b.checkWifiOnly.isChecked,
            sendMaterialByDefault = b.checkMaterial.isChecked,
            apiKeyRef = old.apiKeyRef,
            allowInsecureHttp = old.allowInsecureHttp
        )
    }

    private fun confirmIfInsecureHttp() {
        val input = readInput()
        val isHttp = input.baseUrl.trim().lowercase().startsWith("http://")
        if (isHttp && !input.allowInsecureHttp) {
            AlertDialog.Builder(this)
                .setTitle("使用 HTTP 明文地址？")
                .setMessage("题目、答案和 API Key 将以明文传输，可能被网络中间方读取。仅在你完全信任该服务和网络时继续。")
                .setPositiveButton("我了解风险，继续") { _, _ -> save(input.copy(allowInsecureHttp = true)) }
                .setNegativeButton("取消", null)
                .show()
        } else {
            save(input)
        }
    }

    private fun save(input: AiSettings) {
        try {
            input.validateForRequest(requireApiKey = false)
            if (input.baseUrl.isBlank() || input.model.isBlank()) {
                throw AiInvalidSettings("服务地址和模型不能为空")
            }
            if (!input.hasApiKey) throw AiInvalidSettings("请填写 API Key；如已清除，请重新输入")
            store.save(input)
            loaded = store.load()
            b.editApiKey.setText("")
            b.editApiKey.hint = "已保存 Key；留空保持不变"
            b.tvStatus.text = "设置已保存。AI 仅提供建议，最终分由人工确认。"
            setResult(RESULT_OK)
            Toast.makeText(this, "AI 设置已保存", Toast.LENGTH_SHORT).show()
        } catch (e: AiInvalidSettings) {
            b.tvStatus.text = e.message
            Toast.makeText(this, e.message, Toast.LENGTH_LONG).show()
        } catch (e: Exception) {
            Toast.makeText(this, e.message ?: "保存失败", Toast.LENGTH_LONG).show()
        }
    }

    private fun confirmClearKey() {
        AlertDialog.Builder(this)
            .setTitle("清除已保存的 API Key？")
            .setMessage("清除后 AI 初评不可用，已保存的 AI 建议和人工评分不受影响。")
            .setPositiveButton("清除") { _, _ ->
                store.clearApiKey()
                loaded = loaded?.copy(apiKeyRef = null, apiKey = null)
                b.editApiKey.setText("")
                b.editApiKey.hint = "填写 API Key"
                b.tvStatus.text = "API Key 已清除。"
            }
            .setNegativeButton("取消", null)
            .show()
    }
}
