package com.lytree.qbank.ui.exam

import com.lytree.qbank.ui.*

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.TaskKind
import org.json.JSONObject
import java.text.BreakIterator
import java.util.Locale

/** 卷级字数配置；题目显式配置优先，卷级值只补齐题目未声明的项。 */
data class PaperTextConfig(
    val charCount: String = ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION,
    val hardMax: Boolean = false,
    val countUnit: String = ResponseSpec.COUNT_UNIT_CHARS,
    /** 当前卷型（ENGLISH 等），仅用于英语专门输入识别；不属于 configJson 字段。 */
    val paperProfile: String = ""
) {
    companion object {
        fun fromJson(raw: String?): PaperTextConfig {
            if (raw.isNullOrBlank()) return PaperTextConfig()
            return runCatching {
                val o = JSONObject(raw)
                PaperTextConfig(
                    charCount = o.optString("charCount", ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION)
                        .takeIf {
                            it == ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION ||
                                it == ResponseSpec.CHAR_COUNT_EXCLUDING_PUNCTUATION
                        } ?: ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION,
                    hardMax = o.optBoolean("hardMax", false),
                    countUnit = ResponseSpec.normalizeCountUnit(o.optString("countUnit"))
                )
            }.getOrDefault(PaperTextConfig())
        }
    }
}

data class LongTextRules(
    val minChars: Int = 0,
    val maxChars: Int = 0,
    val recommendedChars: Int = 0,
    val hardMax: Boolean = false,
    val charCount: String = ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION,
    val countUnit: String = ResponseSpec.COUNT_UNIT_CHARS,
    val gridPaper: Boolean = false,
    val gridCols: Int = ResponseSpec.GRID_COLS_DEFAULT,
    val taskKind: TaskKind = TaskKind.GENERAL,
    val languageTask: Boolean = false,
    val mathTask: Boolean = false
) {
    val excludingPunctuation: Boolean
        get() = charCount == ResponseSpec.CHAR_COUNT_EXCLUDING_PUNCTUATION

    val countingWords: Boolean
        get() = countUnit == ResponseSpec.COUNT_UNIT_WORDS

    /** 计数单位文案：按字为「字」，按英文词为「词」。 */
    val unit: String
        get() = if (countingWords) "词" else "字"

    /** 计数口径文案：按词为「按英文词数」，按字为「含标点/不含标点」。 */
    val basis: String
        get() = when {
            countingWords -> "按英文词数"
            excludingPunctuation -> "不含标点"
            else -> "含标点"
        }

    val hasLimits: Boolean get() = minChars > 0 || maxChars > 0 || recommendedChars > 0

    fun count(text: String): Int =
        if (countingWords) LongTextAnswer.countWords(text)
        else LongTextAnswer.count(text, excludingPunctuation)

    fun status(text: String): Status {
        val count = count(text)
        return Status(
            count = count,
            overMax = maxChars > 0 && count > maxChars,
            belowMin = minChars > 0 && count < minChars && text.isNotBlank(),
            recommendedReached = recommendedChars > 0 && count >= recommendedChars
        )
    }

    data class Status(
        val count: Int,
        val overMax: Boolean,
        val belowMin: Boolean,
        val recommendedReached: Boolean
    )

    companion object {
        fun forQuestion(q: Question, paper: PaperTextConfig = PaperTextConfig()): LongTextRules {
            val response = ResponseSpec.fromJson(q.responseJson)
            val rawResponse = q.responseJson.takeIf { it.isNotBlank() }?.let { raw ->
                runCatching { JSONObject(raw) }.getOrNull()
            }
            val task = response?.taskKind ?: TaskKind.GENERAL
            val math = q.subject.contains("数学") || q.subject.contains("几何") ||
                task == TaskKind.CALCULATION || task == TaskKind.PROOF
            val language = q.subject.contains("语文") || q.subject.contains("英语") ||
                task in setOf(
                    TaskKind.TRANSLATION, TaskKind.APPRECIATION, TaskKind.ESSAY,
                    TaskKind.SUMMARY, TaskKind.ANALYSIS, TaskKind.COUNTERMEASURE,
                    TaskKind.APPLICATION
                ) && !math
            val countUnit = if (rawResponse?.has("countUnit") == true) {
                ResponseSpec.normalizeCountUnit(rawResponse.optString("countUnit"))
            } else {
                ResponseSpec.normalizeCountUnit(paper.countUnit)
            }
            return LongTextRules(
                minChars = response?.minChars ?: 0,
                maxChars = response?.maxChars ?: 0,
                recommendedChars = response?.recommendedChars ?: 0,
                // 直接读原始 JSON，避免改动 Task 7 正在扩展的 ResponseSpec 主模型。
                hardMax = if (rawResponse?.has("hardMax") == true) {
                    rawResponse.optBoolean("hardMax", false)
                } else {
                    paper.hardMax
                },
                charCount = response?.takeIf { rawResponse?.has("charCount") == true }?.charCount
                    ?: paper.charCount,
                countUnit = countUnit,
                // 按词计数时不显示格纸；格纸只来自题目规格，不随卷级扩散到所有长文。
                gridPaper = rawResponse?.optBoolean("gridPaper", false) == true &&
                    countUnit != ResponseSpec.COUNT_UNIT_WORDS,
                gridCols = ResponseSpec.normalizeGridCols(
                    rawResponse?.optInt("gridCols", ResponseSpec.GRID_COLS_DEFAULT)
                        ?: ResponseSpec.GRID_COLS_DEFAULT
                ),
                taskKind = task,
                languageTask = language && !math,
                mathTask = math
            )
        }
    }
}

