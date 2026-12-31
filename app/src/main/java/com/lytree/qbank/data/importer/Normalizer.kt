package com.lytree.qbank.data.importer

import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.TaskKind

/** 规范字段名 */
object Field {
    const val TYPE = "type"
    /** 题号 / 序号。答题卡式的「答案文件」通常只有题号 + 答案两列 */
    const val NO = "no"
    const val STEM = "stem"
    const val MATERIAL = "material"
    /** 题图 / 配图列：一个或多个图片地址，导入时转成 Markdown 图片并前置到材料 */
    const val IMAGES = "images"
    const val OPTIONS = "options"
    const val ANSWER = "answer"
    const val ANALYSIS = "analysis"
    const val KNOWLEDGE = "knowledge"
    const val DIFFICULTY = "difficulty"
    const val REGION = "region"
    const val SUBJECT = "subject"
    const val SOURCE = "source"
    const val YEAR = "year"
    const val SCORE = "score"
    const val KEYWORDS = "keywords"
    const val PROFILE = "profile"
    const val RESPONSE_SPEC = "responseSpec"
    const val GRADING_SPEC = "gradingSpec"
    const val TASK_KIND = "taskKind"
    const val BLANK_COUNT = "blankCount"
    const val MIN_CHARS = "minChars"
    const val MAX_CHARS = "maxChars"
    const val RECOMMENDED_CHARS = "recommendedChars"
    const val NUMBER_UNIT = "unit"
    const val TOLERANCE_ABS = "toleranceAbs"
    const val TOLERANCE_REL = "toleranceRel"
    /**
     * 试卷名。一份 Excel 里放多份试卷时，用这一列把行分组到不同卷子；
     * 不参与 [Question] 的任何字段，只在拆分阶段消费。
     */
    const val PAPER = "paper"
}

/**
 * 表头别名表。中文试卷导出常见叫法五花八门，这里尽量兼容，
 * 并且做归一化（去空格/下划线/连字符/全角）后再比对。
 */
object FieldAliases {

