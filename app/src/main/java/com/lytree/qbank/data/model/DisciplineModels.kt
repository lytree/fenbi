package com.lytree.qbank.data.model

import org.json.JSONArray
import org.json.JSONObject

/**
 * 学科卷型。只决定默认布局、工具和报告，不替代 [Question.subject] 的模块语义。
 */
enum class PaperProfile(val code: String, val label: String) {
    GENERAL("GENERAL", "通用"),
    XINGCE("XINGCE", "行测"),
    SHENLUN("SHENLUN", "申论"),
    CHINESE("CHINESE", "语文"),
    MATH("MATH", "数学"),
    ENGLISH("ENGLISH", "英语"),
    CUSTOM("CUSTOM", "其他");

    companion object {
        fun parse(raw: String?): PaperProfile {
            val value = raw?.trim()?.uppercase().orEmpty()
            return entries.firstOrNull { it.code == value } ?: when (value) {
                "行测", "行政职业能力测验" -> XINGCE
                "申论" -> SHENLUN
                "语文" -> CHINESE
                "数学" -> MATH
                "英语" -> ENGLISH
                else -> GENERAL
            }
        }
    }
}

/**
 * 试卷来源卷种。只影响库内筛选与开考默认值，不改变题目判分。
 *
 * 旧卷一律 [OTHER]，迁移和导入都不按名称猜真题。
 */
enum class PaperKind(val code: String, val label: String) {
    REAL("real", "真题"),
    MOCK("mock", "模拟"),
    SECTION("section", "专项"),
    EXERCISE("exercise", "练习"),
    OTHER("other", "其他");

    companion object {
        /** 空值和无法识别的值都落 [OTHER]，用于读取旧数据时兜底。 */
        fun parse(raw: String?): PaperKind {
            val value = raw?.trim()?.lowercase().orEmpty()
            return entries.firstOrNull { it.code == value } ?: when (value) {
                "真题", "历年真题" -> REAL
                "模拟", "模拟题", "模考" -> MOCK
                "专项", "专项练习" -> SECTION
                "练习", "练习集" -> EXERCISE
                else -> OTHER
            }
        }

        /** 严格解析：未知卷种返回 null，导入校验用它给出明确错误。 */
        fun parseOrNull(raw: String?): PaperKind? {
            val value = raw?.trim()?.lowercase().orEmpty()
            if (value.isEmpty()) return OTHER
            entries.firstOrNull { it.code == value }?.let { return it }
            return when (value) {
                "真题", "历年真题" -> REAL
                "模拟", "模拟题", "模考" -> MOCK
                "专项", "专项练习" -> SECTION
                "练习", "练习集" -> EXERCISE
                "其他" -> OTHER
                else -> null
            }
        }
    }
}

/** 主观题/解答题的任务用途；不是新的顶级题型。 */
enum class TaskKind(val code: String, val label: String) {
    GENERAL("general", "通用"),
    SUMMARY("summary", "归纳概括"),
    ANALYSIS("analysis", "综合分析"),
    COUNTERMEASURE("countermeasure", "提出对策"),
    APPLICATION("application", "应用文"),
    ESSAY("essay", "作文"),
    TRANSLATION("translation", "翻译"),
    APPRECIATION("appreciation", "赏析"),
    CALCULATION("calculation", "计算"),
    PROOF("proof", "证明");

    companion object {
        fun parse(raw: String?): TaskKind {
            val value = raw?.trim()?.lowercase().orEmpty()
            return entries.firstOrNull { it.code == value } ?: when (value) {
                "概括", "归纳概括" -> SUMMARY
                "分析", "综合分析" -> ANALYSIS
                "对策", "提出对策" -> COUNTERMEASURE
                "应用文", "公文" -> APPLICATION
                "作文", "大作文", "写作" -> ESSAY
                "翻译" -> TRANSLATION
                "赏析", "鉴赏" -> APPRECIATION
                "计算", "计算题" -> CALCULATION
                "证明", "证明题" -> PROOF
                else -> GENERAL
            }
        }
    }
}

enum class ResponseInputMode(val code: String) {
    TEXT("text"),
    HANDWRITING("handwriting");

