package com.lytree.qbank.data.ai

import android.content.Context
import com.lytree.qbank.data.cloud.CloudSync

/**
 * Device-local defaults isolated by the active learning account/server.
 * Android's local question-bank grouping is the imported set. No temporary
 * choice is persisted; cross-service configuration exchange is separate.
 */
class AiReportModeStore(context: Context) {
    private val prefs = context.getSharedPreferences("ai_report_modes_v3", Context.MODE_PRIVATE)
    private val owner = CloudSync.load(context)?.let {
        AiSuggestion.answerFingerprint(it.baseUrl + "\n" + (it.accountId ?: it.identifier))
    } ?: "local"

    private fun key(scope: String, id: String = "") = "$owner:$scope:${AiSuggestion.answerFingerprint(id)}"
    private fun value(scope: String, id: String = "") = AiReportMode.parse(prefs.getString(key(scope,id), "").orEmpty())
    fun resolve(temporary: AiReportMode?, bankId: String, subject: String): AiReportMode = AiReportMode.resolve(
        temporary, bankId.takeIf { it.isNotBlank() }?.let { value("bank", it) },
        subject.takeIf { it.isNotBlank() }?.let { value("subject", it) },
        value("global")
    )
    fun set(scope: String, id: String, mode: AiReportMode?) {
        require(scope in setOf("global", "bank", "subject"))
        require(scope == "global" || id.isNotBlank())
        val edit = prefs.edit()
        if (mode == null) edit.remove(key(scope,id)) else edit.putString(key(scope,id),mode.code)
        edit.apply()
    }
}