    private val ALIASES: Map<String, Set<String>> = mapOf(
        Field.TYPE to setOf(
            "题型", "类型", "题目类型", "type", "questiontype", "qtype", "category"
        ),
        Field.NO to setOf(
            "题号", "题序", "序号", "顺序", "编号", "题目编号", "第几题",
            "no", "number", "num", "index", "idx", "seq", "questionno", "qno"
        ),
        Field.STEM to setOf(
            "题干", "题目", "试题", "问题", "题目内容", "stem", "question", "title",
            "content", "questioncontent", "problem", "q"
        ),
        Field.MATERIAL to setOf(
            "材料", "材料内容", "背景", "背景材料", "资料", "material", "passage", "context", "stem2"
        ),
        Field.IMAGES to setOf(
            "图片", "图片地址", "配图", "插图", "题图", "图", "image", "images", "img",
            "pic", "picture", "figure", "photo"
        ),
        Field.OPTIONS to setOf(
            "选项", "选项列表", "options", "choices", "optionlist"
        ),
        Field.ANSWER to setOf(
            "答案", "正确答案", "标准答案", "参考答案", "answer", "correctanswer", "key",
            "rightanswer", "ans"
        ),
        Field.ANALYSIS to setOf(
            "解析", "答案解析", "试题解析", "说明", "备注", "analysis", "explanation",
            "explain", "remark", "note", "solution"
        ),
        Field.KNOWLEDGE to setOf(
            "知识点", "考点", "知识点标签", "标签", "knowledge", "point", "tag", "knowledgepoint"
        ),
        Field.DIFFICULTY to setOf(
            "难度", "难度等级", "difficulty", "level", "hard", "stars"
        ),
        Field.REGION to setOf(
            "地区", "省份", "城市", "地域", "region", "area", "province"
        ),
        Field.SUBJECT to setOf(
            "科目", "学科", "分类", "模块", "subject", "category", "module", "section"
        ),
        Field.SOURCE to setOf(
            "来源", "出处", "试卷来源", "source", "from", "origin"
        ),
        Field.YEAR to setOf(
            "年份", "年度", "year", "date", "yr"
        ),
        Field.SCORE to setOf(
            "分值", "分", "分数", "每题分值", "score", "points", "value", "mark"
        ),
        Field.KEYWORDS to setOf(
            "得分点", "关键词", "采分点", "keywords", "keypoints", "scoringpoints"
        ),
        Field.PROFILE to setOf(
            "卷型", "考试类别", "试卷类别", "试卷类型", "profile", "paperprofile", "examprofile"
        ),
        Field.RESPONSE_SPEC to setOf(
            "响应规则", "作答规格", "响应JSON", "responsespec", "responsejson", "answerspec"
        ),
        Field.GRADING_SPEC to setOf(
            "评分规则", "评分规格", "评分JSON", "gradingspec", "gradingjson", "rubric"
        ),
        Field.TASK_KIND to setOf("任务类型", "主观题类型", "taskkind"),
        Field.BLANK_COUNT to setOf("空数", "填空数", "题目条目数", "blankcount", "expectedcount"),
        Field.MIN_CHARS to setOf("最少字数", "最低字数", "minchars"),
        Field.MAX_CHARS to setOf("最多字数", "最高字数", "maxchars"),
        Field.RECOMMENDED_CHARS to setOf("建议字数", "推荐字数", "recommendedchars"),
        Field.NUMBER_UNIT to setOf("单位", "数值单位", "unit"),
        Field.TOLERANCE_ABS to setOf("绝对误差", "toleranceabs"),
        Field.TOLERANCE_REL to setOf("相对误差", "tolerancerel"),
        // 一份 Excel 放多份试卷：按这一列拆卷（见 PaperSplitter）
        Field.PAPER to setOf(
            "试卷", "试卷名", "试卷名称", "卷名", "卷子", "套卷", "套题", "试题卷",
            "试卷编号", "试卷序号", "卷号", "paper", "papername", "paperno",
            "examname", "testname", "exam", "testpaper"
        ),
    )

    /** 单选选项表头：A / 选项A / option_a / optionA */
    private val OPTION_ALIASES = mapOf(
        "A" to setOf("A", "选项A", "A选项", "optiona", "a选项", "A.", "选A", "答案A"),
        "B" to setOf("B", "选项B", "B选项", "optionb", "b选项", "B.", "选B", "答案B"),
        "C" to setOf("C", "选项C", "C选项", "optionc", "c选项", "C.", "选C", "答案C"),
        "D" to setOf("D", "选项D", "D选项", "optiond", "d选项", "D.", "选D", "答案D"),
        "E" to setOf("E", "选项E", "E选项", "optione", "e选项", "E.", "选E", "答案E"),
        "F" to setOf("F", "选项F", "F选项", "optionf", "f选项", "F.", "选F", "答案F"),
        "G" to setOf("G", "选项G", "G选项", "optiong", "g选项", "G.", "选G", "答案G"),
        "H" to setOf("H", "选项H", "H选项", "optionh", "h选项", "H.", "选H", "答案H")
    )

    /** 归一化表头：去空白、下划线、连字符、括号、冒号，全角转半角，小写 */
    fun normHeader(h: String): String {
        val sb = StringBuilder()
        for (ch in h) {
            when {
                ch.code in 0xFF01..0xFF5E -> sb.append((ch.code - 0xFEE0).toChar())
                ch.isWhitespace() || ch == '_' || ch == '-' || ch == '*' || ch == ':' ||
                        ch == '：' || ch == '(' || ch == ')' || ch == '（' || ch == '）' -> Unit
                else -> sb.append(ch.lowercaseChar())
            }
        }
        return sb.toString()
    }

    /** 规范字段名 -> 别名集合（已归一化） */
    private val NORM_ALIASES: Map<String, Set<String>> =
        ALIASES.entries.associate { (k, v) -> k to v.map { normHeader(it) }.toSet() }

