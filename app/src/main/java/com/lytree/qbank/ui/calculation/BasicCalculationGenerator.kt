package com.lytree.qbank.ui.calculation

import android.content.res.Resources
import com.lytree.qbank.R
import java.util.Locale
import kotlin.math.pow
import kotlin.random.Random

/**
 * 基础计算出题器（docs/18 §6）。
 *
 * 所有随机区间、符号、容差都按小程序源码口径还原；题型标题走字符串资源，
 * 自定义题型在此拼出「2位数+2位数」这类可读标题。
 */
class BasicCalculationGenerator(private val res: Resources) {

    private var seed = 0

    fun generate(
        kind: CalculationKind,
        count: Int,
        custom: CustomSpec? = null
    ): List<BasicQuestion> {
        val safeCount = count.coerceIn(1, 100)
        return List(safeCount) {
            when (kind) {
                CalculationKind.CUSTOM_STANDARD ->
                    generateCustomStandard(custom as? CustomSpec.Standard ?: CustomSpec.Standard())

                CalculationKind.CUSTOM_POWER ->
                    generateCustomPower(custom as? CustomSpec.Power ?: CustomSpec.Power())

                else -> generatePreset(kind)
            }
        }
    }

    /** 自定义配置的可读标题（选择页 / 历史 chip 用） */
    fun describe(spec: CustomSpec): String = when (spec) {
        is CustomSpec.Standard -> standardTitle(
            spec,
            spec.operators.firstOrNull() ?: CustomOperator.PLUS
        )

        is CustomSpec.Power -> powerTitle(
            spec,
            spec.modes.firstOrNull() ?: PowerMode.SQUARE
        )
    }

    // ---------------------------------------------------------------- 预设题型

    private fun generatePreset(kind: CalculationKind): BasicQuestion {
        val title = res.getString(kind.titleRes)
        return when (kind) {
            CalculationKind.TWO_DIGIT_ADD_SUB -> {
                val a = rand(11, 99)
                val b = rand(11, 99)
                binary(kind, title, a, b, if (a > b) "-" else "+")
            }

            CalculationKind.THREE_DIGIT_ADD -> {
                val a = rand(101, 999)
                val b = rand(101, 999)
                binary(kind, title, a, b, "+")
            }

            CalculationKind.THREE_DIGIT_SUB -> {
                // 小程序：b=rand(1,898)，a=rand(101,999-b)，显示 a+b 作被减数、a 作减数，结果恒为 b
                val b = rand(1, 898)
                val a = rand(101, 999 - b)
                binary(kind, title, a + b, a, "-")
            }

            CalculationKind.TWO_BY_ONE -> {
                val a = rand(11, 99)
                val b = rand(2, 9)
                binary(kind, title, a, b, "×")
            }

            CalculationKind.TWO_BY_TWO -> {
                val a = rand(11, 99)
                val b = rand(11, 99)
                binary(kind, title, a, b, "×")
            }

            CalculationKind.THREE_BY_ONE_DIV -> {
                val a = rand(101, 999)
                val b = rand(2, 9)
                binary(kind, title, a, b, "÷", CalcTolerance.Percent(0.01))
            }

            CalculationKind.THREE_BY_ONE -> {
                val a = rand(100, 999)
                val b = rand(2, 9)
                binary(kind, title, a, b, "×")
            }

            CalculationKind.MULTI_ADD -> {
                val a = rand(10, 99)
                val b = rand(10, 99)
                val c = rand(10, 99)
                val d = rand(10, 99)
                val value = (a + b + c + d).toDouble()
                BasicQuestion(
                    id = nextId(),
                    kind = kind,
                    display = "$a + $b + $c + $d =",
                    title = title,
                    correctValue = value,
                    decimals = 2,
                    percentInput = false,
                    tolerance = CalcTolerance.Exact,
                    targets = timeTargetsOf(kind)
                )
            }

            CalculationKind.THREE_DIGIT_ADD_SUB -> {
                val a = rand(101, 999)
                val b = rand(101, 999)
                binary(kind, title, a, b, if (a > b) "-" else "+")
            }

            CalculationKind.THREE_BY_TWO_DIV -> {
                val a = rand(101, 999)
                val b = rand(11, 99)
                binary(kind, title, a, b, "÷", CalcTolerance.Percent(0.03))
            }

            CalculationKind.ROUND_HUNDRED_SUB -> {
                var a = 100
                var b = rand(30, 89)
                val t = rand(1, 4)
                val s = rand(1, 8)
                if (t != 1) {
                    a += 100 * s
                    b += 100 * s
                }
                binary(kind, title, a, b, "-")
            }

            CalculationKind.TWO_BY_ELEVEN -> {
                val a = rand(11, 99)
                binary(kind, title, a, 11, "×")
            }

            CalculationKind.TWO_BY_FIFTEEN -> {
                val a = rand(11, 99)
                binary(kind, title, a, 15, "×")
            }

            CalculationKind.MULTIPLY_ESTIMATE -> {
                val a = rand(11, 99)
                val b = rand(11, 99)
                binary(kind, title, a, b, "×", CalcTolerance.Percent(0.05))
            }

            CalculationKind.FIVE_BY_THREE_DIV -> {
                val a = rand(10001, 99999)
                val b = rand(101, 999)
                binary(kind, title, a, b, "÷", CalcTolerance.Percent(0.03))
            }

            CalculationKind.MIXED_ADD_SUB -> {
                val a = randomMagnitude()
                val b = randomMagnitude()
                binary(kind, title, a, b, if (Random.nextBoolean()) "+" else "-")
            }

            CalculationKind.THREE_BY_FOUR_DIV -> {
                val a = rand(101, 999)
                val b = rand(1000, 9999)
                binary(
                    kind = kind,
                    title = title,
                    a = a,
                    b = b,
                    op = "÷",
                    tolerance = CalcTolerance.Percent(0.03),
                    decimals = 3,
                    percentInput = true
                )
            }

            CalculationKind.CUSTOM_STANDARD,
            CalculationKind.CUSTOM_POWER -> error("自定义题型不走预设分支")
        }
    }

