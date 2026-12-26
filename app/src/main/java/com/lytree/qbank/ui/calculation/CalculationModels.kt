package com.lytree.qbank.ui.calculation

import androidx.annotation.StringRes
import com.lytree.qbank.R

/** 自定义运算可选的运算符 */
enum class CustomOperator(val symbol: String) {
    PLUS("+"),
    MINUS("-"),
    TIMES("×"),
    DIVIDE("÷")
}

/** 基础计算题型，顺序与选择页九宫格 / 小程序 `tihao` 一致 */
enum class CalculationKind(@StringRes val titleRes: Int) {
    TWO_DIGIT_ADD_SUB(R.string.calc_kind_two_digit_add_sub),
    ROUND_HUNDRED_SUB(R.string.calc_kind_round_hundred_sub),
    THREE_DIGIT_ADD(R.string.calc_kind_three_digit_add),
    THREE_DIGIT_SUB(R.string.calc_kind_three_digit_sub),
    THREE_DIGIT_ADD_SUB(R.string.calc_kind_three_digit_add_sub),
    MULTI_ADD(R.string.calc_kind_multi_add),
    MIXED_ADD_SUB(R.string.calc_kind_mixed_add_sub),
    TWO_BY_ONE(R.string.calc_kind_two_by_one),
    THREE_BY_ONE(R.string.calc_kind_three_by_one),
    TWO_BY_ELEVEN(R.string.calc_kind_two_by_eleven),
    TWO_BY_FIFTEEN(R.string.calc_kind_two_by_fifteen),
    TWO_BY_TWO(R.string.calc_kind_two_by_two),
    THREE_BY_ONE_DIV(R.string.calc_kind_three_by_one_div),
    THREE_BY_TWO_DIV(R.string.calc_kind_three_by_two_div),
    MULTIPLY_ESTIMATE(R.string.calc_kind_multiply_estimate),
    FIVE_BY_THREE_DIV(R.string.calc_kind_five_by_three_div),
    THREE_BY_FOUR_DIV(R.string.calc_kind_three_by_four_div),
    CUSTOM_STANDARD(R.string.calc_kind_custom),
    CUSTOM_POWER(R.string.calc_kind_custom_power);

    val isCustom: Boolean
        get() = this == CUSTOM_STANDARD || this == CUSTOM_POWER
}

/** 题量模式：快速 10 / 正常 15 / 自定义 5–100 */
enum class SessionSize(val fixedCount: Int) {
    FAST(10),
    NORMAL(15),
    CUSTOM(-1)
}

/** 键盘顺序 */
enum class KeyboardMode {
    NORMAL,
    REVERSED,
    RANDOM;

    fun next(): KeyboardMode = entries[(ordinal + 1) % entries.size]
}

/** 自定义标准运算的第二个数生成方式 */
sealed interface SecondOperand {
    data class Digits(val digits: Int) : SecondOperand
    data class Fixed(val value: Int) : SecondOperand
    data class Range(val min: Int, val max: Int) : SecondOperand
}

/** 幂运算的幂次 */
enum class PowerMode(val exponent: Int, val labelRes: Int) {
    SQUARE(2, R.string.calc_power_square),
    CUBE(3, R.string.calc_power_cube)
}

/** 自定义题型配置 */
sealed interface CustomSpec {
    data class Standard(
        val firstDigits: Int = 2,
        val operators: Set<CustomOperator> = setOf(CustomOperator.PLUS),
        val second: SecondOperand = SecondOperand.Digits(2)
    ) : CustomSpec

    data class Power(
        val baseDigits: Int = 2,
        val baseMin: Int? = null,
        val baseMax: Int? = null,
        val modes: Set<PowerMode> = setOf(PowerMode.SQUARE)
    ) : CustomSpec
}

/** 判题容差 */
sealed interface CalcTolerance {
    data object Exact : CalcTolerance
    data class Percent(val ratio: Double) : CalcTolerance
}

/** 评价时间线（秒/题） */
data class TimeTargets(val pass: Double, val good: Double, val excellent: Double)

/** 用时评价 */
enum class Evaluation(@StringRes val labelRes: Int) {
    EXCELLENT(R.string.calc_eval_excellent),
    GOOD(R.string.calc_eval_good),
    PASS(R.string.calc_eval_pass),
    KEEP_GOING(R.string.calc_eval_keep_going)
}

