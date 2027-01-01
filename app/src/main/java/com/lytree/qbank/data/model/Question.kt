package com.lytree.qbank.data.model

import org.json.JSONArray
import org.json.JSONObject

/**
 * 题型。对齐主流刷题 App 的题型体系：
 * 单选 / 多选 / 不定项 / 判断 / 填空 / 主观（申论、材料分析）。
 *
 * 单选、多选、不定项、判断、填空、主观、配对和排序均有对应的结构化作答与评分流程；
 * 不同学科的工具与评分方式由 PaperProfile / ResponseSpec / GradingSpec 决定。
 */
enum class QuestionType(val code: String, val label: String, val hasOptions: Boolean, val objective: Boolean) {
    SINGLE("single", "单选题", true, true),
    MULTI("multi", "多选题", true, true),
    UNCERTAIN("uncertain", "不定项", true, true),
    TRUE_FALSE("judge", "判断题", true, true),
    FILL("fill", "填空题", false, true),
    SUBJECTIVE("subjective", "主观题", false, false),
    MATCH("match", "配对题", false, true),
    ORDER("order", "排序题", false, true);

    /** 是否可进入作答流程；所有已定义题型均可作答，主观题需人工确认评分。 */
    val answerable: Boolean
        get() = true

    companion object {
        fun isCloze(raw: String) = raw.trim().lowercase().replace(" ", "") in
            setOf("cloze", "完形", "完形填空", "完形填空题")

        /** 宽松解析：兼容中英文/别名/数字。 */
        fun parse(raw: String?): QuestionType? {
            val s = raw?.trim()?.lowercase()?.replace(" ", "") ?: return null
            if (s.isEmpty()) return null
            return when {
                s in setOf("single", "单选", "单选题", "选择", "选择题", "singlechoice", "1") -> SINGLE
                s in setOf("multi", "多选", "多选题", "多项选择", "multiple", "multiplechoice", "2") -> MULTI
                s in setOf("uncertain", "不定项", "不定项选择题", "不定项选择", "partial", "3") -> UNCERTAIN
                s in setOf("judge", "truefalse", "判断", "判断题", "tf", "bool", "boolean", "4") -> TRUE_FALSE
                s in setOf("fill", "填空", "填空题", "blank", "5") || isCloze(s) -> FILL
                s in setOf(
                    "subjective", "主观", "主观题", "简答", "简答题", "申论", "综应", "综合应用能力",
                    "材料分析", "材料分析题", "论述", "论述题", "解答题", "6"
                ) || TaskKind.parse(s) != TaskKind.GENERAL -> SUBJECTIVE
                s in setOf("match", "matching", "配对", "配对题", "连线", "连线题", "7") -> MATCH
                s in setOf("order", "ordering", "sort", "排序", "排序题", "语句排序", "8") -> ORDER
                else -> null
            }
        }
    }
}

/** 选项。key 形如 "A" / "B"，也允许 "①" 之类的非字母 key。 */
data class Option(val key: String, val text: String) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("k", key)
        put("t", text)
    }

    companion object {
        fun fromJson(o: JSONObject): Option = Option(
            o.optString("k", o.optString("key")),
            o.optString("t", o.optString("text", o.optString("value")))
        )
    }
}

/**
 * 题目。字段命名刻意贴近刷题类 App 的通用模型，方便与各类试卷文件做映射。
 */
