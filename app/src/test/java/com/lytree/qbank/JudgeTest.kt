package com.lytree.qbank

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.NumberSpec
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.ReviewStatus
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JudgeTest {

    private fun q(
        type: QuestionType,
        answer: String,
        score: Double = 10.0,
        responseJson: String = "",
        keywords: String = ""
    ) = Question(
        id = 1L, type = type, stem = "题干", answer = answer,
        score = score, responseJson = responseJson, keywords = keywords
    )

    @Test
    fun rubric_only_subjective_enters_review() {
        val question = q(QuestionType.SUBJECTIVE, "").copy(
            gradingJson = """{"mode":"rubric","rubric":[{"id":"p1","text":"要点","maxScore":10}]}"""
        )
        assertTrue(Judge.hasStandard(question))
        val result = Judge.judge(question, "作答")
        assertFalse(result.pending)
        assertTrue(result.pendingReview)
        assertFalse(Judge.hasStandard(question.copy(gradingJson = question.gradingJson.replace("10", "9"))))
    }

    @Test
    fun correct_rate_denominator_excludes_blank_pending_and_pending_review() {
        val base = Judge.judge(q(QuestionType.SINGLE, "B"), "B")
        val results = listOf(
            base.copy(correct = true, partial = false),
            base.copy(correct = false, partial = true, userAnswer = "A"),
            base.copy(correct = false, partial = false, userAnswer = "C"),
            base.copy(correct = false, partial = false, userAnswer = ""),
            base.copy(correct = false, partial = false, pending = true, userAnswer = "A"),
            base.copy(correct = false, partial = false, pendingReview = true, userAnswer = "主观"),
        )
        val summary = Judge.summarize(results)
        assertEquals(1, summary.correct)
        assertEquals(1, summary.partial)
        assertEquals(1, summary.wrong)
        // 1 / (1 正确 + 1 部分 + 1 错误)；未答、缺答案、待评不进分母
        assertEquals(1.0 / 3.0, summary.correctRate, 0.0001)
    }

    @Test
    fun choice_and_judge_history_policy_is_unchanged() {
        val single = q(QuestionType.SINGLE, "B")
        assertTrue(Judge.judge(single, "B").correct)
        assertFalse(Judge.judge(single, "A").correct)

        val multi = q(QuestionType.MULTI, "A,B,C")
        assertEquals(0.0, Judge.judge(multi, "A,B").earned, 0.0001)
        val multiPartial = Judge.judge(multi, "A,B", Policy(multiPartial = true))
        assertEquals(2.0 / 3.0 * 10.0, multiPartial.earned, 0.0001)
        assertTrue(multiPartial.partial)
        assertEquals(0.0, Judge.judge(multi, "A,D", Policy(multiPartial = true)).earned, 0.0001)

        val uncertain = q(QuestionType.UNCERTAIN, "A,B,C")
        assertEquals(5.0, Judge.judge(uncertain, "A,B").earned, 0.0001)
        assertEquals(0.0, Judge.judge(uncertain, "A,D").earned, 0.0001)
        assertEquals(0.0, Judge.judge(uncertain, "A,B", Policy(uncertainPartial = false)).earned, 0.0001)

        val judge = q(QuestionType.TRUE_FALSE, "T")
        assertTrue(Judge.judge(judge, "正确").correct)
        assertTrue(Judge.judge(judge, "√").correct)
        assertFalse(Judge.judge(judge, "正确", Policy(judgeLenient = false)).correct)
    }

    @Test
    fun three_blanks_never_fall_back_to_first_blank() {
        val question = q(QuestionType.FILL, "甲||乙|乙乙||丙", score = 9.0)
        val firstAndThird = Judge.judge(
            question, "",
            state = AnswerState.blanks(1, listOf("甲", "", "丙"))
        )
        assertEquals(6.0, firstAndThird.earned, 0.0001)
        assertTrue(firstAndThird.partial)
        assertFalse(firstAndThird.correct)

        val onlyFirst = Judge.judge(
            question, "",
            state = AnswerState.blanks(1, listOf("甲", "", ""))
        )
        assertEquals(3.0, onlyFirst.earned, 0.0001)

        val all = Judge.judge(
            question, "",
            state = AnswerState.blanks(1, listOf("甲", "乙乙", "丙"))
        )
        assertEquals(9.0, all.earned, 0.0001)
        assertTrue(all.correct)

        val wrongSecond = Judge.judge(
            question, "",
            state = AnswerState.blanks(1, listOf("甲", "甲", "丙"))
        )
        assertEquals(6.0, wrongSecond.earned, 0.0001)

        val noPartial = Judge.judge(
            question, "", Policy(fillPartial = false),
            AnswerState.blanks(1, listOf("甲", "", "丙"))
        )
        assertEquals(0.0, noPartial.earned, 0.0001)
    }

    @Test
    fun numeric_tolerance_units_fullwidth_scientific_and_invalid_values() {
        val response = ResponseSpec(
            kind = "number",
            expectedCount = 1,
            number = NumberSpec(
                toleranceAbs = 0.01,
                toleranceRel = 0.001,
                toleranceMode = "abs_or_rel",
                unit = "m",
                unitRequired = true,
                unitAliases = mapOf("米" to "m")
            )
        ).toJson().toString()
        val numeric = q(QuestionType.FILL, "10.00", responseJson = response)

        fun grade(raw: String) = Judge.judge(numeric, raw)

        assertTrue(grade("１０．００５m").correct)
        assertTrue("米/m 在明确别名表内", grade("10.005米").correct)
        assertTrue("绝对误差边界应通过", grade("10.01m").correct)
        assertFalse("超过绝对误差且相对误差也不足", grade("10.02m").correct)
        assertFalse("缺单位", grade("10.00").correct)
        assertFalse("错误单位", grade("10.00cm").correct)
        assertFalse("NaN", grade("NaN m").correct)
        assertFalse("Infinity", grade("Infinity m").correct)
        assertFalse("非数字/代数表达式", grade("x+1 m").correct)

        val scientific = numeric.copy(answer = "1e3", responseJson = ResponseSpec(
            kind = "number",
            number = NumberSpec(toleranceRel = 0.01, toleranceMode = "rel")
        ).toJson().toString())
        assertTrue(Judge.judge(scientific, "1.005e3").correct)
        assertFalse(Judge.judge(scientific, "1.02e3").correct)

        val fraction = scientific.copy(answer = "1/2")
        assertTrue(Judge.judge(fraction, "0.5").correct)
        assertFalse(Judge.judge(fraction, "1/0").correct)
    }

    @Test
    fun match_and_order_reject_invalid_ids_and_support_optional_partial() {
        val match = q(QuestionType.MATCH, "l1=r1;l2=r2;l3=r3", score = 6.0)
        val all = Judge.judge(match, "", state = AnswerState.match(1, mapOf("l1" to "r1", "l2" to "r2", "l3" to "r3")))
        assertTrue(all.correct)
        assertEquals(6.0, all.earned, 0.0001)

        val oneWrong = Judge.judge(match, "", state = AnswerState.match(1, mapOf("l1" to "r1", "l2" to "r9", "l3" to "r3")))
        assertFalse(oneWrong.correct)
        assertEquals(0.0, oneWrong.earned, 0.0001)
        val partial = Judge.judge(
            match, "", Policy(matchPartial = true),
            AnswerState.match(1, mapOf("l1" to "r1", "l2" to "r9", "l3" to "r3"))
        )
        assertEquals(4.0, partial.earned, 0.0001)
        val duplicateRight = Judge.judge(
            match, "", Policy(matchPartial = true),
            AnswerState.match(1, mapOf("l1" to "r1", "l2" to "r1"))
        )
        assertEquals(0.0, duplicateRight.earned, 0.0001)

        val order = q(QuestionType.ORDER, "a,b,c,d", score = 8.0)
        val correct = Judge.judge(order, "", state = AnswerState.order(1, listOf("a", "b", "c", "d")))
        assertTrue(correct.correct)
        val twoPositions = Judge.judge(
            order, "", Policy(orderPartial = true),
            AnswerState.order(1, listOf("a", "c", "b", "d"))
        )
        assertEquals(4.0, twoPositions.earned, 0.0001)
        val duplicate = Judge.judge(order, "", state = AnswerState.order(1, listOf("a", "a", "c", "d")))
        assertEquals(0.0, duplicate.earned, 0.0001)
        val unknown = Judge.judge(order, "", state = AnswerState.order(1, listOf("a", "b", "c", "x")))
        assertFalse(unknown.correct)
    }

    @Test
    fun subjective_is_pending_review_and_zero_confirmed_is_not_null() {
        val subjective = q(QuestionType.SUBJECTIVE, "参考答案", score = 20.0, keywords = "要点")
        val pending = Judge.judge(subjective, "我的作答包含要点")
        assertTrue(pending.pendingReview)
        assertFalse(pending.pending)
        assertNull(pending.selfEarned)
        assertEquals(ReviewStatus.PENDING_REVIEW.code, pending.reviewStatus)
        assertEquals(0, Judge.summarize(listOf(pending)).wrong)

        val confirmedZero = pending.copy(
            pendingReview = false,
            reviewStatus = ReviewStatus.CONFIRMED.code,
            selfEarned = 0.0,
            correct = false
        )
        assertEquals(0.0, confirmedZero.effectiveEarned, 0.0001)
        val confirmedFull = confirmedZero.copy(selfEarned = 20.0, correct = true, partial = false)
        assertEquals(20.0, confirmedFull.effectiveEarned, 0.0001)

        val autoJson = com.lytree.qbank.data.model.GradingSpec(
            mode = com.lytree.qbank.data.model.GradingMode.AUTO,
            keywordHintsOnly = false
        ).let { spec ->
            org.json.JSONObject().put("version", 1).put("mode", spec.mode.code)
                .put("keywordHintsOnly", false).toString()
        }
        val explicitAuto = subjective.copy(gradingJson = autoJson)
        assertTrue("默认即使用户旧设置为 true，未显式 AUTO 也仍待评", Judge.judge(explicitAuto, "作答", Policy()).pendingReview)
        val auto = Judge.judge(explicitAuto, "作答包含要点", Policy(subjectivePartial = true))
        assertFalse(auto.pendingReview)
        assertEquals(20.0, auto.earned, 0.0001)

        val missingKey = q(QuestionType.SUBJECTIVE, "", keywords = "")
        val pendingKey = Judge.judge(missingKey, "作答")
        assertTrue(pendingKey.pending)
        assertFalse(pendingKey.pendingReview)
    }

    @Test
    fun summary_separates_pending_review_pending_key_and_final_score() {
        val objective = q(QuestionType.SINGLE, "A", score = 10.0)
        val subjective = q(QuestionType.SUBJECTIVE, "参考", score = 20.0)
        val missing = q(QuestionType.SINGLE, "", score = 30.0)
        val results = listOf(
            Judge.judge(objective, "A"),
            Judge.judge(subjective, "长文"),
            Judge.judge(missing, "B"),
            Judge.judge(objective.copy(id = 2), "")
        )
        val summary = Judge.summarize(results)
        assertEquals(4, summary.total)
        assertEquals(1, summary.pendingKey)
        assertEquals(1, summary.pendingReview)
        assertEquals(0, summary.wrong)
        assertEquals(1, summary.correct)
        assertEquals(1, summary.blank)
        assertEquals("待评主观题仍计入试卷满分；仅缺答案的 30 分被排除", 40.0, summary.scoredFullScore, 0.0001)
        assertEquals(10.0, summary.provisionalScore, 0.0001)
        assertNull(summary.finalScore)

        val confirmed = results.mapIndexed { index, result ->
            if (index == 1) result.copy(
                pendingReview = false,
                reviewStatus = ReviewStatus.CONFIRMED.code,
                selfEarned = 12.0,
                earned = 12.0,
                partial = true
            ) else result
        }.filterIndexed { index, _ -> index != 2 }
        val confirmedSummary = Judge.summarize(confirmed)
        assertEquals(12.0, confirmedSummary.confirmedSubjectiveScore, 0.0001)
        assertEquals(22.0, confirmedSummary.score, 0.0001)
        assertEquals(40.0, confirmedSummary.fullScore, 0.0001)
        assertEquals(22.0, confirmedSummary.finalScore!!, 0.0001)
    }
}