/** 一道基础计算题 */
data class BasicQuestion(
    val id: String,
    val kind: CalculationKind,
    /** 已在出题器拼好的题面，如「37 + 58 =」 */
    val display: String,
    /** 题型标题，自定义时是「2位数+2位数」这类描述 */
    val title: String,
    val correctValue: Double,
    /** 答案小数位：除法 2 位，第 18 题 3 位 */
    val decimals: Int,
    /** 第 18 题按百分数输入，判题时 ÷100 */
    val percentInput: Boolean,
    val tolerance: CalcTolerance,
    val targets: TimeTargets?
)

/** 一次基础计算作答记录 */
data class BasicAnswerRecord(
    val question: BasicQuestion,
    val userAnswer: String,
    val isCorrect: Boolean,
    val durationMs: Long,
    val skipped: Boolean = false,
    val durationKnown: Boolean = true,
    val correctKnown: Boolean = true,
    val correctDisplay: String? = null,
    val targetMs: Long? = question.targets?.pass?.times(1000)?.let { Math.round(it) }
)

/** 一次基础计算练习记录 */
data class BasicSessionRecord(
    val finishedAt: String,
    val kind: CalculationKind,
    val title: String,
    val answered: Int,
    val correct: Int,
    val accuracy: Int,
    val timeSeconds: Long,
    val evaluation: Evaluation,
    val mode: String,
    val answers: List<BasicAnswerRecord>,
    val studyGid: String? = null,
    val studyState: String = "legacy",
    val accuracyKnown: Boolean = true,
    val durationKnown: Boolean = true,
    val gradeAvailable: Boolean = true
)

/** 按题型取评价阈值（秒/题） */
fun timeTargetsOf(kind: CalculationKind): TimeTargets? = when (kind) {
    CalculationKind.TWO_DIGIT_ADD_SUB,
    CalculationKind.ROUND_HUNDRED_SUB -> TimeTargets(2.8, 2.2, 1.8)

    CalculationKind.THREE_DIGIT_ADD,
    CalculationKind.THREE_DIGIT_SUB,
    CalculationKind.TWO_BY_ONE,
    CalculationKind.THREE_BY_ONE_DIV,
    CalculationKind.TWO_BY_ELEVEN,
    CalculationKind.TWO_BY_FIFTEEN -> TimeTargets(3.8, 3.0, 2.4)

    CalculationKind.THREE_BY_ONE -> TimeTargets(6.0, 5.0, 4.0)
    CalculationKind.THREE_DIGIT_ADD_SUB -> TimeTargets(4.0, 3.2, 2.6)
    CalculationKind.MIXED_ADD_SUB -> TimeTargets(4.2, 3.4, 2.8)
    CalculationKind.MULTIPLY_ESTIMATE -> TimeTargets(4.8, 4.0, 3.2)

    CalculationKind.TWO_BY_TWO,
    CalculationKind.MULTI_ADD,
    CalculationKind.THREE_BY_TWO_DIV,
    CalculationKind.FIVE_BY_THREE_DIV,
    CalculationKind.THREE_BY_FOUR_DIV -> TimeTargets(9.0, 7.5, 6.0)

    CalculationKind.CUSTOM_STANDARD,
    CalculationKind.CUSTOM_POWER -> null
}

/** 时:分:秒（不补零，与小程序 `0:0:4` 一致） */
fun formatHms(seconds: Long): String {
    val safe = seconds.coerceAtLeast(0)
    return "${safe / 3600}:${(safe % 3600) / 60}:${safe % 60}"
}

/** 评价：只有全对才按时间给档，否则「加油」 */
fun evaluateSession(correct: Int, answered: Int, timeSeconds: Long, targets: TimeTargets?): Evaluation {
    if (answered <= 0 || correct < answered || targets == null) return Evaluation.KEEP_GOING
    val pass = targets.pass * answered
    val good = targets.good * answered
    val excellent = targets.excellent * answered
    val seconds = timeSeconds.toDouble()
    return when {
        seconds <= excellent -> Evaluation.EXCELLENT
        seconds <= good -> Evaluation.GOOD
        seconds <= pass -> Evaluation.PASS
        else -> Evaluation.KEEP_GOING
    }
}
