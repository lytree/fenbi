package com.lytree.qbank.ui.exam

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.ResponseSpec

/** 英语科目的专门输入辅助：识别英语题/卷、判分口径提示与占位文案。 */
object EnglishInput {
    fun isEnglishSubject(subject: String?): Boolean {
        val s = subject?.trim().orEmpty()
        if (s.isEmpty()) return false
        return s.contains("英语") || s.lowercase().contains("english")
    }

    fun isEnglishQuestion(q: Question, paperProfile: String?): Boolean =
        paperProfile?.trim()?.uppercase() == "ENGLISH" || isEnglishSubject(q.subject)

    /** 与题目规格一致：默认不区分大小写、忽略标点。 */
    fun judgeHint(spec: ResponseSpec?): String {
        val caseText = if (spec?.caseSensitive == true) "区分大小写" else "不区分大小写"
        val punctText = if (spec?.ignorePunctuation == false) "标点参与比较" else "忽略标点"
        return "判分：$caseText · $punctText"
    }

    fun writingPlaceholder(): String = "请填写英文答案，交卷后待人工评分。"

    fun blankPlaceholder(numeric: Boolean): String =
        if (numeric) "输入数值（可带单位）" else "输入英文答案"
}
