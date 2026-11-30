package com.lytree.qbank.ui.calculation

import android.content.res.Resources
import com.lytree.qbank.R
import java.util.Locale
import kotlin.math.floor
import kotlin.math.sqrt
import kotlin.random.Random

/**
 * 速算出题器，逻辑对齐 Web 版 calculation.ts。
 *
 * 四类题的共同约束：
 * - 选择题的四个选项必须互不相同，正确答案位置随机；
 * - 填空的正确答案非负，除法必须整除；
 * - 解析文案统一走 string 资源，避免中文散落在代码里。
 */
class CalculationGenerator(private val res: Resources) {

    private data class FractionRow(val n: Int, val d: Int, val pct: Double)

    private data class EstimateRow(val pct: Double, val text: String, val frac: String)

    private data class Step(val op: CustomOperator, val b: Double, val result: Double)

    private val fractionTable = listOf(
        FractionRow(1, 2, 50.0),
        FractionRow(1, 3, 33.3),
        FractionRow(1, 4, 25.0),
        FractionRow(1, 5, 20.0),
        FractionRow(1, 6, 16.7),
        FractionRow(1, 7, 14.3),
        FractionRow(1, 8, 12.5),
        FractionRow(1, 9, 11.1),
        FractionRow(1, 11, 9.1),
        FractionRow(1, 12, 8.3),
        FractionRow(1, 13, 7.7),
        FractionRow(1, 14, 7.1),
        FractionRow(1, 15, 6.7),
        FractionRow(1, 16, 6.3),
        FractionRow(1, 17, 5.9),
        FractionRow(1, 18, 5.6),
        FractionRow(1, 19, 5.3),
        FractionRow(1, 20, 5.0),
        FractionRow(2, 7, 28.6),
        FractionRow(3, 7, 42.9),
        FractionRow(4, 7, 57.1),
        FractionRow(5, 7, 71.4),
        FractionRow(6, 7, 85.7),
        FractionRow(3, 8, 37.5),
        FractionRow(5, 8, 62.5),
        FractionRow(7, 8, 87.5),
        FractionRow(5, 6, 83.3)
    )

    private val estimateTable = listOf(
        EstimateRow(12.5, "12.5%", "1/8"),
        EstimateRow(16.7, "16.7%", "1/6"),
        EstimateRow(20.0, "20%", "1/5"),
        EstimateRow(25.0, "25%", "1/4"),
        EstimateRow(33.3, "33.3%", "1/3"),
        EstimateRow(37.5, "37.5%", "3/8"),
        EstimateRow(40.0, "40%", "2/5"),
        EstimateRow(62.5, "62.5%", "5/8"),
        EstimateRow(75.0, "75%", "3/4"),
        EstimateRow(87.5, "87.5%", "7/8")
    )

    private var seed = 0

    fun generate(config: CalculationConfig): List<CalculationQuestion> {
        val count = config.count.coerceIn(1, 100)
        return List(count) {
            when (config.mode) {
                CalculationMode.CHAIN -> generateChainQuestion()
                CalculationMode.ESTIMATE -> generateEstimateQuestion()
                CalculationMode.CUSTOM -> generateCustomQuestion(
                    config.custom ?: CustomCalculationOptions()
                )
                CalculationMode.FRACTION_PERCENT -> generateFractionQuestion()
            }
        }
    }

    // ---------------------------------------------------------------- 百化分

    private fun generateFractionQuestion(): CalculationQuestion {
        val item = fractionTable.random()
        val correct = "${formatNumber(item.pct, 1)}%"
        val candidates = fractionTable
            .filter { it !== item }
            .shuffled()
            .take(3)
            .map { "${formatNumber(it.pct, 1)}%" }
        val (options, correctIndex) = buildChoiceOptions(correct, candidates)

        return CalculationQuestion(
            id = nextId(),
            mode = CalculationMode.FRACTION_PERCENT,
            prompt = "${item.n}/${item.d} ≈ ?",
            answerType = AnswerType.CHOICE,
            options = options,
            correctIndex = correctIndex,
            correctValue = item.pct,
            unit = "%",
            explanation = res.getString(
                R.string.calc_explain_fraction,
                "${item.n}/${item.d}",
                correct
            )
        )
    }