    companion object {
        fun parseSet(raw: JSONArray?): Set<String> {
            if (raw == null || raw.length() == 0) return setOf(TEXT.code)
            val values = (0 until raw.length()).map { raw.optString(it) }.filter { it.isNotBlank() }
            return values.toSet().ifEmpty { setOf(TEXT.code) }
        }
    }
}

/**
 * 题目作答规格。首版只保存通用元数据；各题型的 blank/match/order 详细结构在后续任务扩展。
 * 空 JSON 表示旧题，由 QuestionType 懒推导，不做批量迁移。
 */
data class NumberSpec(
    val toleranceAbs: Double = 0.0,
    val toleranceRel: Double = 0.0,
    val toleranceMode: String = "abs_or_rel",
    val unit: String = "",
    val unitRequired: Boolean = false,
    val unitAliases: Map<String, String> = emptyMap()
)

/** 配对左右项或排序片段；id 是答案与用户序列的稳定引用，text 是界面展示内容。 */
data class ResponseItem(
    val id: String,
    val text: String
)

data class ResponseSpec(
    val version: Int = CURRENT_VERSION,
    val kind: String = "",
    val taskKind: TaskKind = TaskKind.GENERAL,
    val minChars: Int = 0,
    val maxChars: Int = 0,
    val recommendedChars: Int = 0,
    val inputModes: Set<String> = setOf(ResponseInputMode.TEXT.code),
    val charCount: String = CHAR_COUNT_INCLUDING_PUNCTUATION,
    /** 多空/排序/配对的稳定条目数；0 表示旧题未声明，不能据此猜测或拆答案。 */
    val expectedCount: Int = 0,
    val blankIds: List<String> = emptyList(),
    val lefts: List<ResponseItem> = emptyList(),
    val rights: List<ResponseItem> = emptyList(),
    val fragments: List<ResponseItem> = emptyList(),
    val number: NumberSpec? = null,
    val caseSensitive: Boolean = false,
    val ignorePunctuation: Boolean = true,
    /** 计数单位：`chars` 按字素，`words` 按英文词；旧题缺省按字。 */
    val countUnit: String = COUNT_UNIT_CHARS,
    /** 作文格纸（仅题目显式声明且按字计数时生效）。 */
    val gridPaper: Boolean = false,
    /** 每行格数 10–40，缺省 20。 */
    val gridCols: Int = GRID_COLS_DEFAULT,
    /** 完形填空标识：复用填空容器，但整卷交卷前可修改、不出分、不揭示答案。 */
    val cloze: Boolean = false,
    val translationSentences: List<ResponseItem> = emptyList(),
    val clozeChoices: List<ClozeChoiceRow> = emptyList(),
    val poemInlineFingerprint: String? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("version", version)
        if (kind.isNotBlank()) put("kind", kind)
        if (taskKind != TaskKind.GENERAL) put("taskKind", taskKind.code)
        if (minChars > 0) put("minChars", minChars)
        if (maxChars > 0) put("maxChars", maxChars)
        if (recommendedChars > 0) put("recommendedChars", recommendedChars)
        put("inputModes", JSONArray(inputModes.sorted()))
        put("charCount", charCount)
        if (countUnit == COUNT_UNIT_WORDS) put("countUnit", countUnit)
        if (gridPaper) put("gridPaper", true)
        if (gridPaper || gridCols != GRID_COLS_DEFAULT) put("gridCols", gridCols)
        if (expectedCount > 0) put("expectedCount", expectedCount)
        if (blankIds.isNotEmpty()) put("blankIds", JSONArray(blankIds))
        fun putItems(key: String, items: List<ResponseItem>) {
            if (items.isNotEmpty()) put(key, JSONArray().apply {
                items.forEach { item ->
                    put(JSONObject().put("id", item.id).put("text", item.text))
                }
            })
        }
        putItems("lefts", lefts)
        putItems("rights", rights)
        putItems("fragments", fragments)
        putItems("translationSentences", translationSentences)
        poemInlineFingerprint?.let{put("poemInline",JSONObject().put("version",1).put("source","stem").put("fingerprint",it))}
        if(clozeChoices.isNotEmpty())put("clozeChoices",JSONArray().apply{clozeChoices.forEach{row->put(JSONObject().put("blankId",row.blankId).put("options",JSONArray().apply{row.options.forEach{put(JSONObject().put("id",it.id).put("text",it.text))}}))}})
        if (kind == "number" && number != null) {
            put("number", JSONObject().apply {
                put("toleranceAbs", number.toleranceAbs)
                put("toleranceRel", number.toleranceRel)
                put("toleranceMode", number.toleranceMode)
                put("unit", number.unit)
                put("unitRequired", number.unitRequired)
                put("unitAliases", JSONObject(number.unitAliases))
            })
            // 平铺字段供简单 Excel/JSON 模板与旧读取器使用。
            put("toleranceAbs", number.toleranceAbs)
            put("toleranceRel", number.toleranceRel)
            put("unit", number.unit)
            put("unitRequired", number.unitRequired)
        }
        put("caseSensitive", caseSensitive)
        put("ignorePunctuation", ignorePunctuation)
        if (cloze) put("cloze", true)
    }

    companion object {
        const val CURRENT_VERSION = 1
        const val CHAR_COUNT_INCLUDING_PUNCTUATION = "including_punctuation"
        const val CHAR_COUNT_EXCLUDING_PUNCTUATION = "excluding_punctuation"
        const val COUNT_UNIT_CHARS = "chars"
        const val COUNT_UNIT_WORDS = "words"
        const val GRID_COLS_MIN = 10
        const val GRID_COLS_MAX = 40
        const val GRID_COLS_DEFAULT = 20

        fun normalizeCountUnit(raw: String?): String =
            if (raw == COUNT_UNIT_WORDS) COUNT_UNIT_WORDS else COUNT_UNIT_CHARS

        fun normalizeGridCols(value: Int): Int =
            if (value in GRID_COLS_MIN..GRID_COLS_MAX) value else GRID_COLS_DEFAULT

        private fun parseNumberSpec(o: JSONObject): NumberSpec? {
            val nested = o.optJSONObject("number")
            if (nested == null && !o.has("toleranceAbs") && !o.has("toleranceRel") &&
                !o.has("unit") && !o.has("unitRequired")
            ) {
                return null
            }
            val source = nested ?: o
            val aliases = HashMap<String, String>()
            source.optJSONObject("unitAliases")?.let { arr ->
                arr.keys().forEach { alias -> aliases[alias] = arr.optString(alias) }
            }
            return NumberSpec(
                toleranceAbs = source.optDouble("toleranceAbs", 0.0).takeIf { it.isFinite() }?.coerceAtLeast(0.0) ?: 0.0,
                toleranceRel = source.optDouble("toleranceRel", 0.0).takeIf { it.isFinite() }?.coerceAtLeast(0.0) ?: 0.0,
                toleranceMode = source.optString("toleranceMode", "abs_or_rel"),
                unit = source.optString("unit"),
                unitRequired = source.optBoolean("unitRequired", false),
                unitAliases = aliases
            )
        }

        private fun parseItems(o: JSONObject, key: String, prefix: String): List<ResponseItem> {
            val arr = o.optJSONArray(key) ?: return emptyList()
            return (0 until arr.length()).mapNotNull { index ->
                when (val value = arr.opt(index)) {
                    is JSONObject -> ResponseItem(
                        id = value.optString("id").trim(),
                        text = value.optString("text", value.optString("content")).trim()
                    )
                    else -> value?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let {
                        ResponseItem("$prefix${index + 1}", it)
                    }
                }
            }
        }

        fun parseTranslationItems(o:JSONObject):List<ResponseItem>? {
            val a=o.optJSONArray("translationSentences")?:return null
            if(a.length() !in 2..30)return null
            val ids=mutableSetOf<String>();val rows=mutableListOf<ResponseItem>();val pattern=Regex("^[A-Za-z][A-Za-z0-9_-]{0,31}$")
            for(i in 0 until a.length()){
                val v=a.optJSONObject(i)?:return null;val id=v.opt("id") as? String?:return null;val text=v.opt("text") as? String?:return null
                if(!pattern.matches(id)||!ids.add(id)||text.isBlank()||text!=text.trim()||text.length>2000||text.contains('\n')||text.contains('\r'))return null
                rows.add(ResponseItem(id,text))
            };return rows
        }
        fun fromJson(raw: String?): ResponseSpec? {
            if (raw.isNullOrBlank()) return null
            return runCatching {
                val o = JSONObject(raw)
                ResponseSpec(
                    version = o.optInt("version", CURRENT_VERSION),
                    kind = o.optString("kind"),
                    taskKind = TaskKind.parse(o.optString("taskKind")),
                    minChars = o.optInt("minChars"),
                    maxChars = o.optInt("maxChars"),
                    recommendedChars = o.optInt("recommendedChars"),
                    inputModes = ResponseInputMode.parseSet(o.optJSONArray("inputModes")),
                    charCount = o.optString("charCount", CHAR_COUNT_INCLUDING_PUNCTUATION),
                    expectedCount = o.optInt("expectedCount", 0).coerceAtLeast(0),
                    blankIds = o.optJSONArray("blankIds")?.let { arr ->
                        (0 until arr.length()).map { arr.optString(it) }
                    } ?: emptyList(),
                    lefts = parseItems(o, "lefts", "l"),
                    rights = parseItems(o, "rights", "r"),
                    fragments = parseItems(o, "fragments", "f"),
                    number = parseNumberSpec(o),
                    caseSensitive = o.optBoolean("caseSensitive", false),
                    ignorePunctuation = o.optBoolean("ignorePunctuation", true),
                    countUnit = normalizeCountUnit(o.optString("countUnit")),
                    gridPaper = o.optBoolean("gridPaper", false),
                    gridCols = normalizeGridCols(o.optInt("gridCols", GRID_COLS_DEFAULT)),
                    cloze = o.optBoolean("cloze", false),
                    translationSentences = parseTranslationItems(o).orEmpty(),
                    clozeChoices=ClozeChoiceSpec.parse(o).orEmpty(),
                    poemInlineFingerprint=PoemInlineSpec.parse(o)
                )
            }.getOrNull()
        }
    }
}