data class Question(
    val id: Long = 0L,
    val type: QuestionType = QuestionType.SINGLE,
    val stem: String = "",
    val material: String = "",
    val options: List<Option> = emptyList(),
    /** 客观题：标准答案，多选用 "," 或 " " 分隔；主观题：参考答案 */
    val answer: String = "",
    val analysis: String = "",
    val knowledge: String = "",
    /** 1=易 2=中 3=难，0=未标注 */
    val difficulty: Int = 0,
    val region: String = "",
    val subject: String = "",
    val source: String = "",
    val year: String = "",
    val score: Double = 1.0,
    /** 主观题得分关键词，";" 分隔 */
    val keywords: String = "",
    /**
     * 选项排布（**每题独立**，只有网页编辑器能改）：
     * 空串 = 单列 1×4（默认）；[VALUE_TWO_COLUMN] = 两列 2×2。
     * 只影响文字选项，全图选项仍走 `buildImageOptionsRow` 的横排。
     */
    val optionLayout: String = "",
    /** 版本化响应规格；空串表示旧题，由 [type] 懒推导。 */
    val responseJson: String = "",
    /** 版本化评分规格；空串表示沿用该题型的历史/试卷策略。 */
    val gradingJson: String = "",
    /**
     * 已禁用：题目和作答记录都留着，只是不再出现在卷面 / 答题 / 统计里。
     *
     * 编辑侧没有「删除题目」——删掉一道题，历史记录里那次作答就成了找不到题的孤儿。
     * 所以「删除」统一落成这个标记，随时能启用回来（见 QBankDb.mergeSet）。
     */
    val disabled: Boolean = false,
    /** 服务端全局 id（docs/20 P4）；本地导入的题在写库时补齐。 */
    val gid: String = ""
) {
    val typeLabel: String
        get() {
            if (type != QuestionType.SUBJECTIVE) return type.label
            val task = ResponseSpec.fromJson(responseJson)?.taskKind ?: TaskKind.GENERAL
            return if (task == TaskKind.GENERAL) type.label else task.label
        }

    /** 这题的选项是不是两列（2×2）排 */
    val twoColumnOptions: Boolean get() = optionLayout == VALUE_TWO_COLUMN
    /** 该题是否为"有标准答案键"的客观题 */
    fun answerKeys(): Set<String> =
        answer.split(',', ' ', '，', '、', ';', '；', '|')
            .map { it.trim().uppercase() }
            .filter { it.isNotEmpty() }
            .toSet()

    fun optionsJson(): String {
        val arr = JSONArray()
        options.forEach { arr.put(it.toJson()) }
        return arr.toString()
    }

    /** 面向用户的答案文案（判断题把 T/F 显示成 正确/错误） */
    fun displayAnswer(): String = when (type) {
        QuestionType.TRUE_FALSE -> when (answer.trim().uppercase()) {
            "T" -> "正确"
            "F" -> "错误"
            else -> answer
        }
        else -> answer
    }

    companion object {
        /** [optionLayout] 的唯一非默认值：两列 2×2（其余为空串 = 单列 1×4） */
        const val VALUE_TWO_COLUMN = "2x2"

        fun optionsFromJson(s: String): List<Option> {
            if (s.isBlank()) return emptyList()
            return try {
                val arr = JSONArray(s)
                (0 until arr.length()).map { Option.fromJson(arr.getJSONObject(it)) }
            } catch (_: Exception) {
                emptyList()
            }
        }
    }
}

/**
 * 试卷。**它就是内容本身**——导入一个文件即得到一份试卷，题目挂在试卷上，
 * 不再有单独的「题库」层（v9 已删除）。试卷再往上只有一层：导入组（标题），
 * 一次导入一个标题，列表按「标题 → 试卷 → 题目」树形展开。
 *
 * 错题重练会以同一批题目另建一份卷（多对多走 `paper_questions`），
 * 所以同一道题可能同时属于原卷与重练卷，收藏 / 笔记 / 笔迹按题目 id 连续继承。
 */