    private val NORM_OPTIONS: Map<String, Set<String>> =
        OPTION_ALIASES.entries.associate { (k, v) -> k to v.map { normHeader(it) }.toSet() }

    /** 把一个表头映射到规范字段名；识别不出返回 null */
    fun resolve(header: String): String? {
        val h = normHeader(header)
        if (h.isEmpty()) return null
        for ((field, aliases) in NORM_ALIASES) {
            if (aliases.contains(h)) return field
        }
        return null
    }

    /** 把一个表头映射到选项 key（A..H）；不是选项列返回 null */
    fun resolveOption(header: String): String? {
        val h = normHeader(header)
        if (h.isEmpty()) return null
        for ((key, aliases) in NORM_OPTIONS) {
            if (aliases.contains(h)) return key
        }
        // 形如 "选项1" / "option1" / "1" 的序号式选项列
        val m = Regex("^(?:选项|option)?([1-8])$").find(h)
        if (m != null) return ('A'.code + (m.groupValues[1].toInt() - 1)).toChar().toString()
        return null
    }
}

/** 解析过程中的单条问题 */
class RawQuestion(
    val rowNo: Int,
    val values: MutableMap<String, String> = LinkedHashMap(),
    val options: LinkedHashMap<String, String> = LinkedHashMap()
) {
    fun get(field: String): String = values[field]?.trim() ?: ""
    fun put(field: String, v: String?) {
        if (!v.isNullOrBlank()) values[field] = v.trim()
    }
}

/** 导入问题 */
data class ImportIssue(
    val rowNo: Int,
    val level: Level,
    val message: String
) {
    enum class Level { ERROR, WARN, INFO }
}

/** 导入结果 */
data class ImportResult(
    val questions: List<RawQuestion>,
    val issues: List<ImportIssue>,
    val format: String,
    val totalRows: Int
) {
    val errorCount get() = issues.count { it.level == ImportIssue.Level.ERROR }
    val warnCount get() = issues.count { it.level == ImportIssue.Level.WARN }
    val ok get() = questions.isNotEmpty()
}

/**
 * 把 [RawQuestion] 规范化成 [Question]，并给出逐条校验结果。
 */
object Normalizer {

