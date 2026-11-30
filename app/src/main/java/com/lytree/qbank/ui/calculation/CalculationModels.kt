package com.lytree.qbank.ui.calculation

import com.lytree.qbank.R
import java.util.Locale

/** 速算模式 */
enum class CalculationMode {
    FRACTION_PERCENT,
    CHAIN,
    ESTIMATE,
    CUSTOM
}

/** 自定义速算可选的运算符 */
enum class CustomOperator(val symbol: String) {
    PLUS("+"),
    MINUS("-"),
    TIMES("×"),
    DIVIDE("÷")
}

/** 自定义速算配置：运算符 / 运算个数 / 数字位数 */
data class CustomCalculationOptions(
    val operators: List<CustomOperator> = CustomOperator.entries.toList(),
    val operands: Int = 2,
    val digits: Int = 2
)

/** 一轮练习的配置 */
data class CalculationConfig(
    val mode: CalculationMode,
    val count: Int,
    val custom: CustomCalculationOptions? = null
)

enum class AnswerType {
    CHOICE,
    INPUT
}

/** 一道速算题 */
data class CalculationQuestion(
    val id: String,
    val mode: CalculationMode,
    val prompt: String,
    val answerType: AnswerType,
    val options: List<String> = emptyList(),
    val correctIndex: Int = -1,
    val correctValue: Double = 0.0,
    val tolerance: Double = 0.01,
    val unit: String = "",
    val explanation: String
)

/** 一题的作答记录 */
data class CalculationAnswerRecord(
    val question: CalculationQuestion,
    val userAnswer: String,
    val isCorrect: Boolean,
    val durationMs: Long
)

/** 模式名称文案 */
fun modeLabelRes(mode: CalculationMode): Int = when (mode) {
    CalculationMode.FRACTION_PERCENT -> R.string.calc_mode_fraction
    CalculationMode.CHAIN -> R.string.calc_mode_chain
    CalculationMode.ESTIMATE -> R.string.calc_mode_estimate
    CalculationMode.CUSTOM -> R.string.calc_mode_custom
}

/** 模式说明文案 */
fun modeDescRes(mode: CalculationMode): Int = when (mode) {
    CalculationMode.FRACTION_PERCENT -> R.string.calc_mode_fraction_desc
    CalculationMode.CHAIN -> R.string.calc_mode_chain_desc
    CalculationMode.ESTIMATE -> R.string.calc_mode_estimate_desc
    CalculationMode.CUSTOM -> R.string.calc_mode_custom_desc
}

/** 作答方式文案 */
fun modeAnswerRes(mode: CalculationMode): Int = when (mode) {
    CalculationMode.FRACTION_PERCENT, CalculationMode.ESTIMATE -> R.string.calc_answer_choice
    CalculationMode.CHAIN, CalculationMode.CUSTOM -> R.string.calc_answer_input
}

/** 去掉多余的小数 0：50.0 → 50，33.30 → 33.3 */
fun formatNumber(value: Double, digits: Int = 1): String {
    val fixed = String.format(Locale.US, "%.${digits}f", value)
    if (!fixed.contains('.')) return fixed
    return fixed.trimEnd('0').trimEnd('.')
}

/** 填空判题：忽略空格、逗号、百分号，允许 0.01 的误差 */
fun isInputCorrect(question: CalculationQuestion, rawValue: String): Boolean {
    val cleaned = rawValue.trim().replace(Regex("[,\\uFF0C%\\uFF05\\s]"), "")
    if (cleaned.isEmpty()) return false
    val value = cleaned.toDoubleOrNull() ?: return false
    if (!value.isFinite()) return false
    return kotlin.math.abs(value - question.correctValue) <= question.tolerance
}

/** 标准答案文本：选择题取正确选项，填空按两位小数格式化 */
fun correctAnswerText(question: CalculationQuestion): String {
    if (question.answerType == AnswerType.CHOICE) {
        return question.options.getOrElse(question.correctIndex) { "" }
    }
    return formatNumber(question.correctValue, 2) + question.unit
}