data class Paper(
    val id: Long = 0L,
    val name: String = "",
    /** 来源说明，导入时写「导入自 xxx.xlsx」 */
    val description: String = "",
    val createdAt: Long = 0L,
    val totalScore: Double = 0.0,
    val durationMin: Int = 0,
    val mode: String = "",
    /** 所属导入组（列在树上的那个标题）；0 表示历史遗留、未归组 */
    val setId: Long = 0L,
    /** 列表查询时只带题量，不加载整卷题目 */
    val questionCount: Int = 0,
    /** 还缺标准答案的题数（试卷先导入、答案后补） */
    val missingAnswers: Int = 0,
    /** 卷已停用：整卷隐藏，题目与作答记录都还在（编辑侧删卷 = 停用） */
    val disabled: Boolean = false,
    /** 学科卷型；与题目模块 subject 独立，同一题被多卷复用时以试卷配置为准。 */
    val profile: PaperProfile = PaperProfile.GENERAL,
    /** 来源卷种：真题 / 模拟 / 专项 / 练习 / 其他。旧卷统一 OTHER，不按名称猜。 */
    val sourceKind: PaperKind = PaperKind.OTHER,
    /** 考试年份显示值（可写「2024下半年」）；空串表示未填。 */
    val examYear: String = "",
    /** 考试地区显示值（如「国考」「浙江省考」）；与题目的 region 独立。 */
    val examRegion: String = "",
    /** 内容聚合修订；0 表示旧 Server/旧本地包没有精确版本。 */
    val contentRev: Int = 0,
    /** 服务端编辑并发修订，不等于内容修订。 */
    val rev: Int = 0,
    /** 服务端目录更新时间（毫秒）；旧包为 0。 */
    val updatedAt: Long = 0L,
    /** 完整内容指纹；旧 Server 缺省时由客户端按题目 + 配置计算。 */
    val contentHash: String = "",
    val gid: String = "",
    val downloadedAt: Long = 0L,
    /** not_downloaded / local / downloaded / incomplete。 */
    val downloadState: String = DOWNLOAD_NOT_DOWNLOADED,
    val downloadSizeBytes: Long = 0L,
    val downloadError: String = "",
    /** 最近一次在线目录里的版本；本地没下载时也能展示服务端版本。 */
    val remoteContentRev: Int = 0,
    val remoteRev: Int = 0,
    val remoteUpdatedAt: Long = 0L,
    val remoteContentHash: String = "",
    /** 在线目录比已安装包新；旧本地包只表示可核对，不假装精确知道有更新。 */
    val updateAvailable: Boolean = false,
    /** 卷级可编辑配置（字数口径、材料布局等），JSON 对象。 */
    val configJson: String = "{}",
    val questions: List<Question> = emptyList(),
    /** 仅目录查询提供，未加载题面时不能用空列表推断题型。 */
    val subjectiveCount: Int? = null,
) {
    companion object {
        const val DOWNLOAD_NOT_DOWNLOADED = "not_downloaded"
        const val DOWNLOAD_UNAVAILABLE = "unavailable"
        const val DOWNLOAD_LOCAL = "local"
        const val DOWNLOAD_QUEUED = "queued"
        const val DOWNLOAD_DOWNLOADING = "downloading"
        const val DOWNLOAD_VERIFYING = "verifying"
        const val DOWNLOAD_INSTALLING = "installing"
        const val DOWNLOAD_DOWNLOADED = "downloaded"
        const val DOWNLOAD_UPDATE_AVAILABLE = "update_available"
        const val DOWNLOAD_FAILED = "failed"
        const val DOWNLOAD_CANCELLED = "cancelled"
        const val DOWNLOAD_INCOMPLETE = "incomplete"
    }

    /** 旧全量导入已有正文：允许离线使用，但没有可信下载版本。 */
    val isLocallyUsable: Boolean
        get() = downloadedAt > 0L || questionCount > 0 || questions.isNotEmpty() ||
            downloadState == DOWNLOAD_LOCAL || downloadState == DOWNLOAD_DOWNLOADED ||
            downloadState == DOWNLOAD_UPDATE_AVAILABLE

    /** 展示用版本号：优先已安装版本，未下载时退回在线目录版本。 */
    val displayContentRev: Int
        get() = if (contentRev > 0) contentRev else remoteContentRev

    /** 展示用更新时间（毫秒）：优先已安装时间，其次在线目录时间。 */
    val displayUpdatedAt: Long
        get() = if (updatedAt > 0) updatedAt else remoteUpdatedAt

    /** 当前是否需要在开练前先下载正文。 */
    val needsDownload: Boolean
        get() = !isLocallyUsable && downloadState != DOWNLOAD_QUEUED &&
            downloadState != DOWNLOAD_DOWNLOADING && downloadState != DOWNLOAD_VERIFYING &&
            downloadState != DOWNLOAD_INSTALLING
}

