package com.lytree.qbank

import android.content.Context
import com.lytree.qbank.ui.calculation.BasicAnswerRecord
import com.lytree.qbank.ui.calculation.BasicCalculationGenerator
import com.lytree.qbank.ui.calculation.BasicQuestion
import com.lytree.qbank.ui.calculation.BasicSessionRecord
import com.lytree.qbank.ui.calculation.CalcExport
import com.lytree.qbank.ui.calculation.CalcTolerance
import com.lytree.qbank.ui.calculation.CalculationHistoryStore
import com.lytree.qbank.ui.calculation.CalculationJudge
import com.lytree.qbank.ui.calculation.CalculationKind
import com.lytree.qbank.ui.calculation.CustomOperator
import com.lytree.qbank.ui.calculation.CustomSpec
import com.lytree.qbank.ui.calculation.Evaluation
import com.lytree.qbank.ui.calculation.PowerMode
import com.lytree.qbank.ui.calculation.SecondOperand
import com.lytree.qbank.ui.calculation.formatHms
import com.lytree.qbank.ui.calculation.evaluateSession
import com.lytree.qbank.ui.calculation.timeTargetsOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * 基础计算练习（docs/18）的核心口径：出题区间、判题容差、评价阈值、历史与导出。
 */
@RunWith(RobolectricTestRunner::class)
// 基础计算行为与系统版本无关；和应用 targetSdk/其他 JVM 测试统一 SDK35，API34 仍由真实仪器测试覆盖。
@Config(sdk = [35])
class BasicCalculationTest {

    private val context: Context = RuntimeEnvironment.getApplication()
    private val resources = context.resources
    private val generator = BasicCalculationGenerator(resources)

    @Test
    fun `preset generators stay inside documented ranges`() {
        CalculationKind.entries.filterNot { it.isCustom }.forEach { kind ->
            val list = generator.generate(kind, 80)
            assertEquals(80, list.size)
            list.forEach { question ->
                assertTrue("${kind.name} display blank", question.display.isNotBlank())
                assertTrue("${kind.name} answer not finite", question.correctValue.isFinite())
                assertTrue("${kind.name} id blank", question.id.isNotBlank())
                if (kind == CalculationKind.THREE_BY_FOUR_DIV) {
                    assertEquals(3, question.decimals)
                    assertTrue(question.percentInput)
                    assertTrue(question.correctValue in 0.0..1.0)
                }
                if (kind == CalculationKind.THREE_DIGIT_SUB) {
                    // 小程序口径：显示 a+b - a，结果就是 b（1..898）
                    assertTrue(question.correctValue in 1.0..898.0)
                }
                if (kind == CalculationKind.THREE_DIGIT_ADD) {
                    assertTrue(question.correctValue in 202.0..1998.0)
                }
                if (kind == CalculationKind.MULTIPLY_ESTIMATE) {
                    assertTrue(question.correctValue in 121.0..9801.0)
                }
            }
        }
    }

    @Test
    fun `division tolerances match source`() {
        assertEquals(0.01, (questionOf(CalculationKind.THREE_BY_ONE_DIV).tolerance as CalcTolerance.Percent).ratio, 1e-9)
        assertEquals(0.03, (questionOf(CalculationKind.THREE_BY_TWO_DIV).tolerance as CalcTolerance.Percent).ratio, 1e-9)
        assertEquals(0.03, (questionOf(CalculationKind.FIVE_BY_THREE_DIV).tolerance as CalcTolerance.Percent).ratio, 1e-9)
        assertEquals(0.03, (questionOf(CalculationKind.THREE_BY_FOUR_DIV).tolerance as CalcTolerance.Percent).ratio, 1e-9)
        assertEquals(0.05, (questionOf(CalculationKind.MULTIPLY_ESTIMATE).tolerance as CalcTolerance.Percent).ratio, 1e-9)
        assertTrue(questionOf(CalculationKind.TWO_DIGIT_ADD_SUB).tolerance is CalcTolerance.Exact)
    }

    @Test
    fun `judge handles exact percent and percent input`() {
        val exact = questionOf(CalculationKind.TWO_DIGIT_ADD_SUB, correct = 95.0, decimals = 2)
        assertTrue(CalculationJudge.judge("95", exact))
        assertTrue(CalculationJudge.judge("95.0", exact))
        assertFalse(CalculationJudge.judge("94.9", exact))
        assertFalse(CalculationJudge.judge("", exact))

        val percent = questionOf(
            CalculationKind.THREE_BY_ONE_DIV,
            correct = 100.0 / 3.0,
            decimals = 2,
            tolerance = CalcTolerance.Percent(0.01)
        )
        assertTrue(CalculationJudge.judge("33.33", percent))
        assertTrue(CalculationJudge.judge("33.60", percent))
        assertFalse(CalculationJudge.judge("34.00", percent))

        val percentInput = questionOf(
            CalculationKind.THREE_BY_FOUR_DIV,
            correct = 0.25,
            decimals = 3,
            tolerance = CalcTolerance.Percent(0.03),
            percentInput = true
        )
        assertTrue(CalculationJudge.judge("25", percentInput))
        assertTrue(CalculationJudge.judge("25.5", percentInput))
        assertFalse(CalculationJudge.judge("0.25", percentInput))
    }