/** 长文是否使用独立写作区；普通单空/多空/数值仍走 Task 5 组件。 */
fun Question.isLongTextAnswer(): Boolean {
    if (type == QuestionType.SUBJECTIVE) return true
    // 兼容旧长文填空卷，但任务标签不能覆盖选择、配对或排序的作答方式。
    val kind = ResponseSpec.fromJson(responseJson)?.kind
    return type == QuestionType.FILL && (kind == "longText" || kind == "subjective" || kind == "handwriting")
}

object LongTextAnswer {
    private val punctuation = Regex(
        "[\\p{P}\\s]+"
    )

    /**
     * 字数默认按去除首尾空白后的 Unicode 字素计数；不含标点口径同时去掉标点、
     * 符号与空白。换行、Emoji 组合和特殊分隔符不会被拆成多个误导性的“字”。
     */
    fun count(text: String, excludingPunctuation: Boolean = false): Int {
        val normalized = text.trim()
        if (normalized.isEmpty()) return 0
        val source = if (excludingPunctuation) normalized.replace(punctuation, "") else normalized
        if (source.isEmpty()) return 0
        val iterator = BreakIterator.getCharacterInstance(Locale.CHINESE)
        iterator.setText(source)
        var count = 0
        var start = iterator.first()
        var end = iterator.next()
        while (end != BreakIterator.DONE) {
            if (end > start) count++
            start = end
            end = iterator.next()
        }
        return count
    }

    private val latinWord = Regex("[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*")

    /**
     * 英文词数：连续字母/数字（可含撇号、连字符）算一个词；
     * 中文等 CJK 字符逐字计入，标点与空白不计。与 Web `countWords` 同口径。
     */
    fun countWords(text: String): Int {
        val normalized = text.trim()
        if (normalized.isEmpty()) return 0
        var cjk = 0
        val rest = StringBuilder()
        var i = 0
        while (i < normalized.length) {
            val cp = normalized.codePointAt(i)
            if (cp in 0x3400..0x4DBF || cp in 0x4E00..0x9FFF || cp in 0xF900..0xFAFF) {
                cjk++
                rest.append(' ')
            } else {
                rest.appendCodePoint(cp)
            }
            i += Character.charCount(cp)
        }
        return cjk + latinWord.findAll(rest.toString()).count()
    }

    /**
     * 硬性上限的简单可测阻止规则：未超限时，会使总字数超过上限的整次输入被拒绝；
     * 已超限的历史答案允许继续删减，不能因为候选文本仍超限而把删除也挡住。
     */
    fun acceptsEdit(before: String, candidate: String, rules: LongTextRules): Boolean {
        if (!rules.hardMax || rules.maxChars <= 0) return true
        val candidateCount = rules.count(candidate)
        if (candidateCount <= rules.maxChars) return true
        val beforeCount = rules.count(before)
        return beforeCount > rules.maxChars && candidateCount < beforeCount
    }

    fun hint(rules: LongTextRules): String {
        val task = if (rules.mathTask) {
            when (rules.taskKind) {
                TaskKind.PROOF -> "可输入证明步骤；也可点“手写批注”写推导过程"
                else -> "可输入解答步骤；也可点“手写批注”写计算过程"
            }
        } else {
            when (rules.taskKind) {
                TaskKind.SUMMARY -> "归纳概括：要点清楚、条理分明"
                TaskKind.ANALYSIS -> "综合分析：观点明确、分析有层次"
                TaskKind.COUNTERMEASURE -> "提出对策：措施具体、可行"
                TaskKind.APPLICATION -> "应用文：注意格式、对象与语气"
                TaskKind.ESSAY -> "作文：围绕主题，结构完整"
                TaskKind.TRANSLATION -> "翻译：忠实原文，语句通顺"
                TaskKind.APPRECIATION -> "赏析：结合文本，说明表达效果"
                TaskKind.CALCULATION -> "写出解答或计算步骤"
                TaskKind.PROOF -> "写出证明步骤"
                TaskKind.GENERAL -> if (rules.languageTask) "输入作答内容" else "输入你的答案"
            }
        }
        val limits = buildList {
            if (rules.minChars > 0) add("不少于 ${rules.minChars} ${rules.unit}")
            if (rules.maxChars > 0) add("不超过 ${rules.maxChars} ${rules.unit}")
            if (rules.recommendedChars > 0) add("建议 ${rules.recommendedChars} ${rules.unit}左右")
        }
        val unit = when {
            rules.countingWords -> "按英文词数"
            rules.excludingPunctuation -> "不计标点"
            else -> "含标点"
        }
        return listOfNotNull(task, limits.joinToString(" · ").ifBlank { null }, unit)
            .joinToString("；")
    }

    fun progressText(rules: LongTextRules, status: LongTextRules.Status): String {
        val basis = rules.basis
        val target = when {
            rules.maxChars > 0 -> "${status.count}/${rules.maxChars} ${rules.unit}"
            rules.recommendedChars > 0 -> "${status.count} ${rules.unit}（建议 ${rules.recommendedChars}）"
            else -> "${status.count} ${rules.unit}"
        }
        return "$target · $basis"
    }

    fun warningText(rules: LongTextRules, status: LongTextRules.Status): String? = when {
        status.overMax && rules.hardMax -> "已达上限 ${rules.maxChars} ${rules.unit}，本次输入未写入；请先精简"
        status.overMax -> "已超过上限 ${rules.maxChars} ${rules.unit}，可继续修改；交卷前请按题目要求调整"
        status.belowMin -> {
            val kind = if (rules.countingWords) "词数" else "字数"
            "距最低${kind}还差 ${rules.minChars - status.count} ${rules.unit}"
        }
        else -> null
    }
}