data class RubricDimension(
    val id: String,
    val text: String,
    val maxScore: Double
)

enum class GradingMode(val code: String) {
    AUTO("auto"),
    PER_BLANK("per_blank"),
    MANUAL("manual"),
    RUBRIC("rubric");

    companion object {
        fun parse(raw: String?): GradingMode =
            entries.firstOrNull { it.code == raw?.trim()?.lowercase() } ?: MANUAL
    }
}

/** 题目评分规格。AI 建议不属于该结构，也不能在这里直接写最终分。 */
data class GradingSpec(
    val version: Int = ResponseSpec.CURRENT_VERSION,
    val mode: GradingMode = GradingMode.AUTO,
    val rubric: List<RubricDimension> = emptyList(),
    val keywordHintsOnly: Boolean = true
) {
    companion object {
        fun fromJson(raw: String?): GradingSpec? {
            if (raw.isNullOrBlank()) return null
            return runCatching {
                val o = JSONObject(raw)
                val arr = o.optJSONArray("rubric")
                val dimensions = buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val item = arr.optJSONObject(i) ?: continue
                            val id = item.optString("id")
                            if (id.isBlank()) continue
                            add(
                                RubricDimension(
                                    id = id,
                                    text = item.optString("text"),
                                    maxScore = item.optDouble("maxScore", 0.0)
                                )
                            )
                        }
                    }
                }
                GradingSpec(
                    version = o.optInt("version", ResponseSpec.CURRENT_VERSION),
                    mode = GradingMode.parse(o.optString("mode")),
                    rubric = dimensions,
                    keywordHintsOnly = o.optBoolean("keywordHintsOnly", true)
                )
            }.getOrNull()
        }
    }
}

/** record_answers.review_status 的受控值；空状态表示旧记录或无需人工评分。 */
enum class ReviewStatus(val code: String) {
    PENDING_REVIEW("pending_review"),
    CONFIRMED("confirmed");

    companion object {
        fun parse(raw: String?): ReviewStatus? =
            entries.firstOrNull { it.code == raw?.trim() }
    }
}

/** 人工最终评分；earned=null 与 earned=0 必须严格区分。 */
data class SelfAssessment(
    val status: ReviewStatus = ReviewStatus.PENDING_REVIEW,
    val earned: Double? = null,
    val rubricScores: Map<String, Double> = emptyMap(),
    val updatedAt: Long = 0L
) {
    val isConfirmed: Boolean get() = status == ReviewStatus.CONFIRMED && earned != null
}