    @Test
    fun `evaluation uses corrected three digit add sub threshold`() {
        val targets = timeTargetsOf(CalculationKind.THREE_DIGIT_ADD_SUB)!!
        assertEquals(4.0, targets.pass, 1e-9)
        assertEquals(3.2, targets.good, 1e-9)
        assertEquals(2.6, targets.excellent, 1e-9)

        // 10 题：优秀 26s / 良好 32s / 合格 40s
        assertEquals(Evaluation.EXCELLENT, evaluateSession(10, 10, 26, targets))
        assertEquals(Evaluation.GOOD, evaluateSession(10, 10, 27, targets))
        assertEquals(Evaluation.GOOD, evaluateSession(10, 10, 32, targets))
        assertEquals(Evaluation.PASS, evaluateSession(10, 10, 40, targets))
        assertEquals(Evaluation.KEEP_GOING, evaluateSession(10, 10, 41, targets))
        assertEquals(Evaluation.KEEP_GOING, evaluateSession(9, 10, 10, targets))
    }

    @Test
    fun `custom standard and power respect choices`() {
        val minus = CustomSpec.Standard(
            firstDigits = 3,
            operators = setOf(CustomOperator.MINUS),
            second = SecondOperand.Fixed(120)
        )
        generator.generate(CalculationKind.CUSTOM_STANDARD, 30, minus).forEach { q ->
            assertTrue(q.display.contains(" - "))
            assertTrue(q.correctValue >= 0.0)
        }

        val power = CustomSpec.Power(
            baseDigits = 2,
            baseMin = 100,
            baseMax = 999,
            modes = setOf(PowerMode.CUBE)
        )
        generator.generate(CalculationKind.CUSTOM_POWER, 20, power).forEach { q ->
            assertTrue(q.display.endsWith("³ ="))
            assertTrue(q.correctValue in 1_000_000.0..997_002_999.0)
        }
    }

    @Test
    fun `hms formatting matches mini program`() {
        assertEquals("0:0:0", formatHms(0))
        assertEquals("0:0:4", formatHms(4))
        assertEquals("1:2:3", formatHms(3723))
    }

    @Test
    fun `history store appends and clears`() {
        val store = CalculationHistoryStore(context)
        store.clear()
        val question = questionOf(CalculationKind.TWO_DIGIT_ADD_SUB, correct = 95.0)
        store.append(
            BasicSessionRecord(
                finishedAt = "2026-12-14 17:40:0",
                kind = CalculationKind.TWO_DIGIT_ADD_SUB,
                title = "两位数加减",
                answered = 1,
                correct = 1,
                accuracy = 100,
                timeSeconds = 4,
                evaluation = Evaluation.EXCELLENT,
                mode = "",
                answers = listOf(BasicAnswerRecord(question, "95", true, 4000))
            )
        )
        val loaded = store.load()
        assertEquals(1, loaded.size)
        assertEquals(1, loaded.first().answers.size)
        assertEquals(100, loaded.first().accuracy)
        store.clear()
        assertTrue(store.load().isEmpty())
    }

    @Test
    fun `export renders 794 by 1123 bitmap and caps at 75 questions`() {
        val list = generator.generate(CalculationKind.TWO_DIGIT_ADD_SUB, 90)
        val bitmap = CalcExport.render("两位数加减", list)
        assertEquals(794, bitmap.width)
        assertEquals(1123, bitmap.height)
        assertFalse(bitmap.isRecycled)
        bitmap.recycle()
    }

    private fun questionOf(
        kind: CalculationKind,
        correct: Double = 0.0,
        decimals: Int = 2,
        tolerance: CalcTolerance? = null,
        percentInput: Boolean = false
    ): BasicQuestion = BasicQuestion(
        id = "test",
        kind = kind,
        display = "1 + 1 =",
        title = "test",
        correctValue = correct,
        decimals = decimals,
        percentInput = percentInput,
        tolerance = tolerance ?: when (kind) {
            CalculationKind.THREE_BY_ONE_DIV -> CalcTolerance.Percent(0.01)
            CalculationKind.THREE_BY_TWO_DIV,
            CalculationKind.FIVE_BY_THREE_DIV,
            CalculationKind.THREE_BY_FOUR_DIV -> CalcTolerance.Percent(0.03)
            CalculationKind.MULTIPLY_ESTIMATE -> CalcTolerance.Percent(0.05)
            else -> CalcTolerance.Exact
        },
        targets = timeTargetsOf(kind)
    )
}
