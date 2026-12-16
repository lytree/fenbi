package com.lytree.qbank.ui.calculation

import java.util.Locale
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToLong

/**
 * 基础计算的判题、格式化与容差（docs/18 §7）。
 *
 * - 除法默认保留 2 位小数，第 18 题保留 3 位；
 * - 第 18 题输入的是百分数，判题前先 ÷100；
 * - 精确题先按小数位四舍五入再比较，避免浮点误差。
 */
object CalculationJudge {

    /** 答案展示格式：固定小数位 */
    fun format(value: Double, decimals: Int): String =
        String.format(Locale.US, "%.${decimals}f", value)

    /** 清理输入里的空格、逗号、百分号 */
    fun clean(raw: String): String =
        raw.trim().replace(Regex("[,\uFF0C%\uFF05\\s]"), "")

    /**
     * 判定用户输入是否正确。
     *
     * @param raw 用户输入（键盘直接输入的字符串）
     */
    fun judge(raw: String, question: BasicQuestion): Boolean {
        val cleaned = clean(raw)
        if (cleaned.isEmpty() || cleaned == "-" || cleaned == "." || cleaned == "-.") return false
        var value = cleaned.toDoubleOrNull() ?: return false
        if (!value.isFinite()) return false
        if (question.percentInput) value /= 100.0

        val factor = 10.0.pow(question.decimals)
        val rounded = (value * factor).roundToLong() / factor
        val correct = (question.correctValue * factor).roundToLong() / factor

        return when (val tolerance = question.tolerance) {
            CalcTolerance.Exact -> abs(rounded - correct) < 1.0 / factor / 2
            is CalcTolerance.Percent ->
                rounded >= correct * (1 - tolerance.ratio) - 1e-9 &&
                    rounded <= correct * (1 + tolerance.ratio) + 1e-9
        }
    }

    /** 正确答案展示：按题型小数位格式化 */
    fun correctText(question: BasicQuestion): String =
        format(question.correctValue, question.decimals)
}