    // ---------------------------------------------------------------- 资料估算

    private fun generateEstimateQuestion(): CalculationQuestion {
        val base = estimateTable.random()
        val value = randInt(120, 9800)
        val raw = value * base.pct / 100
        val digits = if (raw >= 100) 1 else 2
        val correct = formatNumber(raw, digits)
        val candidates = listOf(
            formatNumber(raw * 0.8, digits),
            formatNumber(raw * 1.2, digits),
            formatNumber(raw * 1.1, digits),
            formatNumber(raw * 0.9, digits)
        )
        val (options, correctIndex) = buildChoiceOptions(correct, candidates)

        return CalculationQuestion(
            id = nextId(),
            mode = CalculationMode.ESTIMATE,
            prompt = "$value × ${base.text} ≈ ?",
            answerType = AnswerType.CHOICE,
            options = options,
            correctIndex = correctIndex,
            correctValue = correct.toDoubleOrNull() ?: raw,
            tolerance = 0.01,
            explanation = res.getString(
                R.string.calc_explain_estimate,
                base.text,
                base.frac,
                value.toString(),
                base.text,
                correct
            )
        )
    }

    // ---------------------------------------------------------------- 隔空运算

    private fun generateChainQuestion(): CalculationQuestion {
        val operandCount = if (Random.nextDouble() < 0.65) 2 else 3
        val operators = CustomOperator.entries.toList()
        val (expression, value) = buildExpression(
            operators = operators,
            operandCount = operandCount,
            operandGen = { op -> if (op == CustomOperator.TIMES) randInt(2, 9) else randInt(12, 99) },
            maxValue = 1_000_000.0
        )
        val valueText = formatNumber(value, 2)

        return CalculationQuestion(
            id = nextId(),
            mode = CalculationMode.CHAIN,
            prompt = "$expression = ?",
            answerType = AnswerType.INPUT,
            correctValue = value,
            tolerance = 0.01,
            explanation = res.getString(R.string.calc_explain_chain, expression, valueText)
        )
    }

    // ---------------------------------------------------------------- 自定义速算

    private fun generateCustomQuestion(options: CustomCalculationOptions): CalculationQuestion {
        val operators = options.operators.ifEmpty { CustomOperator.entries.toList() }
        val min = when (options.digits) {
            1 -> 1
            2 -> 10
            else -> 100
        }
        val max = when (options.digits) {
            1 -> 9
            2 -> 99
            else -> 999
        }
        val operandGen: (CustomOperator) -> Int = { op ->
            if (op == CustomOperator.TIMES) randInt(2, minOf(max, 99)) else randInt(min, max)
        }
        val (expression, value, steps) = buildExpression(
            operators = operators,
            operandCount = options.operands,
            operandGen = operandGen,
            maxValue = 10_000_000.0
        )
        val valueText = formatNumber(value, 2)
        val explanation = if (steps.isEmpty()) {
            res.getString(R.string.calc_explain_custom_direct, expression, valueText)
        } else {
            res.getString(R.string.calc_explain_custom_steps, steps.joinToString("；"))
        }

        return CalculationQuestion(
            id = nextId(),
            mode = CalculationMode.CUSTOM,
            prompt = "$expression = ?",
            answerType = AnswerType.INPUT,
            correctValue = value,
            tolerance = 0.01,
            explanation = explanation
        )
    }

    // ---------------------------------------------------------------- 选项 / 表达式

