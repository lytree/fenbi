package com.lytree.qbank.engine

import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.GradingMode
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.NumberSpec
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.ReviewStatus
import org.json.JSONObject
import kotlin.math.abs

/**
 * 判题计分规则。不同机构口径不同，这里把差异点全部收敛到 [Policy]，
 * 用户可在设置里切换，试卷本身不绑定规则。
 */
data class Policy(
    /** 多选题：少选是否给部分分（参考应用口径为"多选、少选、错选均不得分"） */
    val multiPartial: Boolean = false,
    /** 不定项：少选是否给部分分（国考常见口径为"少选每个正确项得 0.5 分"） */
    val uncertainPartial: Boolean = true,
    /** 不定项少选时的单空得分率 */
    val uncertainPartialRatio: Double = 0.5,
    /** 填空题：漏填部分是否给部分分；关闭时只有全对才得分 */
    val fillPartial: Boolean = true,
    /** 仅用于用户显式启用的“按要点自动计分”；默认关闭，不作为 AI/语义评分。 */
    val subjectivePartial: Boolean = false,
    /** 判断题是否允许"对/错/√/×"多种写法 */
    val judgeLenient: Boolean = true,
    /** 配对是否按正确映射比例给分；false = 全对才得分。 */
    val matchPartial: Boolean = false,
    /** 排序是否按位置正确片段比例给分；false = 完全一致才得分。 */
    val orderPartial: Boolean = false
) {
    companion object {
        val DEFAULT = Policy()
    }
}

/** 判题引擎：选择保持历史口径；复杂响应使用结构化 payload；主观题默认人工确认。 */
object Judge {

    fun hasStandard(q: Question): Boolean =
        q.answer.isNotBlank() || (q.type == QuestionType.SUBJECTIVE &&
            (q.keywords.isNotBlank() || hasCompleteRubric(q)))