    private fun randomMagnitude(): Int = when (rand(1, 3)) {
        1 -> rand(10, 99)
        2 -> rand(100, 999)
        else -> rand(1000, 9999)
    }

    // ---------------------------------------------------------------- 自定义标准运算

    private fun generateCustomStandard(spec: CustomSpec.Standard): BasicQuestion {
        val firstRange = digitsRange(spec.firstDigits)
        var a = rand(firstRange.first, firstRange.last)
        val op = spec.operators.randomOrNull() ?: CustomOperator.PLUS
        var b = secondValue(spec.second, op)
        if (op == CustomOperator.MINUS && a < b) {
            val swap = a
            a = b
            b = swap
        }

        val (value, tolerance) = when (op) {
            CustomOperator.PLUS -> (a + b).toDouble() to CalcTolerance.Exact
            CustomOperator.MINUS -> (a - b).toDouble() to CalcTolerance.Exact
            CustomOperator.TIMES -> (a * b).toDouble() to CalcTolerance.Percent(0.05)
            CustomOperator.DIVIDE -> {
                val divisor = if (b == 0) 1 else b
                (a.toDouble() / divisor) to CalcTolerance.Percent(0.03)
            }
        }
        val title = standardTitle(spec, op)
        return BasicQuestion(
            id = nextId(),
            kind = CalculationKind.CUSTOM_STANDARD,
            display = "$a ${op.symbol} $b =",
            title = title,
            correctValue = value,
            decimals = 2,
            percentInput = false,
            tolerance = tolerance,
            targets = null
        )
    }