    /**
     * 四个互不相同的选项：先用给定候选，不够再按倍数 / 偏移扰动补齐，
     * 最后打乱并把正确答案的位置一起带回去。
     */
    private fun buildChoiceOptions(correct: String, candidates: List<String>): Pair<List<String>, Int> {
        val seen = LinkedHashSet<String>()
        seen.add(correct)
        val extra = mutableListOf<String>()

        for (candidate in candidates) {
            if (extra.size >= 3) break
            if (candidate.isNotEmpty() && seen.add(candidate)) extra.add(candidate)
        }

        val suffix = if (correct.endsWith("%")) "%" else ""
        val numeric = correct.replace("%", "").replace(",", "").toDoubleOrNull() ?: 0.0
        val digits = if (correct.contains('.')) 1 else 0
        val factors = listOf(1.1, 0.9, 0.8, 1.2, 0.75, 1.25)
        for (factor in factors) {
            if (extra.size >= 3) break
            val candidate = formatNumber(numeric * factor, digits) + suffix
            if (seen.add(candidate)) extra.add(candidate)
        }

        var offset = 2
        while (extra.size < 3 && numeric.isFinite() && offset < 100) {
            val candidate = formatNumber(numeric + offset, 0) + suffix
            if (seen.add(candidate)) extra.add(candidate)
            offset += 1
        }

        val options = (listOf(correct) + extra).shuffled()
        return options to options.indexOf(correct)
    }

    /** 选一个能整除当前值的除数（≤ max） */
    private fun pickDivisor(value: Double, max: Int): Int? {
        if (value <= 1) return null
        val divisors = mutableListOf<Int>()
        val limit = minOf(max, floor(sqrt(value)).toInt())

        for (i in 2..limit) {
            if (value % i == 0.0) {
                divisors.add(i)
                val other = value / i
                if (other != i.toDouble() && other <= max) divisors.add(other.toInt())
            }
        }
        return divisors.takeIf { it.isNotEmpty() }?.random()
    }

    /**
     * 选一步运算：优先选能保持结果非负、且落在 maxValue 内的；
     * 都凑不出来时退化成加法，保证出题不失败。
     */
    private fun pickStep(
        operators: List<CustomOperator>,
        current: Double,
        operandGen: (CustomOperator) -> Int,
        maxValue: Double
    ): Step {
        for (op in operators.shuffled()) {
            repeat(20) {
                val b = operandGen(op).toDouble()
                if (!b.isFinite() || b <= 0.0) return@repeat

                if (op == CustomOperator.DIVIDE) {
                    // 除数要落在这一步生成的数字范围内，避免出现 5000 ÷ 1000 这种超出题面量级的式子
                    val divisor = pickDivisor(current, b.toInt())
                    if (divisor != null) return Step(op, divisor.toDouble(), current / divisor)
                    return@repeat
                }

                val result = when (op) {
                    CustomOperator.PLUS -> current + b
                    CustomOperator.MINUS -> current - b
                    CustomOperator.TIMES -> current * b
                    CustomOperator.DIVIDE -> current / b
                }
                if (result >= 0 && result <= maxValue) return Step(op, b, result)
            }
        }

        val fallback = operandGen(CustomOperator.PLUS).toDouble()
        return Step(CustomOperator.PLUS, fallback, current + fallback)
    }

    /** 组装表达式，三步时给前两步加括号，和 Web 版一致 */
    private fun buildExpression(
        operators: List<CustomOperator>,
        operandCount: Int,
        operandGen: (CustomOperator) -> Int,
        maxValue: Double
    ): Triple<String, Double, List<String>> {
        var value = operandGen(CustomOperator.PLUS).toDouble()
        val parts = mutableListOf(numberText(value))
        val steps = mutableListOf<String>()

        for (i in 1 until operandCount) {
            val step = pickStep(operators, value, operandGen, maxValue)
            parts.add(step.op.symbol)
            parts.add(numberText(step.b))
            steps.add(
                res.getString(
                    R.string.calc_step_fmt,
                    numberText(value),
                    step.op.symbol,
                    numberText(step.b),
                    numberText(step.result)
                )
            )
            value = step.result
        }

        var expression = parts[0]
        var i = 1
        while (i < parts.size) {
            val segment = "${parts[i]} ${parts[i + 1]}"
            expression = if (i == 3) "($expression $segment)" else "$expression $segment"
            i += 2
        }
        return Triple(expression, value, steps)
    }

    private fun numberText(value: Double): String {
        return if (value % 1.0 == 0.0) value.toLong().toString() else formatNumber(value, 2)
    }

    private fun randInt(min: Int, max: Int): Int = Random.nextInt(min, max + 1)

    private fun nextId(): String {
        seed += 1
        return String.format(Locale.US, "calc-%d-%d", System.nanoTime(), seed)
    }
}