    private fun hasCompleteRubric(q: Question): Boolean = runCatching {
        if (!q.score.isFinite() || q.score <= 0.0) return false
        val rows = JSONObject(q.gradingJson).optJSONArray("rubric") ?: return false
        if (rows.length() !in 1..80) return false
        val ids = mutableSetOf<String>()
        var total = 0.0
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: return false
            val id = (row.opt("id") as? String)?.trim().orEmpty()
            val text = (row.opt("text") as? String)?.trim().orEmpty().ifBlank {
                (row.opt("label") as? String)?.trim().orEmpty()
            }
            val max = (row.opt("maxScore") as? Number)?.toDouble() ?: return false
            if (id.isBlank() || id.length > 160 || !ids.add(id) || text.isBlank() ||
                text.length > 4000 || !max.isFinite() || max <= 0.0) return false
            total += max
        }
        abs(total - q.score) <= 1e-7
    }.getOrDefault(false)

    fun judge(
        q: Question,
        userAnswer: String,
        policy: Policy = Policy.DEFAULT,
        state: AnswerState? = null
    ): AnswerResult {
        val full = q.score.coerceAtLeast(0.0)
        val ua = if (q.type == QuestionType.FILL) fillAnswerSummary(q, userAnswer, state) else userAnswer.trim()
        val base = AnswerResult(q, ua, 0.0, full, false, false, answerState = state)

        if (!hasStandard(q)) {
            return base.copy(pending = true, reviewStatus = null, selfEarned = null)
        }

        return when (q.type) {
            QuestionType.SINGLE -> judgeChoice(q, ua, full, policy, multi = false, state)
            QuestionType.MULTI -> judgeChoice(q, ua, full, policy, multi = true, state)
            QuestionType.UNCERTAIN -> judgeChoice(q, ua, full, policy, multi = null, state)
            QuestionType.TRUE_FALSE -> judgeTrueFalse(q, ua, full, policy, state)
            QuestionType.FILL -> judgeFill(q, ua, full, policy, state)
            QuestionType.SUBJECTIVE -> judgeSubjective(q, ua, full, policy, state)
            QuestionType.MATCH -> judgeMatch(q, ua, full, policy, state)
            QuestionType.ORDER -> judgeOrder(q, ua, full, policy, state)
        }
    }

    /** Keep positional blanks, but never count a separators-only response as answered. */
    internal fun fillAnswerSummary(q: Question, raw: String, state: AnswerState?): String {
        val structured = ResponsePayloads.blanks(state)
        if (structured != null) {
            if (structured.none { it.isNotBlank() }) return ""
            return raw.trim().ifBlank { structured.joinToString("||") }
        }
        val response = ResponseSpec.fromJson(q.responseJson)
        val count = response?.expectedCount?.takeIf { it > 0 } ?: BlankAnswerCodec.splitStandard(q.answer).size
        val trimmed = raw.trim()
        if (count > 1 && trimmed.split('|', '；', ';', '\n').all { it.isBlank() }) return ""
        return trimmed
    }

    private fun judgeChoice(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        multi: Boolean?,
        state: AnswerState?
    ): AnswerResult {
        val correctKeys = q.answerKeys()
        val userKeys = choiceKeys(if (state != null && state.payload is String) state.payload as String else ua)
        val ok = userKeys.isNotEmpty() && userKeys == correctKeys
        val partial = when (q.type) {
            QuestionType.MULTI -> !ok && policy.multiPartial && userKeys.isNotEmpty() &&
                correctKeys.containsAll(userKeys)
            QuestionType.UNCERTAIN -> {
                val wrong = userKeys.any { it !in correctKeys }
                !ok && !wrong && userKeys.isNotEmpty() && correctKeys.containsAll(userKeys) &&
                    policy.uncertainPartial
            }
            else -> false
        }
        val earned = when {
            ok -> full
            partial && q.type == QuestionType.MULTI ->
                full * (userKeys.size.toDouble() / correctKeys.size)
            partial && q.type == QuestionType.UNCERTAIN -> full * policy.uncertainPartialRatio
            else -> 0.0
        }
        return AnswerResult(q, ua, earned, full, ok, partial, answerState = state)
    }

    private fun judgeTrueFalse(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        state: AnswerState?
    ): AnswerResult {
        val correctKeys = q.answerKeys()
        val userKeys = choiceKeys(if (state?.payload is String) state.payload as String else ua)
        val ok = normalizeJudge(userKeys, policy) == normalizeJudge(correctKeys, policy) && userKeys.isNotEmpty()
        return AnswerResult(q, ua, if (ok) full else 0.0, full, ok, false, answerState = state)
    }

    private fun judgeFill(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        state: AnswerState?
    ): AnswerResult {
        val evaluation = evaluateFill(q, ua, state)
        val standard = evaluation.standard
        if (standard.isEmpty()) return AnswerResult(q, ua, 0.0, full, false, false, answerState = state)
        val response = ResponseSpec.fromJson(q.responseJson)
        val partialAllowed = response?.kind == "number" || response?.number != null || policy.fillPartial
        return proportionalResult(
            q, ua, full, evaluation.hits.count { it }, standard.size, partialAllowed, state
        )
    }

    /** 解析页逐空着色；无标准答案的空返回 false，由 UI 显示待评而不是错误。 */
    fun fillBlankCorrectness(q: Question, userAnswer: String, state: AnswerState?): List<Boolean> =
        evaluateFill(q, userAnswer, state).hits

    private data class FillEvaluation(
        val standard: List<List<String>>,
        val mine: List<String>,
        val hits: List<Boolean>
    )

    private fun evaluateFill(q: Question, ua: String, state: AnswerState?): FillEvaluation {
        val standard = BlankAnswerCodec.splitStandard(q.answer)
        val response = ResponseSpec.fromJson(q.responseJson)
        val structured = ResponsePayloads.blanks(state)
        val mine = when {
            structured != null -> structured
            response?.expectedCount == 1 || standard.size == 1 -> listOf(ua)
            ua.contains("||") -> ua.split("||").map { it.trim() }
            else -> {
                // 旧数据使用 |/;/换行分隔；新数据优先 ||，避免同一空备选被当作用户多个空。
                ua.split('|', '；', ';', '\n').map { it.trim() }
            }
        }
        val hits = if (response?.kind == "number" || response?.number != null) {
            val spec = response?.number ?: NumberSpec()
            standard.mapIndexed { index, accepted ->
                val raw = mine.getOrNull(index).orEmpty()
                if (raw.isBlank()) {
                    false
                } else {
                    val actual = NumberAnswerParser.parse(raw)
                    val expectedValues = accepted.mapNotNull { NumberAnswerParser.parse(it) }
                    actual != null && expectedValues.any { expected ->
                        numberEquals(actual.value, expected.value, spec) &&
                            NumberAnswerParser.unitMatches(actual.unit, spec)
                    }
                }
            }
        } else {
            standard.mapIndexed { index, accepted ->
                val answer = mine.getOrNull(index)?.trim().orEmpty()
                answer.isNotEmpty() && accepted.any { matchesText(answer, it, response) }
            }
        }
        return FillEvaluation(standard, mine, hits)
    }

    private fun numberEquals(actual: Double, expected: Double, spec: NumberSpec): Boolean {
        val abs = kotlin.math.abs(actual - expected)
        val rel = abs / kotlin.math.abs(expected).coerceAtLeast(1e-12)
        val absOk = abs <= spec.toleranceAbs + 1e-12
        val relOk = rel <= spec.toleranceRel + 1e-12
        return when (spec.toleranceMode) {
            "abs_and_rel" -> absOk && relOk
            "abs" -> absOk
            "rel" -> relOk
            else -> absOk || relOk
        }
    }

    private fun proportionalResult(
        q: Question,
        ua: String,
        full: Double,
        hit: Int,
        total: Int,
        partialAllowed: Boolean,
        state: AnswerState?
    ): AnswerResult {
        val allHit = total > 0 && hit == total
        val partial = !allHit && partialAllowed && hit > 0
        val earned = when {
            allHit -> full
            partial -> full * hit.toDouble() / total
            else -> 0.0
        }
        return AnswerResult(q, ua, earned, full, allHit, partial, answerState = state)
    }

    private fun judgeMatch(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        state: AnswerState?
    ): AnswerResult {
        val expected = parsePairs(q.answer)
        val actual = ResponsePayloads.match(state) ?: parsePairs(ua)
        if (expected.isEmpty()) {
            return AnswerResult(q, ua, 0.0, full, false, false, pending = true, answerState = state)
        }
        if (actual.isEmpty() || actual.values.toSet().size != actual.size) {
            return AnswerResult(q, ua, 0.0, full, false, false, answerState = state)
        }
        val hit = expected.count { (left, right) -> actual[left] == right }
        return proportionalResult(q, ua, full, hit, expected.size, policy.matchPartial, state)
    }

    private fun judgeOrder(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        state: AnswerState?
    ): AnswerResult {
        val expected = parseOrderIds(q.answer)
        val actual = ResponsePayloads.order(state) ?: parseOrderIds(ua)
        if (expected.isEmpty()) {
            return AnswerResult(q, ua, 0.0, full, false, false, pending = true, answerState = state)
        }
        if (actual.isEmpty() || actual.any { it.isBlank() } || actual.toSet().size != actual.size) {
            return AnswerResult(q, ua, 0.0, full, false, false, answerState = state)
        }
        // 未知 id / 缺项均不得命中；按相同位置的稳定片段 id 计分。
        val hit = expected.indices.count { i -> actual.getOrNull(i) == expected[i] }
        return proportionalResult(q, ua, full, hit, expected.size, policy.orderPartial, state)
    }

    private fun judgeSubjective(
        q: Question,
        ua: String,
        full: Double,
        policy: Policy,
        state: AnswerState?
    ): AnswerResult {
        val grading = GradingSpec.fromJson(q.gradingJson)
        val explicitKeywordAuto = grading?.mode == GradingMode.AUTO &&
            grading.keywordHintsOnly == false && policy.subjectivePartial
        if (explicitKeywordAuto && ua.isNotBlank()) {
            // 只有题目显式允许 AUTO 且用户开启按要点计分时才生成自动分。
            // 默认/未声明 keywordHintsOnly=true 时，关键词只作提示，最终仍由人工确认。
            val kws = q.keywords.split(';', '；', ',', '，', '|')
                .map { it.trim() }.filter { it.isNotEmpty() }
            if (kws.isNotEmpty()) {
                val text = normalizeText(ua)
                val hit = kws.count { text.contains(normalizeText(it)) }
                return proportionalResult(q, ua, full, hit, kws.size, true, state)
            }
        }
        if (ua.isBlank()) {
            return AnswerResult(q, ua, 0.0, full, false, false, answerState = state)
        }
        // 已作答即待人工确认； earned=0 只是未确认前的暂计值，不代表答错。
        return AnswerResult(
            question = q,
            userAnswer = ua,
            earned = 0.0,
            full = full,
            correct = false,
            partial = false,
            pendingReview = true,
            reviewStatus = ReviewStatus.PENDING_REVIEW.code,
            selfEarned = null,
            answerState = state
        )
    }

    private fun choiceKeys(raw: String): Set<String> =
        raw.split(',', ' ', '，', '、', ';', '；', '|')
            .map { it.trim().uppercase() }.filter { it.isNotEmpty() }.toSet()

    private fun parsePairs(raw: String): Map<String, String> {
        if (raw.isBlank()) return emptyMap()
        val json = runCatching { org.json.JSONObject(raw) }.getOrNull()
        if (json != null) {
            val pairs = json.optJSONArray("pairs")
            if (pairs != null) {
                return buildMap {
                    for (i in 0 until pairs.length()) {
                        val item = pairs.optJSONObject(i) ?: continue
                        val left = item.optString("leftId", item.optString("left"))
                        val right = item.optString("rightId", item.optString("right"))
                        if (left.isNotBlank() && right.isNotBlank()) put(left, right)
                    }
                }
            }
        }
        return raw.split(Regex("\\R|;|；|,|，"))
            .mapNotNull { entry ->
                val parts = entry.split('=', '→', ':', '：').map { it.trim() }
                if (parts.size >= 2 && parts[0].isNotEmpty() && parts[1].isNotEmpty()) {
                    parts[0] to parts[1]
                } else {
                    null
                }
            }.toMap()
    }

    private fun parseOrderIds(raw: String): List<String> {
        val trimmed = raw.trim()
        if (trimmed.startsWith("[")) {
            val array = runCatching { org.json.JSONArray(trimmed) }.getOrNull()
            if (array != null) {
                return (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }
            }
        }
        return trimmed.split(Regex("""\|\||[,，;；\s]+"""))
            .map { it.trim() }.filter { it.isNotEmpty() }
    }

    private fun matchesText(actual: String, accepted: String, spec: ResponseSpec?): Boolean {
        if (spec?.caseSensitive == true) {
            val a = if (spec.ignorePunctuation) normalizeText(actual, ignoreCase = false) else actual.trim()
            val e = if (spec.ignorePunctuation) normalizeText(accepted, ignoreCase = false) else accepted.trim()
            return a == e
        }
        return normalizeText(actual) == normalizeText(accepted)
    }

    private fun normalizeJudge(keys: Set<String>, policy: Policy): Set<String> {
        if (!policy.judgeLenient) return keys
        return keys.map { k ->
            when (k) {
                "T", "TRUE", "Y", "YES", "正确", "对", "√", "A", "1" -> "T"
                "F", "FALSE", "N", "NO", "错误", "错", "×", "B", "0" -> "F"
                else -> k
            }
        }.toSet()
    }

    fun normalizeText(s: String, ignoreCase: Boolean = true): String {
        val sb = StringBuilder()
        for (ch in if (ignoreCase) s.lowercase() else s) {
            when {
                ch.code in 0xFF01..0xFF5E -> sb.append((ch.code - 0xFEE0).toChar())
                ch == '　' -> Unit
                ch.isWhitespace() -> Unit
                ch in "，。！？；：、,.!?;:()（）【】[]<>《》\"'“”‘’~-_—" -> Unit
                else -> sb.append(ch)
            }
        }
        return sb.toString()
    }

    data class Summary(
        val total: Int,
        val answered: Int,
        val correct: Int,
        val partial: Int,
        val wrong: Int,
        val blank: Int,
        /** 缺少标准答案、未参与判分的题数 */
        val pending: Int,
        val score: Double,
        val fullScore: Double,
        val pendingReview: Int = 0,
        val pendingKey: Int = pending,
        val confirmedSubjectiveScore: Double = 0.0,
        val provisionalScore: Double = score,
        val scoredFullScore: Double = fullScore,
        val finalScore: Double? = null
    ) {
        val correctRate: Double
            get() {
                // 口径：correct / (correct + partial + wrong)。未答、待评、缺答案都不进分母。
                val denominator = correct + partial + wrong
                return if (denominator == 0) 0.0 else correct.toDouble() / denominator
            }
        val scoreRate: Double
            get() = if (fullScore <= 0) 0.0 else score / fullScore
        val isFinal: Boolean get() = pendingReview == 0 && pendingKey == 0
    }

    fun summarize(results: List<AnswerResult>): Summary {
        val pendingKey = results.count { it.pending }
        val pendingReview = results.count { it.pendingReview }
        val scored = results.filter { !it.pending }
        val answered = scored.count { it.userAnswer.isNotBlank() }
        val correct = scored.count { it.correct && !it.pendingReview }
        val partial = scored.count { it.partial && !it.correct && !it.pendingReview }
        val blank = scored.count { it.userAnswer.isBlank() }
        val wrong = scored.count {
            !it.pendingReview && it.userAnswer.isNotBlank() && !it.correct && !it.partial
        }
        val score = scored.sumOf { it.effectiveEarned }
        val full = scored.sumOf { it.full }
        val subjective = scored.filter { it.question.type == QuestionType.SUBJECTIVE }
        val confirmed = subjective.filter { it.reviewStatus == ReviewStatus.CONFIRMED.code && it.selfEarned != null }
        val confirmedScore = confirmed.sumOf { it.effectiveEarned }
        val allReviewDone = subjective.none { it.pendingReview }
        val finalScore = if (pendingReview == 0 && pendingKey == 0 && allReviewDone) score else null
        return Summary(
            total = results.size,
            answered = answered,
            correct = correct,
            partial = partial,
            wrong = wrong,
            blank = blank,
            pending = pendingKey,
            score = score,
            fullScore = full,
            pendingReview = pendingReview,
            pendingKey = pendingKey,
            confirmedSubjectiveScore = confirmedScore,
            provisionalScore = score,
            scoredFullScore = full,
            finalScore = finalScore
        )
    }
}