    private fun secondValue(second: SecondOperand, op: CustomOperator): Int = when (second) {
        is SecondOperand.Digits -> {
            val range = digitsRange(second.digits)
            rand(range.first, range.last)
        }

        is SecondOperand.Fixed -> second.value.coerceIn(1, 999)
        is SecondOperand.Range -> {
            val min = second.min.coerceAtLeast(1)
            val max = second.max.coerceAtLeast(min)
            rand(min, max)
        }
    }

    private fun standardTitle(spec: CustomSpec.Standard, op: CustomOperator): String {
        val first = res.getString(R.string.calc_custom_title_first_fmt, spec.firstDigits)
        val second = when (val s = spec.second) {
            is SecondOperand.Digits -> res.getString(R.string.calc_custom_title_first_fmt, s.digits)
            is SecondOperand.Fixed -> s.value.toString()
            is SecondOperand.Range -> res.getString(R.string.calc_custom_title_range_fmt, s.min, s.max)
        }
        val symbol = if (spec.operators.size > 1) {
            spec.operators.joinToString("") { it.symbol }
        } else {
            op.symbol
        }
        return first + symbol + second
    }

    // ---------------------------------------------------------------- 自定义幂运算

    private fun generateCustomPower(spec: CustomSpec.Power): BasicQuestion {
        val base = if (spec.baseMin != null || spec.baseMax != null) {
            val min = (spec.baseMin ?: 1).coerceAtLeast(1)
            val max = (spec.baseMax ?: 9999).coerceAtLeast(min)
            rand(min, max)
        } else {
            val range = digitsRange(spec.baseDigits)
            rand(range.first, range.last)
        }
        val mode = spec.modes.randomOrNull() ?: PowerMode.SQUARE
        val value = base.toDouble().pow(mode.exponent)
        return BasicQuestion(
            id = nextId(),
            kind = CalculationKind.CUSTOM_POWER,
            display = "$base${if (mode == PowerMode.SQUARE) "²" else "³"} =",
            title = powerTitle(spec, mode),
            correctValue = value,
            decimals = 0,
            percentInput = false,
            tolerance = CalcTolerance.Exact,
            targets = null
        )
    }

    private fun powerTitle(spec: CustomSpec.Power, mode: PowerMode): String {
        val suffix = if (spec.modes.size > 1) {
            res.getString(R.string.calc_power_mixed)
        } else {
            res.getString(mode.labelRes)
        }
        return if (spec.baseMin != null || spec.baseMax != null) {
            res.getString(
                R.string.calc_custom_title_power_range_fmt,
                spec.baseMin ?: 1,
                spec.baseMax ?: 9999,
                suffix
            )
        } else {
            res.getString(R.string.calc_custom_title_power_digits_fmt, spec.baseDigits, suffix)
        }
    }

    // ---------------------------------------------------------------- 基础工具

    private fun binary(
        kind: CalculationKind,
        title: String,
        a: Int,
        b: Int,
        op: String,
        tolerance: CalcTolerance = CalcTolerance.Exact,
        decimals: Int = 2,
        percentInput: Boolean = false
    ): BasicQuestion {
        val value = when (op) {
            "+" -> (a + b).toDouble()
            "-" -> (a - b).toDouble()
            "×" -> (a * b).toDouble()
            "÷" -> a.toDouble() / b
            else -> 0.0
        }
        return BasicQuestion(
            id = nextId(),
            kind = kind,
            display = "$a $op $b =",
            title = title,
            correctValue = value,
            decimals = decimals,
            percentInput = percentInput,
            tolerance = tolerance,
            targets = timeTargetsOf(kind)
        )
    }

    private fun digitsRange(digits: Int): IntRange = when (digits.coerceIn(1, 4)) {
        1 -> 1..9
        2 -> 10..99
        3 -> 100..999
        else -> 1000..9999
    }

    private fun rand(min: Int, max: Int): Int {
        if (max <= min) return min
        return Random.nextInt(min, max + 1)
    }

    private fun nextId(): String {
        seed += 1
        return String.format(Locale.US, "basic-%d-%d", System.nanoTime(), seed)
    }
}