/** 单题作答结果 */
data class AnswerResult(
    val question: Question,
    val userAnswer: String,
    val earned: Double,
    val full: Double,
    val correct: Boolean,
    val partial: Boolean,
    /** 该题还没有标准答案（导入时缺答案、尚未补充），暂不参与判分 */
    val pending: Boolean = false,
    /** 已作答主观题尚未人工确认；不进入错误数，也不能把建议分当最终分。 */
    val pendingReview: Boolean = false,
    /** 人工确认分；null = 尚未确认，0.0 是合法确认结果。 */
    val selfEarned: Double? = null,
    /** 评分状态：PENDING_REVIEW / CONFIRMED；旧记录为空。 */
    val reviewStatus: String? = null,
    /** 已确认量表各维度得分 JSON；普通评分或撤回后为 null。 */
    val rubricScoresJson: String? = null,
    /** 最近一次 AI 初评建议原文；仅作建议，不等于 [selfEarned]。 */
    val aiSuggestionJson: String? = null,
    /** 已交卷记录中的结构化作答；旧记录或普通选择题可能为 null。 */
    val answerState: AnswerState? = null,
    /** 服务端评分版本 / 来源 / 时间；旧本地记录为空或 0。 */
    val gradingVersion: String = "",
    val gradingSource: String = "",
    val gradedAt: Long = 0L,
    /** 教师或评分端评语；空串表示没有评语。 */
    val comment: String = "",
    /** 本地评分修订与服务端变更修订分开保存。 */
    val answerRev: Int = 1,
    val serverRev: Int = 0,
    val position: Int = 0,
    /** Transient local provenance: only true for a completed local record with a real frozen question row. */
    val verifiedFrozenNumericSpec: Boolean = false,
) {
    /** 状态：right/partial/wrong/blank/pending_key/pending_review。 */
    val status: String
        get() = when {
            pending -> "pending_key"
            pendingReview -> "pending_review"
            userAnswer.isBlank() -> "blank"
            correct -> "right"
            partial -> "partial"
            else -> "wrong"
        }

    /** 已确认的主观题才使用人工分；其它题使用自动判分。 */
    val effectiveEarned: Double
        get() = if (reviewStatus == ReviewStatus.CONFIRMED.code && selfEarned != null) {
            selfEarned.coerceIn(0.0, full)
        } else {
            earned
        }
}

/** 考试记录 */
data class ExamRecord(
    val id: Long = 0L,
    val paperId: Long = 0L,
    val name: String = "",
    val mode: String = "",
    val startedAt: Long = 0L,
    val submittedAt: Long = 0L,
    val durationSec: Int = 0,
    val totalCount: Int = 0,
    val answeredCount: Int = 0,
    val correctCount: Int = 0,
    val partialCount: Int = 0,
    val score: Double = 0.0,
    val fullScore: Double = 0.0,
    /** 本次作答被标记（细线星）的题目 id；交卷时随记录落库，回看记录可见 */
    val marked: Set<Long> = emptySet(),
    /** 记录状态：done 已完成 / ongoing 进行中 / abandoned 已中断；后两者都是「未完成」 */
    val status: String = "done",
    /** 所属试卷名（记录列表拿它当标题，别让列表里全是「练习记录」） */
    val paperName: String = "",
    /**
     * 答题范围：空串 = 整卷，`s:<题 id>` = 一个大类，`m:<题 id>` = 一则材料。
     * 分模块答题的记录点回来续做时，靠它回到同一个范围（见 [ExamScope]）。
     */
    val scope: String = "",
    val correctRate: Double = 0.0,
    /** v21 会话标识；旧记录为空，按旧 mode 兼容展示。 */
    val clientSessionId: String = "",
    /** v21 会话模式；旧记录为空，按旧 mode 兼容展示。 */
    val sessionMode: String = "",
    /** v21 题目来源；旧记录为空。 */
    val sourceType: String = "",
    /** 开考模板（如 paper_exam / wrong_redo）；旧记录为空。 */
    val preset: String = "",
    /** not_required / pending_review / complete；旧记录为空。 */
    val gradingStatus: String = "",
    val gradingVersion: String = "",
    val gradingSource: String = "",
    val gradedAt: Long = 0L,
    val serverRev: Int = 0,
    /** 只表示本机会话题集已建立；旧记录/纯服务端记录为 false，提示题干可能已变化。 */
    val hasQuestionSnapshot: Boolean = false,
    val contentFingerprint: String = "",
    /** 服务端/同步映射使用的全局记录 id；未同步的本地记录可能为空。 */
    val gid: String = "",
    val results: List<AnswerResult> = emptyList()
) {
    /** 待补答案的题数（这些题不参与判分） */
    val pendingCount: Int get() = results.count { it.pending }

    /** 已完成：交了卷，有成绩可看 */
    val isDone: Boolean get() = status == "done"

    /** 还在做：可以从记录列表点回去接着答 */
    val isOngoing: Boolean get() = status == "ongoing"

    /**
     * 列表标题：默认用卷名；分模块答题的记录名是「卷名 · 资料分析」，比卷名更长且以卷名开头，
     * 这时候整条用记录名——不然列表里三条「2024国考行测」谁也分不清是整卷还是哪个模块。
     * 卷子删了才退回记录自带的名称。
     */
    val displayTitle: String
        get() = when {
            paperName.isBlank() -> name.ifBlank { "练习记录" }
            name.length > paperName.length && name.startsWith(paperName) -> name
            else -> paperName
        }
}