    fun toQuestion(raw: RawQuestion, issues: MutableList<ImportIssue>): Question? {
        val stem = raw.get(Field.STEM)
        if (stem.isEmpty()) {
            issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.ERROR, "题干为空，已跳过"))
            return null
        }

        // 题型
        val typeRaw = raw.get(Field.TYPE)
        val parsedType = QuestionType.parse(typeRaw)
        val type = parsedType ?: QuestionType.SUBJECTIVE
        if (typeRaw.isNotEmpty() && parsedType == null) {
            issues.add(
                ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "无法识别的题型「$typeRaw」，已保留为可编辑主观题")
            )
        }

        // 选项
        val options = ArrayList<Option>()
        raw.options.forEach { (k, v) ->
            val text = v.trim()
            if (text.isNotEmpty()) options.add(Option(k.uppercase(), text))
        }

        var effectiveType = type
        if (options.isEmpty() && effectiveType.hasOptions) {
            val ans = raw.get(Field.ANSWER)
            if (ans.isEmpty()) {
                issues.add(
                    ImportIssue(raw.rowNo, ImportIssue.Level.ERROR, "选择题未识别到选项且没有答案，已跳过")
                )
                return null
            }
            // 旧模板未写题型：保留“多答案升级多选，否则填空”的兼容推断。
            if (typeRaw.isBlank() && ans.split(',', '，', '、', ' ').count { it.trim().isNotEmpty() } > 1) {
                effectiveType = QuestionType.MULTI
                issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "未识别到选项列，已按多选题处理"))
            } else if (typeRaw.isBlank()) {
                effectiveType = QuestionType.FILL
                issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "未识别到选项列，已按填空题处理"))
            } else {
                issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.ERROR, "${effectiveType.label}缺少选项，已跳过"))
                return null
            }
        }
        if (options.isNotEmpty() && effectiveType in setOf(
                QuestionType.FILL, QuestionType.SUBJECTIVE, QuestionType.MATCH, QuestionType.ORDER
            )
        ) {
            issues.add(
                ImportIssue(raw.rowNo, ImportIssue.Level.INFO, "${effectiveType.label}的非空选项列将保留为材料/选项数据，但不作为选择项判分")
            )
        }
        if (options.isNotEmpty() && effectiveType == QuestionType.TRUE_FALSE) {
            // 判断题用 A/B 表示「正确/错误」时，保持原样即可，判题时会归一化
            if (options.any { it.key == "A" || it.key == "B" } &&
                !options.any { it.key == "T" || it.key == "F" }
            ) {
                issues.add(
                    ImportIssue(raw.rowNo, ImportIssue.Level.INFO, "判断题选项沿用 A/B，实际按「正确/错误」判题")
                )
            }
        }

        // 答案。允许缺省——「先导入试卷、做完再补答案」是真实使用场景，
        // 这类题以空答案入库，交卷后显示为「待补答案」而不是判错。
        val answerRaw = raw.get(Field.ANSWER)
        if (answerRaw.isEmpty() && effectiveType != QuestionType.SUBJECTIVE) {
            issues.add(
                ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "缺少答案，已按「待补答案」导入")
            )
        }
        val answer = if (answerRaw.isEmpty()) "" else normalizeAnswer(answerRaw, effectiveType, options)

        // 客观题答案必须在选项范围内
        if (answer.isNotEmpty() && effectiveType.objective && effectiveType.hasOptions && options.isNotEmpty()) {
            val keys = answer.split(',', ' ', '，', '、', ';', '；')
                .map { it.trim().uppercase() }
                .filter { it.isNotEmpty() }
            val known = options.map { it.key.uppercase() }.toSet()
            val bad = keys.filter { it !in known && it !in setOf("T", "F", "对", "错", "正确", "错误") }
            if (bad.isNotEmpty()) {
                issues.add(
                    ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "答案 ${bad.joinToString(",")} 不在选项范围内")
                )
            }
            if (effectiveType == QuestionType.SINGLE && keys.size > 1) {
                issues.add(
                    ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "单选题给出多个答案，已按多选判题")
                )
            }
        }

        val difficulty = parseDifficulty(raw.get(Field.DIFFICULTY))
        val scoreRaw = raw.get(Field.SCORE)
        val score = scoreRaw.toDoubleOrNull() ?: defaultScore(effectiveType)
        if (!score.isFinite() || score < 0) {
            issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.ERROR, "分值必须是有限非负数，已跳过"))
            return null
        }

        val responseRaw = buildResponseSpec(raw, effectiveType, issues)
        val gradingRaw = raw.get(Field.GRADING_SPEC)
        try {
            val response = DisciplineSpecValidator.validateResponse(responseRaw)
            DisciplineSpecValidator.validateGrading(gradingRaw, score)
            DisciplineSpecValidator.validateStandardIds(effectiveType.code, answer, response)
            DisciplineSpecValidator.validateStandardReferences(effectiveType.code, answer, response)
        } catch (e: Exception) {
            issues.add(
                ImportIssue(raw.rowNo, ImportIssue.Level.ERROR, "${e.message ?: "响应/评分规格非法"}，已跳过")
            )
            return null
        }

        return Question(
            type = effectiveType,
            stem = stem,
            material = mergeImages(raw.get(Field.MATERIAL), raw.get(Field.IMAGES)),
            options = options,
            answer = answer,
            analysis = raw.get(Field.ANALYSIS),
            knowledge = raw.get(Field.KNOWLEDGE),
            difficulty = difficulty,
            region = raw.get(Field.REGION),
            subject = raw.get(Field.SUBJECT),
            source = raw.get(Field.SOURCE),
            year = raw.get(Field.YEAR),
            score = score,
            keywords = raw.get(Field.KEYWORDS),
            responseJson = responseRaw,
            gradingJson = gradingRaw
        )
    }

    private fun buildResponseSpec(
        raw: RawQuestion,
        type: QuestionType,
        issues: MutableList<ImportIssue>
    ): String {
        val explicit = raw.get(Field.RESPONSE_SPEC)
        val cloze = raw.get(Field.TYPE).trim().lowercase().replace(" ", "") in
            setOf("cloze", "完形", "完形填空", "完形填空题")
        val hasSimple = listOf(
            Field.TASK_KIND, Field.BLANK_COUNT, Field.MIN_CHARS, Field.MAX_CHARS,
            Field.RECOMMENDED_CHARS, Field.NUMBER_UNIT, Field.TOLERANCE_ABS, Field.TOLERANCE_REL
        ).any { raw.get(it).isNotBlank() }
        if (explicit.isNotBlank()) {
            if (hasSimple) {
                issues.add(ImportIssue(raw.rowNo, ImportIssue.Level.WARN, "同时填写了响应 JSON 与便捷列，以响应 JSON 为准"))
            }
            return if (cloze) runCatching { org.json.JSONObject(explicit).put("cloze", true).toString() }.getOrDefault(explicit) else explicit
        }
        val inferredTask = if (type == QuestionType.SUBJECTIVE) TaskKind.parse(raw.get(Field.TYPE)) else TaskKind.GENERAL
        if (!hasSimple && inferredTask == TaskKind.GENERAL && !cloze) return ""

        val kind = when {
            raw.get(Field.NUMBER_UNIT).isNotBlank() || raw.get(Field.TOLERANCE_ABS).isNotBlank() ||
                raw.get(Field.TOLERANCE_REL).isNotBlank() -> "number"
            type == QuestionType.SUBJECTIVE -> "longText"
            type == QuestionType.MATCH -> "match"
            type == QuestionType.ORDER -> "order"
            type == QuestionType.FILL -> "blanks"
            else -> "text"
        }
        val o = org.json.JSONObject().put("version", 1).put("kind", kind)
        if (cloze) o.put("cloze", true)
        val task = raw.get(Field.TASK_KIND).ifBlank { inferredTask.takeUnless { it == TaskKind.GENERAL }?.code.orEmpty() }
        if (task.isNotBlank()) o.put("taskKind", task)
        raw.get(Field.BLANK_COUNT).toIntOrNull()?.takeIf { it > 0 }?.let { o.put("expectedCount", it) }
        raw.get(Field.MIN_CHARS).toIntOrNull()?.let { o.put("minChars", it) }
        raw.get(Field.MAX_CHARS).toIntOrNull()?.let { o.put("maxChars", it) }
        raw.get(Field.RECOMMENDED_CHARS).toIntOrNull()?.let { o.put("recommendedChars", it) }
        if (kind == "number") {
            val number = org.json.JSONObject()
            raw.get(Field.NUMBER_UNIT).takeIf { it.isNotBlank() }?.let {
                number.put("unit", it)
                number.put("unitRequired", true)
            }
            raw.get(Field.TOLERANCE_ABS).toDoubleOrNull()?.let { number.put("toleranceAbs", it) }
            raw.get(Field.TOLERANCE_REL).toDoubleOrNull()?.let { number.put("toleranceRel", it) }
            o.put("number", number)
        }
        return o.toString()
    }

    private fun defaultScore(t: QuestionType): Double = when (t) {
        QuestionType.SINGLE, QuestionType.TRUE_FALSE -> 1.0
        QuestionType.MULTI, QuestionType.UNCERTAIN -> 2.0
        QuestionType.FILL, QuestionType.MATCH, QuestionType.ORDER -> 1.0
        QuestionType.SUBJECTIVE -> 10.0
    }

    /**
     * 把「图片」列的内容转成 Markdown 图片引用，**前置**到材料前面（无材料则整段作为材料）。
     *
     * 图片列支持一个或多个地址（换行 / 竖线 / 分号分隔），兼容五类来源（与材料内嵌图片一致）：
     * 本地路径、`file://`、`content://`、试卷包内相对路径（`images/x.png`，由导入链路统一改写）、
     * `data:image/...;base64`。已经是 `![..](..)` / `<img` / `[..](..)` 写法的原样保留。
     */
    fun mergeImages(material: String, images: String): String {
        val refs = images.split('\n', '|', '；', ';')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        if (refs.isEmpty()) return material
        val md = refs.mapIndexed { i, s ->
            when {
                s.startsWith("![") || s.startsWith("<img") || s.startsWith("[") -> s
                else -> "![题图${if (refs.size > 1) i + 1 else ""}]($s)"
            }
        }
        return (md + listOf(material)).filter { it.isNotBlank() }.joinToString("\n\n")
    }

    private fun parseDifficulty(s: String): Int {
        if (s.isBlank()) return 0
        s.trim().toIntOrNull()?.let { return it.coerceIn(0, 3) }
        return when (s.trim()) {
            "易", "简单", "容易", "低", "基础" -> 1
            "中", "中等", "一般" -> 2
            "难", "困难", "高", "较难" -> 3
            else -> 0
        }
    }

    /** 答案归一化：去掉"答案:"前缀、统一分隔符、判断题特殊值 */
    fun normalizeAnswer(raw: String, type: QuestionType, options: List<Option>): String {
        var s = raw.trim()
        s = s.replace(Regex("^(答案|正确答案|参考答案|标准答案)\\s*[:：]\\s*"), "")

        val known = options.map { it.key.uppercase() }.toSet()

        // 提取答案键：允许 "A" / "A.文本" / "A、文本" 三种写法
        fun extractKeys(text: String): List<String> {
            val out = LinkedHashSet<String>()
            text.split(',', '，', '、', ';', '；', ' ', '|', '\n')
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .forEach { token ->
                    val up = token.uppercase()
                    when {
                        known.contains(up) -> out.add(up)
                        // 多选题连写「ABC」：每个字母都是已知选项键 → 拆成单键
                        // （最常见的多选答案写法没有分隔符，不拆就整段落空、变成「待补答案」）
                        up.length in 2..8 && up.all { it.toString() in known } ->
                            up.forEach { out.add(it.toString()) }
                        else -> {
                            val m = Regex("^([A-Ha-h])\\s*[.、．:：)）]\\s*.*$").find(token)
                            if (m != null && known.contains(m.groupValues[1].uppercase())) {
                                out.add(m.groupValues[1].uppercase())
                            } else if (known.isEmpty()) {
                                out.add(up)
                            }
                        }
                    }
                }
            return out.toList()
        }

        return when (type) {
            QuestionType.MULTI, QuestionType.UNCERTAIN ->
                extractKeys(s).distinct().sorted().joinToString(",")

            QuestionType.SINGLE -> {
                val keys = extractKeys(s)
                if (keys.isNotEmpty()) keys.first() else s.uppercase()
            }

            QuestionType.TRUE_FALSE -> {
                val u = s.uppercase()
                when {
                    u in setOf("T", "TRUE", "Y", "YES", "对", "正确", "√", "A") -> "T"
                    u in setOf("F", "FALSE", "N", "NO", "错", "错误", "×", "B") -> "F"
                    else -> s
                }
            }

            QuestionType.FILL -> if (s.contains("||")) {
                s.split("||").joinToString("||") { blank ->
                    blank.split('|').map { it.trim() }.filter { it.isNotEmpty() }.joinToString("|")
                }
            } else {
                s.split('；', ';', '\n')
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .joinToString("||")
            }

            QuestionType.SUBJECTIVE, QuestionType.MATCH, QuestionType.ORDER -> s
        }
    }
}
