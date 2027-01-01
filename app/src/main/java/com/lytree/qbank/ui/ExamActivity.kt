package com.lytree.qbank.ui

import com.lytree.qbank.ui.annotation.InkOverlay
import com.lytree.qbank.ui.annotation.InkToolbarController
import com.lytree.qbank.ui.annotation.openNoteEditor
import com.lytree.qbank.ui.exam.AnswerImportUi
import com.lytree.qbank.ui.exam.InlineAnswerCard
import com.lytree.qbank.ui.exam.PaperTextConfig
import com.lytree.qbank.ui.exam.QuestionCardBinder
import com.lytree.qbank.ui.exam.QuestionListAdapter
import com.lytree.qbank.ui.exam.QuestionPagerAdapter
import com.lytree.qbank.ui.exam.PaceExamController
import com.lytree.qbank.ui.exam.PaceSetupDialog
import com.lytree.qbank.engine.PaceExamFocus
import com.lytree.qbank.engine.PaceExamCheckpoint
import com.lytree.qbank.data.db.PaceStore
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.data.cloud.PaceSyncCoordinator
import com.lytree.qbank.ui.exam.QuestionTimer
import com.lytree.qbank.ui.exam.configurePracticeInk
import com.lytree.qbank.ui.exam.isLongTextAnswer
import com.lytree.qbank.ui.exam.renderPracticeHeader
import com.lytree.qbank.ui.grading.AiExplainDialog
import com.lytree.qbank.ui.layout.ScreenAdapt
import com.lytree.qbank.ui.layout.SplitPaneController
import com.lytree.qbank.ui.layout.QuestionSwitchMotion
import com.lytree.qbank.ui.layout.applySystemBarColors
import com.lytree.qbank.ui.layout.applySystemBarIcons
import com.lytree.qbank.ui.widget.FbDialog

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.lytree.qbank.ui.settings.SettingsExamPrefs
import android.os.CountDownTimer
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.MotionEvent
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.lytree.qbank.R
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.ExamProgress
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.data.model.ExamScope
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.PaperRef
import com.lytree.qbank.data.model.PaperStructure
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.SessionItemSpec
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.data.model.TaskKind
import com.lytree.qbank.databinding.ActivityExamBinding
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.data.db.DraftAnswerRow
import com.lytree.qbank.engine.ExamBaselinePolicy
import com.lytree.qbank.engine.ExamAutoAdvance
import com.lytree.qbank.engine.ExamOrder
import com.lytree.qbank.engine.SessionMode
import com.lytree.qbank.engine.SessionPolicy
import com.lytree.qbank.engine.SessionPreferences
import com.lytree.qbank.engine.SessionPreset
import com.lytree.qbank.engine.SessionRequest
import com.lytree.qbank.engine.SessionSettings
import com.lytree.qbank.engine.Judge
import com.lytree.qbank.engine.Policy
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/**
 * 答题页（竖屏）。
 *
 * - **顶栏**：闹钟+倒计时 / 居中标题「试卷名（题数）」/ 交卷 / 答题卡 / 更多（退出走系统返回，
 *   左上角不挂关闭图标）
 * - **内容**：连续滚动的多题浏览（默认模式），每题 = 题目行（题号+题型+标记/笔记/收藏）+ 题干 + 选项
 * - **更多面板**：字号（小/中/大）、日间/夜间、多题浏览/单题浏览
 * - **答题卡**：底部弹层，圆形题号 + 按科目分组 + 通栏交卷
 *
 * 交互要点：
 * - 手写标注（触控笔）叠在题目之上，笔迹跟随本次作答记录按题目 / 材料分别持久化，切题不丢；
 * - 标记 / 收藏 / 笔记按题保存；
 * - 倒计时到点自动交卷，提前 5 分钟提醒。
 */
class ExamActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_PAPER_ID = "paper_id"
        const val EXTRA_PACE_CONFIGURE="pace_configure"
        const val EXTRA_PAPER_NAME = "paper_name"

        /**
         * 答题范围：空串 / 不带 = 整卷，`s:<题 id>` = 只做一个大类，`m:<题 id>` = 只做一则材料。
         *
         * 首页树（[com.lytree.qbank.ui.paper.PaperListFragment]）点某一层时带进来，
         * 进来之后题号、答题卡、判分、记录都只看这一截；返回记录列表续做时也从记录里带回这个值。
         */
        const val EXTRA_SCOPE_KEY = "scope_key"

        /** 开考模板：paper_exam / paper_practice / recite / wrong_redo / favorite_redo / review_due / custom_scope。 */
        const val EXTRA_SESSION_PRESET = "session_preset"

        /** 续做既有会话：记录列表点「继续」时传入，绝不能只靠卷 + 范围猜。 */
        const val EXTRA_CLIENT_SESSION_ID = "client_session_id"

        /** 动态题集：按给定题目 id 顺序开考（错题/收藏/到期复习中心使用），优先于整卷。 */
        const val EXTRA_QUESTION_IDS = "question_ids"

        /** 本次会话显式覆盖项（可选）：不支持时按模板默认值。 */
        const val EXTRA_TIMING_ENABLED = "timing_enabled"
        const val EXTRA_DURATION_MIN = "duration_min"
        const val EXTRA_ORDER = "order_mode"

        /** 仅用于明确的新会话：题量 <= 0 表示全部；过滤掉已有有效作答的题。 */
        const val EXTRA_COUNT = "question_count"
        const val EXTRA_UNANSWERED_ONLY = "unanswered_only"

        /** 用户从开考配置明确开始；记录页续做不传，进程重建由 resumeSessionId 排除。 */
        const val EXTRA_NEW_SESSION = "new_session"
        const val EXTRA_SOURCE_RECORD = "source_record"

        private const val PREFS = "exam_prefs"
        private const val KEY_FONT_SCALE = "font_scale"
        private const val KEY_AUTO_NEXT = "auto_next"
        private const val KEY_MULTI_BROWSE = "multi_browse"
        /** 平板新版式（材料组一题一页）只清一次老的「多题浏览」标记 */
        private const val KEY_TABLET_SPLIT_SEEN = "tablet_split_seen"
        private const val KEY_COMPACT = "compact_mode"

        /**
         * 草稿记录的来源标记（存在 records.mode）。
         * 答题页与分屏页各用一份，标注 / 续做互不串记录。
         */
        private const val DRAFT_SOURCE = "exam"
        private const val KEY_STATE_SESSION_ID = "exam_client_session_id"

        /** 字号档位：小 / 中 / 大（整组比最初放大一号，默认「中」= 1.15，做题字太小看不清） */
        private val FONT_SCALES = floatArrayOf(1.0f, 1.15f, 1.3f)
    }

    private lateinit var binding: ActivityExamBinding
    private lateinit var db: QBankDb

    /**
     * 题目的唯一持有者。两套适配器共享这一个可变列表实例，
     * 补完答案后就地 clear + addAll，列表位置与作答状态都不用重建。
     */
    private val questions = ArrayList<Question>()
    /**
     * 试卷三级结构（大类题型 → 材料 → 题目）。
     * 单题分页、多题卷面的材料去重与说明卡、答题卡分组、弹出材料/分屏的组定位都从这里取数；
     * 题目集合变了（补答案后重读整卷）就重建一份，见 [rebuildStructure]。
     */
    private lateinit var structure: PaperStructure
    private val answers = HashMap<Long, String>()
    /** 与 [answers] 同题对应的结构状态；updatedAt 用于阻止旧快照覆盖新输入。 */
    private val answerStates = HashMap<Long, AnswerState>()
    private val gapScratchMemory=HashMap<String,com.lytree.qbank.engine.SevenGapScratch>()
    private fun gapScratch(q:Question):com.lytree.qbank.engine.SevenGapScratch?{if(reciteMode||submitted)return null;val p=com.lytree.qbank.engine.SevenGapProjection.from(q)?:return null;val key=com.lytree.qbank.engine.SevenGapProjection.identity(sessionKey,recordId.toString(),q.gid,q.id.toString(),p.fingerprint);return gapScratchMemory[key]?:com.lytree.qbank.engine.SevenGapScratchStore(this,sessionKey,recordId).load(q,p)?.also{gapScratchMemory[key]=it}}
    private fun setGapScratch(q:Question,value:com.lytree.qbank.engine.SevenGapScratch){if(reciteMode||submitted||submitting)return;val p=com.lytree.qbank.engine.SevenGapProjection.from(q)?:return;val key=com.lytree.qbank.engine.SevenGapProjection.identity(sessionKey,recordId.toString(),q.gid,q.id.toString(),p.fingerprint);val v=value.verified(p);gapScratchMemory[key]=v;try{com.lytree.qbank.engine.SevenGapScratchStore(this,sessionKey,recordId).save(q,p,v)}catch(e:Exception){Toast.makeText(this,"排除草稿未保存",Toast.LENGTH_SHORT).show()}}
    private val marked = HashSet<Long>()
    private val favorites = HashSet<Long>()
    /** 缺答案引导后，导入/补录成功只自动继续这一次交卷。 */
    private var submitAfterAnswerEntry = false
    private var timer: CountDownTimer? = null
    private var paperId = 0L
    /** 本次作答的记录 id（草稿）：一进页面就落库，标注与每题用时都按它存，交卷时转正 */
    private var recordId = 0L
    private var materialReadingOwner = ""
    /** 记录标题（题头卷名，记录列表里显示的就是它） */
    private var recordName = ""
    /** 卷名：进页面时随试卷一起读回，顶栏缺 EXTRA_PAPER_NAME 时用它兜底（不再为标题再查一次库） */
    private var paperName = ""
    /** 答题范围（整卷 / 一个大类 / 一则材料）：题目、进度、记录都按它分桶 */
    private var scope: ExamScope = ExamScope.FULL
    /** 范围的落库短串，空串 = 整卷 */
    private var scopeKey = ""
    /** 顶栏 / 记录用的完整标题：卷名（· 范围） */
    private var displayTitle = ""
    /** 每题用时：切题时把上一题的秒数累加进库 */
    private lateinit var questionTimer: QuestionTimer
    private var paceController:PaceExamController?=null
    private var paceVisible=false
    /** 判题规则：进页面时随启动批量读一起取回，卡片渲染与交卷判分都用它（不再每次绑定查库） */
    private var judgePolicy: Policy = Policy.DEFAULT
    private var paperTextConfig = PaperTextConfig()
    private var paperConfigJson = "{}"
    /** 本范围的原始卷序；关闭随机/题目补录后恢复，不被洗牌覆盖。 */
    private var paperOrder: List<Question> = emptyList()

    /**
     * 进页面时一次性批量读回的数据。
     *
     * 原来 `getPaper` 之外还有 ensureDraftRecord / recordStartedAt / listFavoriteIds / getProgress
     * 在主线程串行查，现在全部并进同一个 IO 批，主线程只负责装配 UI。
     */
    private class StartupData(
        val paperName: String,
        /** 卷名（· 范围）：顶栏与记录标题都用它 */
        val displayTitle: String,
        val questions: List<Question>,
        val durationMin: Int,
        val recordName: String,
        val recordId: Long,
        val startedAt: Long,
        val sessionStartWall: Long,
        val favorites: Set<Long>,
        val progress: ExamProgress?,
        val policy: Policy,
        val paperConfigJson: String,
        val paperProfile: String,
        val settings: SessionSettings,
        val sessionKey: String,
        val drafts: List<DraftAnswerRow>,
        val elapsedSec: Int,
        val lastPosition: Int?,
    )
    private var durationMin = 0
    private var startedAt = 0L
    private var submitted = false
    /** 交卷数据库事务进行中；用于防重入，不等待 UI 线程。 */
    private var submitting = false
    private var revealAnswers = false
    private val questionMotion = QuestionSwitchMotion { binding.inkOverlay.invalidate() }
    private var inkMode = false
    private var ignoreBackTapUntil = 0L
    /** 紧凑模式：收紧题干行距与选项留白。 */
    private var compactMode = false
    /** 背题模式：只读展示答案，不把查看答案计作作答；仅本次会话有效。 */
    private var reciteMode = false
    /** 本次开考的不可变设置；UI 的模式判断都从它派生，不再散落字符串。 */
    private var sessionSettings: SessionSettings? = null
    /** 随记录保存的客户端会话 id：题序、位置、续做都按它隔离。 */
    private var sessionKey = ""
    /** 「笔」按钮的用法提示只在本次进入页面时弹一次，别每点一下都弹 */
    private var inkHintShown = false

    /** 字号缩放系数 */
    private var fontScale = 1f
    /** 是否多题浏览（参考应用默认多题） */
    private var multiBrowse = true
    private var autoNext = true
    private var pendingAutoNext: Runnable? = null
    private var materialPages = false
    private val useList get() = multiBrowse && !materialPages
    /** 夜间模式 */
    private var nightMode = false
    /** 当前最靠上的题目位置（答题卡高亮「当前题」用） */
    private var currentPos = 0
    /**
     * 等待翻页落定后要在页内滚到的题号（材料组页一页多题，换页后还要滚到那一题）。
     * -1 表示没有待处理目标。
     */
    private var pendingPageFocus = -1

    // ---------------- 答题进度续做 ----------------

    /** 上次退出时已用掉的秒数（续做时从这里继续倒计时） */
    private var elapsedBaseSec = 0
    /** 本次会话开始时刻（计算「本次会话已用时」用） */
    private var sessionStartWall = 0L
    /** 倒计时当前剩余秒数（onTick 维护，-1 表示还没起表） */
    private var lastRemainingSec = -1
    /** 本次起表时的剩余秒数；限时累计只能加“本次实际走过”的秒数。 */
    private var timerStartRemainingSec = -1

    /**
     * 练习 / 复习会话走**正计时**：只累计用时，不倒计时、不到点自动交卷。
     * 考试模式（[SessionMode.EXAM]）保持倒计时，与参考应用「练习模式 / 考试模式」同一口径。
     */
    private val countUpTimer: Boolean
        get() = sessionSettings?.mode == SessionMode.PRACTICE ||
            sessionSettings?.mode == SessionMode.REVIEW

    /** 正计时每秒刷新（倒计时用 [timer]，两者不会同时跑） */
    private val uiHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val countUpTick = object : Runnable {
        override fun run() {
            binding.tvTimer.text = clockText(elapsedSec())
            uiHandler.postDelayed(this, 1000L)
        }
    }

    // ---------------- 弹出材料：就地左右分屏 ----------------

    /** 平板判定：最小屏宽 ≥ 600dp（与系统 sw600dp 断点一致）。平板单题浏览默认一题一页 */
    private val isTablet: Boolean
        get() = ScreenAdapt.isTablet(resources.configuration)

    /** 是否处于「弹出材料」左右分屏状态（就地分屏，可收起还原） */
    private val splitMode: Boolean
        get() = ::splitPane.isInitialized && splitPane.isOpen

    /**
     * 就地左右分屏：左栏材料 / 右栏整组题。
     *
     * 版式、分页、中缝拖拽、左轨拖拽条、写画锚点全在 [SplitPaneController] 里——
     * **解析页用的是同一个类**，两页的手感（含中缝比例记忆、左栏「弹出材料」）才是同一份，
     * 不会各写一套慢慢走偏。
     */
    private lateinit var splitPane: SplitPaneController

    private lateinit var inkToolbar: InkToolbarController
    /** 多题浏览适配器（连续滚动） */
    private lateinit var adapter: QuestionListAdapter
    /** 单题浏览适配器（ViewPager2，一屏一题） */
    private lateinit var pagerAdapter: QuestionPagerAdapter

    /** 全屏写作返回：只合并当前题，随后走原有 500ms 增量保存。 */
    private val writingLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != RESULT_OK) {
            applyProgressFromDb()
            return@registerForActivityResult
        }
        val data = result.data
        val qid = data?.getLongExtra(WritingActivity.EXTRA_QUESTION_ID, 0L) ?: 0L
        val q = questions.firstOrNull { it.id == qid }
        if (q != null) {
            val text = data?.getStringExtra(WritingActivity.EXTRA_TEXT).orEmpty()
            answers[q.id] = text
            answerStates[q.id] = AnswerState.text(
                q.id, text, AnswerState.KIND_SUBJECTIVE, System.currentTimeMillis()
            )
            onTextAnswered(q)
            currentPos = questions.indexOfFirst { it.id == q.id }.takeIf { it >= 0 } ?: currentPos
            refreshCard(q)
            if (data?.getBooleanExtra(WritingActivity.EXTRA_OPEN_INK, false) == true) {
                binding.root.post { startInkFor(q) }
            } else if (!useList) {
                binding.root.post { locateInPage(currentPos) }
            }
        } else {
            applyProgressFromDb()
        }
    }

    /** 补答案：选一个答案文件，解析匹配后写回本卷题目（0.5.x 的「导入答案」） */
    private val answerPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) importAnswers(uri) else submitAfterAnswerEntry = false
    }

    /** 补录答案：不用答案文件，直接在补录页逐题填；回来后整页重建，卷面就有标准答案了 */
    private val answerEntryLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) {
            reloadQuestions(afterAnswerEntry = true)
        } else {
            submitAfterAnswerEntry = false
        }
    }

    /** 答题卡返回：底部「交卷」或点题号跳转（原 startActivityForResult 的 onActivityResult） */
    private var inlineAnswerCard: InlineAnswerCard? = null

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        // 进程被杀后重建：带上本场会话，才能回到原记录而不是另起一场。
        if (sessionKey.isNotBlank()) {
            outState.putString(KEY_STATE_SESSION_ID, sessionKey)
        }
    }

    private suspend fun confirmQuestionUpdates(count: Int): Boolean = withContext(Dispatchers.Main) {
        if (isFinishing || isDestroyed) return@withContext false
        val choice = CompletableDeferred<Boolean>()
        val dialog = FbDialog.confirm(
            this@ExamActivity,
            title = "有 $count 道题已更新",
            message = "是否更新本次练习中的这些题目？题目数量、顺序、已有作答和用时都会保留。若选项或题型有变化，请重新核对答案。",
            okText = "更新题目",
            cancelText = "沿用原题",
            onOk = { choice.complete(true) },
            onCancel = { choice.complete(false) },
        )
        try {
            choice.await()
        } finally {
            dialog.dismiss()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 手机继续锁竖屏（答题页是按竖屏设计的）；平板不能锁——见 ScreenAdapt 里的说明
        ScreenAdapt.applyOrientation(this)
        binding = ActivityExamBinding.inflate(layoutInflater)
        setContentView(binding.root)
        setupBackNavigation()
        db = QBankDb.get(this)

        loadPrefs()

        paperId = intent.getLongExtra(EXTRA_PAPER_ID, 0L)
        scopeKey = intent.getStringExtra(EXTRA_SCOPE_KEY).orEmpty()
        // 续做键：记录列表显式传入；进程重建时从 savedInstanceState 拿回来。
        val resumeSessionId = savedInstanceState?.getString(KEY_STATE_SESSION_ID)
            ?: intent.getStringExtra(EXTRA_CLIENT_SESSION_ID).orEmpty()
        val explicitNewSelection = resumeSessionId.isBlank() &&
            intent.getBooleanExtra(EXTRA_NEW_SESSION, false)
        // 启动时的必要读**合并成一批**放 IO：读卷 + 建/取草稿记录 + 首次开始时间 + 收藏 + 未交卷进度 + 判题规则。
        // 原来除了读卷以外都在主线程串行查库，进卷时首帧要等这几次查询；现在主线程只做装配。
        lifecycleScope.launch {
            val data = withContext(Dispatchers.IO) {
                val resumeId = resumeSessionId.takeIf { it.isNotBlank() }?.let { db.findOngoingSession(it) }
                val sourceId = intent.getLongExtra(EXTRA_SOURCE_RECORD, 0L)
                val original = when {
                    resumeId != null -> db.sessionQuestions(resumeId)
                    sourceId > 0 -> db.getRecord(sourceId)?.results?.map { it.question }.orEmpty()
                    else -> emptyList()
                }
                if (sourceId > 0 && original.isEmpty()) return@withContext null
                val paper = run {
                    if (original.isNotEmpty()) {
                        return@run db.getPaperOrGroup(paperId)?.copy(questions = original)
                            ?: Paper(id = paperId, name = intent.getStringExtra(EXTRA_PAPER_NAME).orEmpty(), questions = original)
                    }
                    val ids = intent.getLongArrayExtra(EXTRA_QUESTION_IDS)
                    if (ids != null && ids.isNotEmpty()) {
                        val qs = db.getQuestionsInOrder(ids.toList())
                        if (qs.isEmpty()) null else Paper(
                            id = 0L,
                            name = intent.getStringExtra(EXTRA_PAPER_NAME).orEmpty().ifBlank { "动态题集" },
                            sourceKind = com.lytree.qbank.data.model.PaperKind.OTHER,
                            questions = qs,
                        )
                    } else {
                        db.getPaperOrGroup(paperId)
                    }
                } ?: return@withContext null
                if (paper.questions.isEmpty()) return@withContext null
                // 答题范围：整卷 / 一个大类 / 一则材料。先按整卷建结构，再切出这次要做的那些题
                // （范围对不上时 resolve() 会逐级退回，不会给出一张空卷）
                val full = PaperStructure(paper.questions)
                val scoped = ExamScope.fromKey(scopeKey)
                val scopeQuestions = original.ifEmpty { scoped.resolve(full) }
                val scopeTitle = scoped.label(full)
                // 从记录页续做时，题集已由 session_items 固化，绝不能再按新条件截取。
                val hasLaunchSelection = explicitNewSelection
                val scopedQuestions = if (hasLaunchSelection) {
                    com.lytree.qbank.engine.ExamSelection.select(
                        scopeQuestions,
                        if (intent.getBooleanExtra(EXTRA_UNANSWERED_ONLY, false)) {
                            db.answeredQuestionIds()
                        } else {
                            emptySet()
                        },
                        com.lytree.qbank.engine.ExamSelectionOptions(
                            randomOrder = intent.getStringExtra(EXTRA_ORDER) == "random",
                            count = intent.getIntExtra(EXTRA_COUNT, 0).coerceAtLeast(0),
                            unansweredOnly = intent.getBooleanExtra(EXTRA_UNANSWERED_ONLY, false),
                        ),
                    )
                } else {
                    scopeQuestions
                }
                if (scopedQuestions.isEmpty()) return@withContext null
                val wall = System.currentTimeMillis()
                val base = intent.getStringExtra(EXTRA_PAPER_NAME)?.takeIf { it.isNotBlank() }
                    ?: paper.name.ifBlank { "练习记录" }
                // 记录名带范围：「资料分析模块」在记录列表里能一眼看出只做了这一截
                val name = if (scopeTitle.isBlank()) base else "$base · $scopeTitle"
                val storedHeader = resumeId?.let { db.sessionHeader(it) }
                val storedPreset = storedHeader?.preset?.takeIf { it.isNotBlank() }
                    ?: when (storedHeader?.sessionMode) {
                        SessionMode.PRACTICE.code -> SessionPreset.PAPER_PRACTICE.code
                        SessionMode.REVIEW.code -> SessionPreset.REVIEW_DUE.code
                        SessionMode.RECITE.code -> SessionPreset.RECITE.code
                        else -> null
                    }
                // 普通卷无显式模板时固定回退考试；旧 practice_mode 等全局偏好不参与开考。
                val preset = ExamBaselinePolicy.launchPreset(
                    intent.getStringExtra(EXTRA_SESSION_PRESET), storedPreset,
                )
                val storedSettings = storedHeader?.settingsJson?.takeIf { it.isNotBlank() }
                    ?.let { runCatching { org.json.JSONObject(it) }.getOrNull() }
                val explicit = SessionPreferences(
                    timingEnabled = if (intent.hasExtra(EXTRA_TIMING_ENABLED)) {
                        intent.getBooleanExtra(EXTRA_TIMING_ENABLED, true)
                    } else if (storedSettings?.has("timingEnabled") == true) {
                        storedSettings.optBoolean("timingEnabled")
                    } else null,
                    durationMin = if (intent.hasExtra(EXTRA_DURATION_MIN)) {
                        intent.getIntExtra(EXTRA_DURATION_MIN, 0).coerceAtLeast(0)
                    } else if (storedSettings?.has("durationMin") == true) {
                        storedSettings.optInt("durationMin", 0).coerceAtLeast(0)
                    } else null,
                    order = intent.getStringExtra(EXTRA_ORDER)?.takeIf { it.isNotBlank() }
                        ?: storedSettings?.optString("order")?.takeIf { it.isNotBlank() },
                )
                // 限时卷按题量折算：20 题的资料分析模块只给整卷时长的 20 分之一，别让「时间到」把模块卷逼死
                val scaled = scaledDuration(paper.durationMin, scopedQuestions.size, paper.questions.size)
                val launchDefaults = SessionPolicy.paperDefaults(paper.configJson)
                val paperDefaults = launchDefaults.copy(
                    durationMin = launchDefaults.durationMin ?: scaled.coerceAtLeast(0),
                )
                val settings = SessionPolicy.resolve(
                    SessionRequest(
                        preset = preset,
                        paperKind = paper.sourceKind.code,
                        profile = paper.profile.code,
                        scopeKey = scoped.key,
                        sourceKey = scoped.key,
                        explicit = explicit,
                        paperDefaults = paperDefaults,
                        randomSeed = wall,
                    )
                )
                // 背题不创建作答记录；其余模板一进卷就落一条未完成记录。
                // 优先显式续做键；否则同卷同范围且模板/模式兼容的未完成会话可续做；
                // 动态题集（错题/收藏/到期/自选）必须新建，否则两次重练会串答案。
                val dynamic = settings.preset in setOf(
                    SessionPreset.WRONG_REDO, SessionPreset.FAVORITE_REDO,
                    SessionPreset.REVIEW_DUE, SessionPreset.CUSTOM_SCOPE,
                )
                val launchSession = if (resumeSessionId.isBlank() && !dynamic && !hasLaunchSelection) {
                    db.findOngoingSessionForLaunch(
                        paperId, scoped.key, settings.mode.code, settings.preset.code,
                    )
                } else null
                val cid = if (settings.createsRecord) {
                    resumeSessionId.ifBlank {
                        launchSession?.second?.takeIf { it.isNotBlank() }
                            ?: if (launchSession != null) "" else "local:" + java.util.UUID.randomUUID()
                    }
                } else ""
                val rid = if (settings.createsRecord) {
                    db.ensureDraftRecord(
                        paperId, DRAFT_SOURCE, wall, name, scoped.key, scopedQuestions.size,
                        clientSessionId = cid,
                        sessionMode = settings.mode.code,
                        sourceType = settings.sourceType.code,
                        preset = settings.preset.code,
                        settingsJson = settings.toJson(),
                        selectionJson = org.json.JSONObject()
                            .put("scope", scoped.key)
                            .put("count", scopedQuestions.size)
                            .put("requestedCount", intent.getIntExtra(EXTRA_COUNT, 0))
                            .put("unansweredOnly", intent.getBooleanExtra(EXTRA_UNANSWERED_ONLY, false))
                            .toString(),
                        paperKindSnapshot = paper.sourceKind.code,
                        profileSnapshot = paper.profile.code,
                        originalQuestions = original,
                        // 开考即固化题集：之后原卷改序/停题/删题，旧会话仍按当时的题与顺序恢复。
                        items = scopedQuestions.map {
                            SessionItemSpec(
                                questionId = it.id,
                                sourcePaperId = paper.id,
                                sourceKind = settings.sourceType.code,
                                paperKindSnapshot = paper.sourceKind.code,
                                profileSnapshot = paper.profile.code,
                            )
                        },
                    )
                } else 0L
                val resumed = when (rid) {
                    resumeId -> original
                    launchSession?.first -> db.sessionQuestions(rid)
                    else -> emptyList()
                }
                val sessionQuestions = if (resumed.isEmpty() || savedInstanceState != null) {
                    resumed.ifEmpty { scopedQuestions }
                } else {
                    val updates = db.pendingQuestionUpdates(rid, resumed)
                    if (updates.isNotEmpty() && confirmQuestionUpdates(updates.size)) {
                        if (!db.applyQuestionUpdates(rid, updates)) {
                            withContext(Dispatchers.Main) {
                                Toast.makeText(this@ExamActivity, "记录或题库已变化，请重新打开练习", Toast.LENGTH_LONG).show()
                                finish()
                            }
                            return@withContext null
                        }
                        db.sessionQuestions(rid)
                    } else resumed
                }
                // 续做时沿用最初那次的开始时间，别每进一次就把「开始时间」刷成今天
                val firstStart = if (rid > 0L) {
                    db.recordStartedAt(rid).takeIf { it > 0L } ?: wall
                } else wall
                val ongoingRecord = if (rid > 0L) db.recordById(rid) else null
                val header = if (rid > 0L) db.sessionHeader(rid) else null
                val sessionKey = if (rid > 0L) db.recordClientSessionId(rid).ifBlank { cid } else ""
                StartupData(
                    paperName = paper.name,
                    displayTitle = name,
                    questions = sessionQuestions,
                    durationMin = settings.durationMin,
                    recordName = name,
                    recordId = rid,
                    startedAt = firstStart,
                    // 等待用户选择题目版本的时间不计入答题用时。
                    sessionStartWall = System.currentTimeMillis(),
                    // 收藏跨会话保留：从库里读出本卷题目的收藏状态（对齐参考应用「我的收藏」）
                    favorites = db.listFavoriteIds(),
                    progress = if (settings.createsRecord && paper.id > 0L) db.getProgress(paper.id, scoped.key) else null,
                    policy = db.getPolicy(),
                    paperConfigJson = paper.configJson,
                    paperProfile = paper.profile.code,
                    settings = settings,
                    sessionKey = sessionKey,
                    drafts = if (rid > 0L) db.loadDraftAnswers(rid) else emptyList(),
                    elapsedSec = ExamBaselinePolicy.restoredElapsedSec(
                        ongoingRecord?.durationSec ?: 0,
                    ),
                    // 只有存在草稿时才消费此位置；此时至少完成过一次进度保存，0 也是有效位置。
                    lastPosition = header?.lastPosition,
                )
            }
            if (isFinishing || isDestroyed) return@launch
            if (data == null) {
                android.widget.Toast.makeText(this@ExamActivity, "没有符合条件的题目", android.widget.Toast.LENGTH_SHORT).show()
                finish()
                return@launch
            }
            paperName = data.paperName
            paperOrder = data.questions.toList()
            sessionSettings = data.settings
            sessionKey = data.sessionKey
            reciteMode = data.settings.mode == SessionMode.RECITE
            val savedOrder = if (sessionKey.isNotBlank()) {
                ExamOrder.loadSession(this@ExamActivity, sessionKey, data.questions)
            } else {
                ExamOrder.load(this@ExamActivity, paperId, scopeKey, data.questions)
            }
            val ordered = savedOrder ?: if (data.settings.order == "random") {
                val shuffled = ExamOrder.groupedRandom(data.questions)
                if (sessionKey.isNotBlank()) ExamOrder.saveSession(this@ExamActivity, sessionKey, shuffled)
                shuffled
            } else {
                data.questions
            }
            questions.addAll(ordered)
            // 新会话草稿按 recordId + questionId 恢复；旧记录没有草稿时仍走 exam_progress。
            val hasDrafts = data.drafts.isNotEmpty()
            if (hasDrafts) applyDrafts(data.drafts)
            structure = PaperStructure(questions)
            materialPages = !isTablet && structure.groups.all { it.isMaterialGroup }
            // 范围的标题在 IO 批里按**整卷结构**算好（材料序号要数整卷里的第几则），这里直接用
            scope = ExamScope.fromKey(scopeKey)
            displayTitle = data.displayTitle
            durationMin = data.durationMin
            recordName = data.recordName
            recordId = data.recordId
            startedAt = data.startedAt
            sessionStartWall = data.sessionStartWall
            judgePolicy = data.policy
            paperConfigJson = data.paperConfigJson
            paperTextConfig = PaperTextConfig.fromJson(data.paperConfigJson)
                .copy(paperProfile = data.paperProfile)
            questionTimer = QuestionTimer(db).apply { bindRecord(recordId) }
            val paceOwner=StudyStore.currentOwner(this@ExamActivity)
            materialReadingOwner = paceOwner.key
            val paceRequested=!reciteMode && recordId>0 && intent.getBooleanExtra(EXTRA_PACE_CONFIGURE,false) && PaceSyncCoordinator.available(this@ExamActivity)
            val savedPace=withContext(Dispatchers.IO){
                if(recordId>0)PaceStore(db.readableDatabase).draft(paceOwner.key,recordId)?.checkpoint else null
            }
            if(savedPace!=null && !savedPace.finished) {
                val currentByGid=withContext(Dispatchers.IO){questions.associateBy{db.gidOf("question",it.id)?:it.gid}}
                val frozen=savedPace.config.questions.mapNotNull{currentByGid[it.questionGid]}
                if(frozen.size!=questions.size || frozen.distinctBy{it.id}.size!=frozen.size){
                    Toast.makeText(this@ExamActivity,"控时题序已变化，请保留原草稿并检查试卷",Toast.LENGTH_LONG).show()
                    finish();return@launch
                }
                questions.clear();questions.addAll(frozen);paperOrder=frozen.toList();structure=PaperStructure(questions)
                paceController=PaceExamController.restored(savedPace,paceOwner.key,recordId,PaceStore(db.writableDatabase),
                    ::paceStorageWarning,::paceNotice,::renderPace)
                questionTimer.setEnabled(false)
            } else if(paceRequested) questionTimer.setEnabled(false)


            val qids = questions.map { it.id }.toHashSet()
            favorites.addAll(data.favorites.filter { it in qids })

            setupList()
            setupPager()
            setupTopBar()
            setupMorePanel()
            setupInk()
            applyWindowInsets()

            // 「收起材料」/ 左栏「弹出材料」（整页看）/ 中缝拖拽：都由分屏控制器绑好，
            // 与解析页共用同一份实现（见 SplitPaneController）
            setupSplitPane()

            // 启动时就把上次选的浏览模式落到位（旧实现只在点按钮时才应用，偏好读了等于没读）
            applyBrowseMode()
            // 夜间模式同理：偏好读进来后必须真的落到界面上，否则重进 App 面板显示「夜间」、界面却是白底
            applyNightMode()
            updateHeader()
            // 有未交卷进度先问「继续 / 重新开始」，再起倒计时（剩余时间要从上次退出的地方接）
            // 背题不读写作答记录，不弹续做。
            fun beginExam(){
            when {
                hasDrafts || paceController!=null -> {
                    currentPos = lastSavedPosition(data.lastPosition)
                    applyBrowseMode()
                    syncInkQuestion()
                    // duration_sec 是上次 onPause/退出时已落库的累计做题秒数；
                    // started_at 是首次开考墙钟，直接相减会把两次会话之间的空档算进去。
                    startTimer(data.elapsedSec)
                }
                data.settings.createsRecord && !explicitNewSelection -> maybeResume(data.progress)
                else -> startTimer()
            }
                syncInkQuestion()
                if(paceController!=null) {
                    binding.switchRandomOrder.isEnabled=false
                    paceController?.visible(paceVisible)
                }
            }
            if(paceRequested && paceController==null) {
                val prepared=withContext(Dispatchers.IO) {
                    questions.map{db.gidOf("question",it.id)?:it.gid}.let{it to PaceStore(db.readableDatabase).profiles(paceOwner.key)}
                }
                if(prepared.first.any{it.isBlank()} || prepared.first.distinct().size!=questions.size){
                    questionTimer.setEnabled(true);paceNotice("当前题序缺少唯一稳定题目标识，控时未开启");beginExam()
                }else PaceSetupDialog.show(this@ExamActivity,prepared.first,prepared.second,
                    if(countUpTimer||durationMin<=0)null else durationMin*60){ config->
                    lifecycleScope.launch {
                        if(config==null)questionTimer.setEnabled(true)
                        else {
                            try {
                                val frozen=withContext(Dispatchers.IO){db.freezePaceSelection(recordId,questions.map{it.id})}
                                check(frozen==config.questions.map{it.questionGid})
                                val controller=PaceExamController.new(config,paceOwner.key,recordId,PaceStore(db.writableDatabase),::paceStorageWarning,::paceNotice,::renderPace)
                                withContext(Dispatchers.IO){controller.persistBeforeSubmit()}
                                paceController=controller
                                paperOrder=questions.toList()
                            }catch(e:Exception){paceStorageWarning();questionTimer.setEnabled(true)}
                        }
                        beginExam()
                    }
                }
            } else beginExam()
        }
    }

    // ---------------- 装配 ----------------

    /**
     * 限时卷按题量折算时长。
     *
     * 整卷 120 分钟、只做其中 20/135 题时给 ~18 分钟——不然一进「资料分析模块」就顶着一张
     * 两小时的倒计时，模块练习的节奏完全失真。不限时卷（[totalMin] <= 0）原样返回 0。
     */
    private fun scaledDuration(totalMin: Int, scopedCount: Int, totalCount: Int): Int {
        if (totalMin <= 0 || scopedCount <= 0 || totalCount <= 0) return totalMin
        if (scopedCount >= totalCount) return totalMin
        // 向上取整到分钟，至少给 1 分钟
        return ((totalMin.toLong() * scopedCount + totalCount - 1) / totalCount).toInt().coerceAtLeast(1)
    }

    private fun setupList() {
        adapter = QuestionListAdapter(
            practiceLayout = true,
            questions = questions,
            structure = structure,
            answers = answers,
            marked = marked,
            favorites = favorites,
            revealAnswers = revealAnswers || reciteMode,
            readOnly = reciteMode,
            policyProvider = { judgePolicy },
            fontScale = fontScale,
            compact = compactMode,
            onMarkToggle = { q -> toggleMark(q) },
            onFavoriteToggle = { q -> toggleFavorite(q) },
            onNoteClicked = { q -> showNoteDialog(q) },
            onInkClicked = { q -> startInkFor(q) },
            onAnswerChanged = { q -> onAnswered(q) },
            onTextAnswerChanged = { q -> onTextAnswered(q) },
            onStructuredAnswerChanged = { q, payload, summary -> onStructuredAnswered(q, payload, summary) },
            structuredLocked={submitted||submitting||reciteMode},gapScratchProvider=::gapScratch,onGapScratch=::setGapScratch,
            onFullScreenWrite = { q, text -> launchFullScreenWriting(q, text) },
            paperTextConfig = paperTextConfig,
            onMaterialExpand = { q -> showMaterialPopup(q) },
            answerStateProvider = { q -> answerStates[q.id] }
        )
        binding.questionList.layoutManager = LinearLayoutManager(this)
        binding.questionList.adapter = androidx.recyclerview.widget.ConcatAdapter(adapter, summaryFooter)
        binding.questionList.itemAnimator = null
        binding.questionList.addOnScrollListener(object : androidx.recyclerview.widget.RecyclerView.OnScrollListener() {
            override fun onScrolled(rv: androidx.recyclerview.widget.RecyclerView, dx: Int, dy: Int) {
                // 笔迹钉在题目卡上，卡片位置一变就得重画（RecyclerView 不触发视图树的滚动回调）
                binding.inkOverlay.invalidate()
                // 只有多题模式在滚动；单题模式的当前位置由 ViewPager2 回调维护，
                // 否则隐藏的列表会把手写笔迹 / 答题卡高亮带偏。
                if (!useList || inkMode || splitMode) return
                (rv.layoutManager as? LinearLayoutManager)?.findFirstVisibleItemPosition()
                    ?.let {
                        if (it in questions.indices && it != currentPos) {
                            currentPos = it
                            // 遮盖层一直挂在那（只是退出写画后不画），滚动换题时要跟着换绑笔迹
                            syncInkQuestion()
                        }
                    }
            }
        })
    }

    /**
     * 单题浏览的容器。适配器在启动时就挂上，之后只是在两个容器之间切显隐，
     * 这样来回切换不会丢题、也不会重新走一遍 inflate。
     */
    private fun setupPager() {
        pagerAdapter = QuestionPagerAdapter(
            bindSummary = ::bindSummary,
            currentQuestionIndex = { currentPos },
            questions = questions,
            structure = structure,
            answers = answers,
            marked = marked,
            favorites = favorites,
            policyProvider = { judgePolicy },
            fontScale = fontScale,
            compact = compactMode,
            revealAnswers = revealAnswers || reciteMode || submitted,
            readOnly = reciteMode,
            practiceLayout = true,
            showMarkFavorite = !reciteMode,
            showInk = !reciteMode,
            onMarkToggle = { q -> toggleMark(q) },
            onFavoriteToggle = { q -> toggleFavorite(q) },
            onNoteClicked = { q -> showNoteDialog(q) },
            onInkClicked = { q -> startInkFor(q) },
            onAnswerChanged = { q -> onAnswered(q) },
            onTextAnswerChanged = { q -> onTextAnswered(q) },
            onStructuredAnswerChanged = { q, payload, summary -> onStructuredAnswered(q, payload, summary) },
            structuredLocked={submitted||submitting||reciteMode},gapScratchProvider=::gapScratch,onGapScratch=::setGapScratch,
            onFullScreenWrite = { q, text -> launchFullScreenWriting(q, text) },
            paperTextConfig = paperTextConfig,
            onMaterialExpand = { q -> showMaterialPopup(q) },
            answerStateProvider = { q -> answerStates[q.id] },
            // 平板：材料组一题一页、材料固定上区（上下分栏），不用再点「弹出材料」
            fixedMaterial = !isTablet,
            tabletSplit = isTablet
        )
        binding.pager.offscreenPageLimit = 1
        binding.pager.adapter = pagerAdapter
        binding.pager.registerOnPageChangeCallback(object : ViewPager2.OnPageChangeCallback() {
            override fun onPageScrollStateChanged(state: Int) {
                if (state == ViewPager2.SCROLL_STATE_DRAGGING) questionMotion.cancel()
            }

            override fun onPageScrolled(position: Int, positionOffset: Float, positionOffsetPixels: Int) {
                binding.inkOverlay.invalidate()
            }

            override fun onPageSelected(position: Int) {
                // 单题模式下由翻页维护「当前题」；多题模式以列表为准，不受影响。
                // 页码表里夹着「模块说明页」，所以要换回题号——否则说明页会被当成一道题。
                if (useList || splitMode || inkMode) return
                // 材料组页一页多题：页内正在看的那道题不该被翻页回调重置成组首题
                if (pagerAdapter.isSummary(position)) {
                    currentPos = questions.lastIndex
                    // 相邻页可能在最后一题作答前已被预加载。
                    binding.pager.post {
                        if (pagerAdapter.isSummary(position)) pagerAdapter.notifyItemChanged(position)
                    }
                    syncInkQuestion()
                    return
                }
                val range = pagerAdapter.questionsOfPage(position)
                if (range == null || currentPos !in range) {
                    currentPos = pagerAdapter.questionOfPage(position)
                }
                // 从答题卡 / 「笔」跳过来时，页内还要落到具体那一题（材料组页一页多题）
                val focus = pendingPageFocus
                if (focus >= 0 && range != null && focus in range) {
                    pendingPageFocus = -1
                    binding.pager.post {
                        if (!useList && !splitMode && currentPos == focus && binding.pager.currentItem == position) {
                            locateInPage(focus)
                        }
                    }
                }
                syncInkQuestion()
            }
        })
    }

    /** 单选/判断的明确作答完成后，连续列表与单题/材料组分页都自动定位下一题。 */
    private fun onAnswered(q: Question) {
        cancelAutoNext()
        if (reciteMode || submitted || submitting) return
        val answeredPos = questions.indexOfFirst { it.id == q.id }
        if (answeredPos < 0) return
        val previous = answerStates[q.id]?.summary
        val answer = answers[q.id].orEmpty()
        currentPos = answeredPos
        markAnswerMutation(q)
        // 无论是否自动翻页，都先沿既有 FIFO 路径即时保存题级草稿及记录进度。
        syncLiveRecord()
        if(com.lytree.qbank.ui.exam.ClozePassage.isMarked(q))return
        val next = ExamAutoAdvance.target(
            q.type, previous, answer, answeredPos, questions.size,
            enabled = autoNext, split = splitMode,
            blocked = inkMode || inlineAnswerCard?.isShowing == true,
        ) ?: return
        val nextId = questions[next].id
        val task = Runnable {
            pendingAutoNext = null
            if (isFinishing || isDestroyed || !hasWindowFocus() || submitted || submitting ||
                reciteMode || inkMode || splitMode || !autoNext || inlineAnswerCard?.isShowing == true ||
                currentPos != answeredPos || questions.getOrNull(answeredPos)?.id != q.id ||
                questions.getOrNull(next)?.id != nextId || answers[q.id].orEmpty() != answer
            ) return@Runnable
            jumpTo(next)
            // 继续答题直接恢复到下一题；此写入排列在刚才的答案写入之后，不重写整份试卷。
            saveAutoNextPosition(next)
        }
        pendingAutoNext = task
        uiHandler.postDelayed(task, 220)
    }

    private fun cancelAutoNext() {
        pendingAutoNext?.let(uiHandler::removeCallbacks)
        pendingAutoNext = null
    }

    /** 新的手势（滚动、修改答案、打开菜单等）优先于尚未触发的自动定位。 */
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            cancelAutoNext()
            questionMotion.cancel()
            if (::splitPane.isInitialized) splitPane.cancelQuestionMotion()
        }
        return super.dispatchTouchEvent(event)
    }

    private fun saveAutoNextPosition(position: Int) {
        val qid = questions.getOrNull(position)?.id ?: return
        if (!PaperRef.isValid(paperId)) return
        val rid = recordId
        if (sessionKey.isNotBlank() && rid > 0L) {
            ExamOrder.saveSessionPosition(this, sessionKey, rid, qid)
            DbWrites.submit { if (db.canWriteDraft(rid)) db.updateSessionPosition(rid, position) }
        } else {
            ExamOrder.savePosition(this, paperId, scopeKey, rid, qid)
        }
    }

    /** 斩题：只改复习投影，不删题、不删记录；可在「已掌握」里恢复。 */
    private fun slashCurrentQuestion() {
        val q = currentQuestion() ?: return
        FbDialog.confirm(
            this,
            "把本题移出练习池？题目、历史作答和收藏都会保留。",
            okText = "斩题",
            onOk = {
                lifecycleScope.launch {
                    val ok = withContext(Dispatchers.IO) { db.setQuestionMastered(q.id, true) }
                    if (isFinishing || isDestroyed) return@launch
                    Toast.makeText(
                        this@ExamActivity,
                        if (ok) "已斩题" else "操作失败，请稍后重试",
                        Toast.LENGTH_SHORT,
                    ).show()
                }
            },
        )
    }

    /** AI 单题解析与追问；未配置时给出明确入口提示。 */
    private fun openAiExplain(q: Question) {
        AiExplainDialog.show(this, q)
    }

    private fun setupTopBar() {
        // 左右动作宽度不同，给较窄的一侧补留白，短屏优先保留标题可读宽度。
        binding.tvExamTitle.addOnLayoutChangeListener { title, left, _, right, _, _, _, _, _ ->
            val offset = (binding.topBar.width - right - left)
                .coerceIn(-(title.width / 2), title.width / 2)
            title.setPadding(offset.coerceAtLeast(0), 0, (-offset).coerceAtLeast(0), 0)
        }
        binding.btnExamBack.setOnClickListener {
            // Closing ink exposes this button underneath. Consume any immediate repeat tap.
            if (!inkMode && android.os.SystemClock.uptimeMillis() >= ignoreBackTapUntil) {
                onBackPressedDispatcher.onBackPressed()
            }
        }
        binding.btnExamInk.setOnClickListener { currentQuestion()?.let { startInkFor(it) } }
        // 单题浏览时这两个按钮在顶栏（紧挨答题卡），作用于当前正在看的那道题
        binding.btnMarkTop.setOnClickListener { currentQuestion()?.let { toggleMark(it) } }
        binding.btnFavoriteTop.setOnClickListener { currentQuestion()?.let { toggleFavorite(it) } }
        binding.btnExamInk.setOnLongClickListener {
            currentQuestion()?.let { showNoteDialog(it) }
            true
        }
        binding.btnCard.setOnClickListener { openAnswerCard() }
        binding.btnSubmitTop.setOnClickListener { confirmSubmit() }
        binding.btnMore.setOnClickListener { toggleMorePanel() }
    }

    /** 导出当前整卷为可再次导入的 xlsx，不改变作答与草稿。 */
    private fun exportPaper() {
        lifecycleScope.launch {
            try {
                val paper = withContext(Dispatchers.IO) { db.getPaperOrGroup(paperId) }
                    ?: return@launch
                val dir = java.io.File(getExternalFilesDir(null) ?: filesDir, "paper").apply { mkdirs() }
                val name = (intent.getStringExtra(EXTRA_PAPER_NAME) ?: paperName.ifBlank { "试卷" })
                    .replace(Regex("[\\\\/:*?\"<>|]"), "_")
                val file = java.io.File(dir, "$name.xlsx")
                withContext(Dispatchers.IO) {
                    com.lytree.qbank.data.importer.XlsxWriter.writeToFile(paper.questions, file)
                }
                Toast.makeText(
                    this@ExamActivity, "已导出：${file.absolutePath}", Toast.LENGTH_LONG,
                ).show()
            } catch (e: Exception) {
                Toast.makeText(
                    this@ExamActivity, "导出失败：${e.message}", Toast.LENGTH_SHORT,
                ).show()
            }
        }
    }

    /**
     * 更多面板：字号 / 日夜 / 浏览模式。
     * 交互对齐参考应用——点哪个就切哪个，选中态即时高亮。
     */
    private fun setupMorePanel() {
        binding.btnExtraTools.setOnClickListener {
            val expand = binding.extraTools.visibility != View.VISIBLE
            binding.extraTools.visibility = if (expand) View.VISIBLE else View.GONE
            binding.btnExtraTools.text = if (expand) "收起工具  ▴" else "其他工具  ▾"
        }
        binding.btnFontSmall.setOnClickListener { setFontScale(0) }
        binding.btnFontMedium.setOnClickListener { setFontScale(1) }
        binding.btnFontLarge.setOnClickListener { setFontScale(2) }
        binding.btnDay.setOnClickListener { setNightMode(false) }
        binding.btnNight.setOnClickListener { setNightMode(true) }
        binding.btnMultiBrowse.setOnClickListener { setBrowseMode(true) }
        binding.btnSingleBrowse.setOnClickListener { setBrowseMode(false) }
        // 讲解入口已下线：人工讲解只在 Server 端编辑器提供 PPT 播放；
        // 播放器页面与 openCurrentLesson 保留，需要恢复时放开下面这一行。
        // binding.rowLesson.setOnClickListener { openCurrentLesson() }
        // 补答案：试卷先导入、答案后补是这个 App 的常态，入口与 0.5.x 一致
        binding.rowImportAnswer.setOnClickListener {
            binding.morePanel.visibility = View.GONE
            submitAfterAnswerEntry = false
            launchAnswerPicker()
        }
        // 没有答案文件也能补：进补录页逐题填，回来卷面立刻可判
        binding.rowFillAnswer.setOnClickListener {
            binding.morePanel.visibility = View.GONE
            submitAfterAnswerEntry = false
            answerEntryLauncher.launch(
                Intent(this, AnswerEntryActivity::class.java).apply {
                    putExtra(AnswerEntryActivity.EXTRA_PAPER_ID, paperId)
                    putExtra(AnswerEntryActivity.EXTRA_RECORD_ID, recordId)
                }
            )
        }

        val randomReady = sessionSettings?.order == "random" ||
            (if (sessionKey.isNotBlank()) {
                ExamOrder.loadSession(this, sessionKey, questions) != null
            } else {
                ExamOrder.load(this, paperId, scopeKey, questions) != null
            })
        binding.switchRandomOrder.setChecked(randomReady, animate = false)
        binding.switchRandomOrder.onCheckedChange = { on ->
            if (!submitted) {
                if (on) {
                    val random = ExamOrder.groupedRandom(questions)
                    if (random != questions) {
                        applyQuestionOrder(random)
                        if (sessionKey.isNotBlank()) {
                            ExamOrder.saveSession(this, sessionKey, questions)
                        } else {
                            ExamOrder.save(this, paperId, scopeKey, questions)
                        }
                        Toast.makeText(this, "已随机排列题组；退出续做时保持本题序", Toast.LENGTH_SHORT).show()
                    } else {
                        Toast.makeText(this, "当前试卷没有可打乱的题组", Toast.LENGTH_SHORT).show()
                        binding.switchRandomOrder.setChecked(false, animate = false)
                    }
                } else {
                    applyQuestionOrder(paperOrder)
                    if (sessionKey.isNotBlank()) {
                        ExamOrder.clearSession(this, sessionKey)
                    } else {
                        ExamOrder.clear(this, paperId, scopeKey)
                    }
                }
            }
        }

        listOf(binding.switchPracticeMode, binding.switchReciteMode).forEach { (it.parent as View).visibility = View.GONE }

        // 紧凑模式：只收行距/选项留白，题面结构不动
        binding.switchAutoNext.onColor = getColor(R.color.practice_blue)
        binding.switchAutoNext.setChecked(autoNext, animate = false)
        binding.switchAutoNext.onCheckedChange = { on ->
            autoNext = on
            if (!on) cancelAutoNext()
            savePrefs()
        }
        binding.switchCompactMode.setChecked(compactMode, animate = false)
        binding.switchCompactMode.onCheckedChange = { on ->
            compactMode = on
            savePrefs()
            if (::adapter.isInitialized) adapter.compact = on
            if (::pagerAdapter.isInitialized) pagerAdapter.compact = on
            if (::adapter.isInitialized) refreshCards()
        }

        // 斩题：把当前题移出练习池（可在复习中心 / 错题本「已掌握」恢复）
        binding.rowSlash.setOnClickListener {
            binding.morePanel.visibility = View.GONE
            slashCurrentQuestion()
        }

        binding.rowExportPaper.setOnClickListener {
            binding.morePanel.visibility = View.GONE
            exportPaper()
        }

        // AI 单题解析与追问
        binding.rowAiExplain.setOnClickListener {
            binding.morePanel.visibility = View.GONE
            currentQuestion()?.let { q -> openAiExplain(q) }
        }
        // 手写标注：打开就是「给题目盖一张可写的薄纸」，收起面板直接开写
        binding.switchInkMode.setChecked(inkMode, animate = false)
        binding.switchInkMode.onCheckedChange = { on ->
            binding.morePanel.visibility = View.GONE
            inkToolbar.setInkMode(on)
        }
        // 更多面板的开关行整行可点（48dp 热区），点标签等同点开关，避免只盯 38dp 的小轨道
        listOf(
            binding.switchInkMode,
            binding.switchAutoNext,
            binding.switchCompactMode,
            binding.switchRandomOrder
        ).forEach { sw ->
            (sw.parent as? View)?.setOnClickListener { sw.performClick() }
        }
        refreshMorePanelState()
    }

    private fun launchAnswerPicker() {
        try {
            answerPicker.launch(AnswerImportUi.MIME)
        } catch (_: Exception) {
            answerPicker.launch(arrayOf("*/*"))
        }
    }

    private fun importAnswers(uri: Uri) {
        // 答案文件是按**整卷题号**排的，匹配必须拿整卷题目来对——分模块答题时 pages 里只有一截，
        // 拿它去匹配会把「第 21 题」套到模块的第 1 题上。所以这里单独读一次整卷（IO）。
        lifecycleScope.launch {
            val paperQuestions = withContext(Dispatchers.IO) {
                db.getPaperOrGroup(paperId)?.questions
            } ?: questions.toList()
            if (isFinishing || isDestroyed) return@launch
            AnswerImportUi.handle(this@ExamActivity, db, paperQuestions, uri) {
                // 原地重读，保留当前作答、草稿、题号位置和正在走的计时；不能 recreate 另起一场。
                reloadQuestions(afterAnswerEntry = true)
            }
        }
    }

    /** 讲解入口已从「更多」面板下线，暂时只保留实现供恢复；恢复时把 setupMorePanel 里注释的行放开。 */
    @Suppress("unused")
    private fun openCurrentLesson() {
        binding.morePanel.visibility = View.GONE
        currentPos = if (useList) listFirstVisible() else if (materialPages) currentPos else pagerAdapter.questionOfPage(binding.pager.currentItem)
        val q = currentQuestion() ?: return
        val reveal = submitted || revealAnswers || reciteMode
        if (!reveal) {
            Toast.makeText(this, "交卷后或练习模式查看解析后，可打开讲解", Toast.LENGTH_LONG).show()
            return
        }
        startActivity(
            LessonPlayerActivity.intent(
                this, q.id, recordId = recordId, allowAnswers = true,
                ongoingRecordAnswersAllowed = !submitted && reciteMode,
                revealedQuestionId = if (!submitted && reciteMode) q.id else 0L
            )
        )
    }

    /**
     * 题目集合变了就重建结构：分组（大类 / 材料）与单题页码表都挂在它上面，
     * 不重建就会继续按旧结构分页、按旧分组渲染材料。
     */
    private fun rebuildStructure() {
        structure = PaperStructure(questions)
        materialPages = !isTablet && structure.groups.all { it.isMaterialGroup }
        if (::adapter.isInitialized) adapter.updateStructure(structure)
        if (::pagerAdapter.isInitialized) pagerAdapter.updateStructure(structure)
    }

    /**
     * 补答案后原地重读题库：只替换题干/标准答案等内容，不清空 answers、marked、
     * answerStates，也不重建 Activity，因此当前题与累计计时都不会丢。
     */
    private fun reloadQuestions(afterAnswerEntry: Boolean = false) {
        lifecycleScope.launch {
            val fresh = withContext(Dispatchers.IO) {
                val all = db.getPaperOrGroup(paperId)?.questions ?: return@withContext null
                val byId = all.associateBy { it.id }
                val scoped = scope.resolve(PaperStructure(all))
                val displayed = questions.mapNotNull { byId[it.id] }
                    .takeIf { it.size == questions.size } ?: scoped
                val ordered = paperOrder.map { byId[it.id] ?: it }
                displayed to ordered
            } ?: return@launch
            if (isFinishing || isDestroyed) return@launch
            val currentQid = questions.getOrNull(currentPos)?.id
            questions.clear()
            questions.addAll(fresh.first)
            paperOrder = fresh.second
            currentPos = currentQid?.let { qid -> questions.indexOfFirst { it.id == qid } }
                ?.takeIf { it >= 0 } ?: currentPos.coerceIn(0, questions.lastIndex)
            rebuildStructure()
            currentQid?.let {
                binding.pager.post {
                    if (!isFinishing && !isDestroyed) showQuestion(currentPos, false)
                }
            }
            refreshAnswerEntry()
            updateHeader()
            refreshCards()
            if (revealAnswers || submitted) {
                adapter.revealAnswers = true
                pagerAdapter.revealAnswers = true
            }
            if (afterAnswerEntry && submitAfterAnswerEntry) {
                submitAfterAnswerEntry = false
                if (questions.none { !Judge.hasStandard(it) }) {
                    submit(auto = false)
                } else {
                    // 只补齐一部分时仍明确告知 pending，不把剩余缺答案题静默按 0 分交卷。
                    confirmSubmit()
                }
            }
        }
    }

    /** 切换题序后原地更新共享列表，保持答案/标记/收藏按题号关联。 */
    private fun applyQuestionOrder(order: List<Question>) {
        if(paceController!=null){paceNotice("模块控时已冻结题序");return}
        questionMotion.cancel()
        val currentQid = questions.getOrNull(currentPos)?.id
        questionTimer.switchTo(null)
        questions.clear()
        questions.addAll(order)
        rebuildStructure()
        adapter.notifyDataSetChanged()
        pagerAdapter.notifyDataSetChanged()
        currentPos = currentQid?.let { id -> questions.indexOfFirst { it.id == id } }
            ?.takeIf { it >= 0 } ?: 0
        binding.root.post {
            if (useList) {
                (binding.questionList.layoutManager as? LinearLayoutManager)
                    ?.scrollToPositionWithOffset(currentPos, 0)
            } else {
                val page = pagerAdapter.pageOfQuestion(currentPos)
                if (page >= 0) binding.pager.setCurrentItem(page, false)
                locateInPage(currentPos)
            }
            syncInkQuestion()
        }
    }

    /**
     * 「弹出材料」入口（题目卡 / 材料组页头都落这里）。
     *
     * **只在「一则材料带多道小题」时才有这个交互**——一道材料只带一道题时，材料在卡上
     * 已经整段完整展开，弹出只是把同一段文字再看一遍（卡片按钮由 [QuestionCardBinder] 按组题量隐藏，
     * 控制器里再兜一层）。
     *
     * 交互对齐粉笔资料分析：**不分手机 / 平板，一点就地切成左右两栏**——
     * 左栏材料（可「收起材料」还原，中缝可拖动调占比，可再弹整页看表格），
     * 右栏这组题铺成一条连续卷面，左右滑动整组翻页；顶栏仍在这一页。
     * 版式与解析页共用 [SplitPaneController]。
     */
    private fun showMaterialPopup(q: Question) {
        if (q.material.isBlank()) return
        binding.morePanel.visibility = View.GONE
        splitPane.open(q)
    }

    /**
     * 分屏控制器接线：答题页只提供「卡片怎么绑」和「换题后刷什么」，
     * 版式 / 分页 / 中缝 / 左轨拖拽条 / 锚点 / 左栏「弹出材料」都在 [SplitPaneController] 里。
     */
    private fun setupSplitPane() {
        splitPane = SplitPaneController(
            ctx = this,
            views = SplitPaneController.Views(
                body = binding.splitBody,
                leftPane = binding.splitLeftPane,
                tvTag = binding.tvSplitTag,
                tvProgress = binding.tvSplitProgress,
                btnExpand = binding.btnSplitExpand,
                btnCollapse = binding.btnSplitCollapse,
                materialScroll = binding.splitMaterialScroll,
                materialContent = binding.splitMaterialContent,
                handle = binding.splitHandle,
                handleBar = binding.splitHandleBar,
                questionPane = binding.splitQuestionPane
            ),
            questions = { questions },
            structure = { structure },
            inkOverlay = binding.inkOverlay,
            isNight = { nightMode },
            fontScale = { fontScale },
            currentIndex = { currentPos },
            setCurrentIndex = { currentPos = it },
            onQuestionChanged = {
                // 分屏内滚到别的题：笔迹跟着换人（左栏进度由控制器自己刷）
                syncInkQuestion()
                binding.inkOverlay.invalidate()
            },
            bindCard = { card, q, index, isLast -> bindSplitCard(card, q, index, isLast) },
            onOpenFullMaterial = { material -> openMaterialFullPage(material) },
            readingKey = { q -> materialReadingKey(q, "split") },
            onVisibilityChanged = { open ->
                questionMotion.cancel()
                cancelAutoNext()
                refreshMorePanelState()
                if (open) binding.examInfo.visibility = View.GONE
                binding.topActions.visibility = if (open || inkMode) View.GONE else View.VISIBLE
                binding.btnExamBack.setImageResource(if (open) R.drawable.ic_fb_back else R.drawable.ic_fb_close)
                if (open) {
                    binding.splitBody.visibility = View.VISIBLE
                    binding.questionList.visibility = View.GONE
                    binding.pager.visibility = View.GONE
                    // 分屏一屏多题：顶栏两个按钮收起，标记 / 收藏留在每道题右上角
                    refreshTopActions()
                } else {
                    binding.splitBody.visibility = View.GONE
                    // 收起分屏顺手收起「更多」面板（否则它浮在还原后的卷面上）
                    binding.morePanel.visibility = View.GONE
                    // 收起后按当前题恢复多题 / 单题的显隐与定位
                    applyBrowseMode()
                    refreshCards()
                    syncInkQuestion()
                }
                binding.inkOverlay.post { binding.inkOverlay.invalidate() }
            }
        )
    }

    /** 左栏「弹出材料」：半栏宽看不清表格 / 图表时弹到整页看（与解析页同一个页面、同一份日夜） */
    private fun materialReadingKey(q: Question, surface: String): String {
        if (reciteMode || submitted || materialReadingOwner.isBlank()) return ""
        val owner = runCatching { StudyStore.currentOwner(this).key }.getOrNull() ?: return ""
        if (owner != materialReadingOwner) return ""
        return com.lytree.qbank.ui.layout.MaterialReadingStore.key(owner, sessionKey, recordId,
            q.gid.ifBlank { q.id.takeIf { it > 0L }?.toString().orEmpty() }, q.material,
            paperTextConfig.paperProfile.orEmpty(), q.subject, surface)
    }

    private fun openMaterialFullPage(material: String) {
        val popup = Intent(this, MaterialPopupActivity::class.java)
        popup.putExtra(MaterialPopupActivity.EXTRA_MATERIAL, material)
        popup.putExtra(MaterialPopupActivity.EXTRA_NIGHT, nightMode)
        popup.putExtra(MaterialPopupActivity.EXTRA_FONT_SCALE, fontScale)
        questions.getOrNull(currentPos)?.takeIf { it.material == material }?.let { q ->
            popup.putExtra(MaterialPopupActivity.EXTRA_READING_KEY, materialReadingKey(q, "full"))
        }
        startActivity(popup)
    }

    /** 收起分屏（返回键 / 「收起材料」）：还原浏览版式，停在同一道题 */
    private fun closeSplit() {
        if (!splitMode) return
        splitPane.close()
    }

    /** 分屏右栏的一张题卡：与卷面同一套绑定，材料已在左栏所以卡内不再渲染 */
    private fun bindSplitCard(
        card: ItemQuestionPageBinding,
        q: Question,
        index: Int,
        isLast: Boolean
    ) {
        QuestionCardBinder.bind(
            b = card,
            position = index,
            showQuestionPen = true,
            practice = true,
            q = q,
            answers = answers,
            marked = marked,
            favorites = favorites,
            revealAnswers = revealAnswers,
            policy = judgePolicy,
            fontScale = fontScale,
            cb = QuestionCardBinder.Callbacks(
                onMarkToggle = { qq ->
                    toggleMark(qq)
                    splitPane.rebind(qq)
                },
                onFavoriteToggle = { qq ->
                    toggleFavorite(qq)
                    splitPane.rebind(qq)
                },
                // 笔直接在这道题上圈画：遮盖层按卡片锚定，分屏两栏各写各的
                onInkClicked = { qq -> startInkFor(qq) },
                onNoteClicked = { qq -> showNoteDialog(qq) },
                onAnswerChanged = { qq -> onSplitAnswered(qq) },
                // The split question pane is for reading/answering, not the whole-paper submit footer.
                onTextAnswerChanged = { qq -> onTextAnswered(qq) },
                onStructuredAnswerChanged = { qq, payload, summary -> onStructuredAnswered(qq, payload, summary) },
                structuredLocked={submitted||submitting||reciteMode},gapScratchProvider=::gapScratch,onGapScratch=::setGapScratch,
                onFullScreenWrite = { qq, text -> launchFullScreenWriting(qq, text) },
                paperTextConfig = paperTextConfig
            ),
            night = nightMode,
            // 材料在左栏整栏展示，卡片不再重复渲染（「弹出材料」入口随之收起）
            hideMaterial = true,
            moduleHeader = null,
            materialGroupSize = splitPane.groupSize,
            showDivider = !isLast,
            answerState = answerStates[q.id]
        )
    }

    /** 左右分屏只保存作答及更新当前题状态，不自动滚动、切题或换材料。 */
    private fun onSplitAnswered(q: Question) {
        cancelAutoNext()
        if (reciteMode || submitted || submitting) return
        currentPos = questions.indexOfFirst { it.id == q.id }.takeIf { it >= 0 } ?: currentPos
        markAnswerMutation(q)
        syncLiveRecord()
        splitPane.refreshProgress()
        syncInkQuestion()
    }

    private fun toggleMorePanel() {
        binding.morePanel.visibility =
            if (binding.morePanel.visibility == View.VISIBLE) View.GONE else View.VISIBLE
    }

    private fun setFontScale(idx: Int) {
        fontScale = FONT_SCALES[idx.coerceIn(0, FONT_SCALES.size - 1)]
        savePrefs()
        refreshMorePanelState()
        adapter.fontScale = fontScale
        adapter.notifyDataSetChanged()
        pagerAdapter.fontScale = fontScale
        pagerAdapter.notifyDataSetChanged()
        // 分屏右栏与左栏材料跟着一起缩放：控制器重绑整组后把位置滚回当前题
        splitPane.refresh()
    }

    private fun setNightMode(on: Boolean) {
        if (nightMode == on) return
        SettingsExamPrefs.setNight(this, on)
    }

    /**
     * 单题 / 多题浏览切换。
     *
     * 两套容器常驻，只切显隐，位置按「当前正在看的题」双向对齐：
     * 切过去时把目标容器定位到同一道题，所以从第 7 题切过去还在第 7 题。
     */
    private fun setBrowseMode(multi: Boolean) {
        if (multiBrowse == multi && !splitMode) return
        // 以「当前正在看的容器」为位置真值：多题看列表首个可见题，单题看 ViewPager2 当前页。
        // 不直接信 currentPos——它可能被隐藏容器的回调改写。单题这边的页码要先换成题号。
        val fromSplit = splitMode
        if (!fromSplit) {
            currentPos = if (useList) listFirstVisible() else if (materialPages) currentPos else pagerAdapter.questionOfPage(binding.pager.currentItem)
        }
        multiBrowse = multi
        savePrefs()
        refreshMorePanelState()
        if (fromSplit) closeSplit() else applyBrowseMode()
        // 选完即收起面板，避免挡住题目
        binding.morePanel.visibility = View.GONE
    }

    private fun listFirstVisible(): Int =
        (binding.questionList.layoutManager as? LinearLayoutManager)
            ?.findFirstVisibleItemPosition()
            ?.takeIf { it in questions.indices } ?: currentPos

    /**
     * Android 15 起强制 edge-to-edge，顶栏会被状态栏压住。
     * 这里把状态栏高度加进顶栏高度内边距，保持「白色顶栏 + 倒计时居中」的原样。
     */
    private fun applyWindowInsets() {
        val padL = binding.topBar.paddingLeft
        val padR = binding.topBar.paddingRight
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(binding.topBar) { v, insets ->
            val top = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.statusBars()).top
            val lp = v.layoutParams
            val want = resources.getDimensionPixelSize(R.dimen.fb_ink_bar_h) + top
            if (lp.height != want) {
                lp.height = want
                v.layoutParams = lp
            }
            v.setPadding(padL, top, padR, 0)
            insets
        }
        // 写画工具条盖在标题栏上：高度由约束对齐 topBar（已含状态栏），内容自己让开状态栏
        val inkBar = binding.inkBar.root
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(inkBar) { v, insets ->
            val top = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.statusBars()).top
            if (v.paddingTop != top) v.setPadding(v.paddingLeft, top, v.paddingRight, v.paddingBottom)
            insets
        }
        androidx.core.view.ViewCompat.requestApplyInsets(binding.root)
    }

    private fun setupInk() {
        binding.configurePracticeInk()
        inkToolbar = InkToolbarController(
            practiceStyle = true,
            inkOverlay = binding.inkOverlay,
            // 工具条是共用布局（view_fb_ink_bar.xml），子控件从 include 的绑定里取
            inkBar = binding.inkBar.root,
            btnPen = binding.inkBar.btnInkPen,
            btnEraser = binding.inkBar.btnInkEraser,
            btnUndo = binding.inkBar.btnInkUndo,
            btnRedo = binding.inkBar.btnInkRedo,
            btnShade = binding.inkBar.btnInkShade,
            btnClear = binding.inkBar.btnInkClear,
            btnClose = binding.inkBar.btnInkClose,
            styleInkButton = { }
        )
        inkToolbar.onModeChanged = { on ->
            if (inkMode && !on) ignoreBackTapUntil = android.os.SystemClock.uptimeMillis() + 450L
            if (on) questionMotion.cancel()
            inkMode = on
            binding.btnExamBack.isEnabled = !on
            window.applySystemBarIcons(darkIcons = !on && !nightMode)
            binding.examInfo.foreground = if (on) android.graphics.drawable.ColorDrawable(0x2C000000) else null
            binding.pager.isUserInputEnabled = !on
            if (::splitPane.isInitialized) splitPane.setPagingEnabled(!on)
            binding.topActions.visibility = if (on || splitMode) View.GONE else View.VISIBLE
            if (on) binding.questionList.stopScroll()
            // 面板里的开关与工具条是同一份状态：从顶栏「更多」进、从工具条 × 出，两边都要对得上
            binding.switchInkMode.setChecked(on, animate = true)
            if (on) syncInkQuestion()
        }
        // 工具条按钮（笔 / 橡皮 / 撤销 / 重做 / 遮盖 / 笔色 / 清空 / 退出）在控制器里统一绑好

        binding.inkOverlay.railVisible = false
        // 工具条已盖到最顶部标题栏上，不再占遮盖层内容区，拖拽条无需再让位
        binding.inkOverlay.scrollBarTopInset = 0
        // 笔迹按「本次作答记录 + 目标（题目/材料）」存取；换一轮练习就是另一套圈画
        binding.inkOverlay.recordId = recordId
        // 笔迹钉在题目卡上：卷面滚到哪，圈画跟到哪；不接锚点就退化成「钉在屏幕上」的临时标记
        binding.inkOverlay.restrictToBoundQuestion = true
        binding.inkOverlay.anchorSource = { inkAnchors() }
        // 页内纵向滚动（NestedScrollView）不会走 RecyclerView 的 onScrolled，靠视图树的滚动回调统一重绘
        binding.root.viewTreeObserver.addOnScrollChangedListener {
            binding.inkOverlay.invalidate()
        }
        syncInkQuestion()
    }

    /**
     * 遮盖层的内容锚点：题目与材料各出各的锚点。
     *
     * 题目锚点取「卡片左边 + 题干顶边」：卡片左沿在多题 / 单题 / 分屏三种排版里都一样，
     * 题干顶边则不受模块说明卡、材料块这些「有的模式有、有的模式没有」的前置内容影响——
     * 只在卡片顶上打点的话，同一道题换个浏览模式圈画就会整体上下错一截。
     *
     * 材料锚点单独取材料正文（`materialContent`）的位置，target 用当前小题 id。
     * 材料和题目分开存、分开锚定，材料块换版式时圈画跟着材料走，不会串到题干上。
     */
    private fun inkAnchors(): List<InkOverlay.Anchor> {
        val out = ArrayList<InkOverlay.Anchor>(8)
        val base = IntArray(2)
        binding.inkOverlay.getLocationOnScreen(base)

        fun rectOf(view: View): FloatArray? {
            if (view.width <= 0 || view.height <= 0 || view.visibility != View.VISIBLE) return null
            val loc = IntArray(2)
            view.getLocationOnScreen(loc)
            return floatArrayOf(
                (loc[0] - base[0]).toFloat(),
                (loc[1] - base[1]).toFloat(),
                view.width.toFloat(),
                view.height.toFloat()
            )
        }

        // 材料只渲染一次，但笔迹归当前小题所有。
        fun materialIdOf(questionIndex: Int): Long =
            if (structure.groupAt(questionIndex)?.contains(currentPos) == true) currentQuestion()?.id ?: 0L else 0L

        fun addMaterial(view: View, materialId: Long, clip: View? = null) {
            if (materialId == 0L) return
            val r = rectOf(view) ?: return
            val anchor = InkOverlay.Anchor(
                InkOverlay.TargetKind.MATERIAL, materialId,
                r[0], r[1], r[2], r[3]
            )
            // 材料在独立滚动容器里：内容可能比可视区高，命中区裁到容器，别把下方题目算成材料
            if (clip != null) {
                val c = rectOf(clip)
                if (c != null) {
                    anchor.hitRegion(
                        maxOf(r[0], c[0]),
                        maxOf(r[1], c[1]),
                        minOf(r[0] + r[2], c[0] + c[2]),
                        minOf(r[1] + r[3], c[1] + c[3])
                    )
                }
            }
            out.add(anchor)
        }

        fun addQuestion(card: View, id: Long) {
            if (id == 0L || card.width <= 0 || card.height <= 0) return
            val cardLoc = IntArray(2)
            card.getLocationOnScreen(cardLoc)
            // 带表格的题干渲染在 stemRich 里（tvStem 此时不可见），锚点取可见的那个的顶边
            val stem = card.findViewById<View>(R.id.stemRich)?.takeIf { it.height > 0 }
                ?: card.findViewById<View>(R.id.tvStem)
            val stemY = if (stem != null && stem.height > 0) {
                val stemLoc = IntArray(2)
                stem.getLocationOnScreen(stemLoc)
                stemLoc[1]
            } else {
                cardLoc[1]
            }
            val cardLeft = (cardLoc[0] - base[0]).toFloat()
            val cardTop = (cardLoc[1] - base[1]).toFloat()
            val anchor = InkOverlay.Anchor(
                id,
                cardLeft,
                (stemY - base[1]).toFloat(),
                card.width.toFloat(),
                (cardLoc[1] + card.height - stemY).toFloat().coerceAtLeast(0f)
            )
            // 原点仍取题干顶边（跨浏览模式不错位），命中区放宽到整张卡：
            // 题号 / 操作栏上落笔也算这道题；材料块在卡内时取面积更小的材料锚点
            anchor.hitRegion(
                cardLeft, cardTop,
                cardLeft + card.width, cardTop + card.height
            )
            out.add(anchor)
        }

        /** 题目卡内嵌的材料块（多题浏览 / 普通单题页）：同一材料组只在组首题渲染一次 */
        fun addMaterialInCard(card: View, questionIndex: Int) {
            val box = card.findViewById<View>(R.id.materialBox) ?: return
            if (box.visibility != View.VISIBLE) return
            val content = card.findViewById<View>(R.id.materialContent) ?: return
            addMaterial(content, materialIdOf(questionIndex), card)
        }

        when {
            // 就地分屏：左栏材料 + 右栏这组题的每一张卡，各自锚定互不串位
            splitMode -> splitPane.collectAnchors(out, base)
            // 多题浏览：列表里的每张卡 = 一道题（材料只在材料组首题卡上）
            useList -> {
                val rv = binding.questionList
                for (i in 0 until rv.childCount) {
                    val child = rv.getChildAt(i)
                    val pos = rv.getChildAdapterPosition(child)
                    if (pos !in questions.indices) continue
                    addQuestion(child, questions.getOrNull(pos)?.id ?: 0L)
                    addMaterialInCard(child, pos)
                }
            }
            // 单题浏览：一页可能装多道小题（材料组页），逐张卡算原点，组内每题的圈画都能对上
            else -> {
                val root = currentPageRoot() ?: return out
                val box = root.findViewById<ViewGroup>(R.id.cardContainer) ?: return out
                val materialScroll = root.findViewById<View>(R.id.materialScroll)
                if (materialScroll != null) {
                    // 材料组页：材料在上区独立滚动，卡片里的材料块是隐藏的
                    val materialContent = root.findViewById<View>(R.id.materialContent)
                    val firstIdx = (box.getChildAt(0)?.tag as? QuestionPagerAdapter.CardHolder)?.index ?: -1
                    if (materialContent != null && firstIdx >= 0) {
                        addMaterial(materialContent, materialIdOf(firstIdx), materialScroll)
                    }
                }
                for (i in 0 until box.childCount) {
                    val card = box.getChildAt(i)
                    val idx = (card.tag as? QuestionPagerAdapter.CardHolder)?.index ?: continue
                    addQuestion(card, questions.getOrNull(idx)?.id ?: 0L)
                    if (materialScroll == null) addMaterialInCard(card, idx)
                }
            }
        }
        return out
    }

    /** 单题浏览时当前页的根视图（ViewPager2 里真正承载那一页的 View） */
    private fun currentPageRoot(): View? {
        val rv = binding.pager.getChildAt(0) as? androidx.recyclerview.widget.RecyclerView ?: return null
        for (i in 0 until rv.childCount) {
            val page = rv.getChildAt(i) ?: continue
            if (rv.getChildAdapterPosition(page) == binding.pager.currentItem) return page
        }
        return null
    }

    /**
     * 翻到某题并把它在页内露出来。
     *
     * 材料组页（一则材料带多道小题）一页装多题，从答题卡跳过来 / 点某题的「笔」时，
     * 光换页还不够——还要在页内滚到这道题，否则看到的还是组首题。
     */
    private fun showQuestion(questionIndex: Int, smooth: Boolean = false) {
        val page = pagerAdapter.pageOfQuestion(questionIndex)
        val samePage = page == binding.pager.currentItem
        // 换页时把「页内落位」交给翻页回调（那时页码与视图才对得上）；同页直接滚
        pendingPageFocus = if (samePage) -1 else questionIndex
        if (!samePage) binding.pager.setCurrentItem(page, smooth)
        binding.pager.post {
            if (!useList && !splitMode && currentPos == questionIndex && binding.pager.currentItem == page) {
                locateInPage(questionIndex)
            }
        }
    }

    /** 把页内某道题顶到可视区顶部（组页内切题 / 跳题用；单题页上什么也不做） */
    private fun locateInPage(questionIndex: Int, smooth: Boolean = false) {
        val root = currentPageRoot() ?: return
        val box = root.findViewById<ViewGroup>(R.id.cardContainer) ?: return
        val scroll = root.findViewById<androidx.core.widget.NestedScrollView>(R.id.pageScroll) ?: return
        for (i in 0 until box.childCount) {
            val child = box.getChildAt(i)
            val idx = (child.tag as? QuestionPagerAdapter.CardHolder)?.index ?: continue
            if (idx != questionIndex) continue
            if (smooth) scroll.smoothScrollTo(0, child.top) else scroll.scrollTo(0, child.top)
            return
        }
    }

    /** 当前正在看的那道题 */
    private fun currentQuestion(): Question? = questions.getOrNull(currentPos)

    /**
     * 把遮盖层绑到「当前题」。
     *
     * 遮盖层一直挂着——笔迹数据还在，切题 / 翻页 / 滚动时都要换绑，
     * 否则撤销、清空会落到上一题头上；退出写画后只是不再绘制。
     * 同屏的其它题卡只用于判定触点，笔迹按当前题隔离。
     *
     * 工具条上的「标记」跟随当前题。
     */
    private fun paceStorageWarning(){Toast.makeText(this,"控时检查点保存失败，正在保留本机计时；请检查存储",Toast.LENGTH_LONG).show()}
    private fun paceNotice(message:String){Toast.makeText(this,message,Toast.LENGTH_SHORT).show()}
    private fun renderPace(c:PaceExamCheckpoint) {
        if(isFinishing||isDestroyed)return
        binding.tvPace.visibility=View.VISIBLE
        val focus=c.focus
        val section=(focus as? PaceExamFocus.Question)?.let{p->c.config.questions.getOrNull(p.position)?.sectionKey}
            ?.let{key->c.config.template.sections.firstOrNull{it.key==key}}
        binding.tvPace.text=if(section==null)"控时 · 答题卡/导航 ${c.navigationMs/1000} 秒"
            else {
                val remain=section.budgetSec*1000L-(c.sectionTotals()[section.key]?:0L)
                "${section.name} · 模块${if(remain<0)"超时" else "剩余"} ${kotlin.math.abs(remain)/1000} 秒"
            }
    }
    override fun onStart(){
        super.onStart();paceVisible=true;paceController?.visible(true)
    }
    override fun onStop(){
        paceVisible=false;paceController?.visible(false)
        if(paceController!=null)DbWrites.flush()
        super.onStop()
    }
    private fun syncInkQuestion() {
        if (!::inkToolbar.isInitialized) return   // onCreate 期间滚动回调可能先到
        // 单题浏览停在「模块说明页」时，这一页上没有题目——不绑任何笔迹
        val onModuleIntro = !splitMode && !useList && pagerAdapter.isModuleIntroPage(binding.pager.currentItem)
        val summary = !splitMode && !useList && pagerAdapter.isSummary(binding.pager.currentItem)
        binding.tvExamProgress.text = if (summary) getString(R.string.action_answer_card)
            else getString(R.string.question_index, currentPos + 1, questions.size)
        // 顶栏标记跟随当前题。
        refreshTopActions()
        val inkQ = if (onModuleIntro || summary) null else currentQuestion()
        binding.inkOverlay.bindQuestion(inkQ?.id ?: 0L)
        // 每题用时：换题就把表拨到当前题（说明页 / 无题时不计时），上一题的秒数同时落库
        if (::questionTimer.isInitialized) questionTimer.switchTo(if (inlineAnswerCard?.isShowing == true) null else inkQ?.id)
        paceController?.focus(if(inkQ==null||inlineAnswerCard?.isShowing==true)PaceExamFocus.Navigation else PaceExamFocus.Question(currentPos))
    }

    /** 工具栏覆盖等高标题栏，点笔只切换笔迹归属，保留卷面位置。 */
    private fun startInkFor(q: Question) {
        val idx = questions.indexOfFirst { it.id == q.id }
        if (idx < 0) return
        currentPos = idx
        if (splitMode) splitPane.refreshProgress()
        syncInkQuestion()
        binding.inkOverlay.post {
            currentPos = idx
            binding.inkOverlay.bindQuestion(q.id)
            inkToolbar.setInkMode(true)
            if (!inkHintShown) {
                inkHintShown = true
                android.widget.Toast.makeText(
                    this, R.string.exam_ink_hint, android.widget.Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    // ---------------- 顶栏状态 ----------------

    private fun updateHeader() {
        // 卷名（· 范围）已在读卷时拼好，不再为顶栏标题再查一次库
        val name = displayTitle.ifBlank {
            intent.getStringExtra(EXTRA_PAPER_NAME) ?: paperName.ifBlank { "练习" }
        }
        binding.tvExamTitle.text = getString(R.string.paper_title, name, questions.size)
        binding.tvPaperName.text = if (reciteMode) "$name-背题" else name
    }

    private fun refreshTopActions() {
        if (!::pagerAdapter.isInitialized) return
        val singleMode = !multiBrowse && !splitMode
        val page = binding.pager.currentItem
        // 一页一题（普通题页 / 平板材料页）才把两个按钮交给顶栏；说明页没有题目，也不给
        val singleQuestionPage = singleMode && !pagerAdapter.isModuleIntroPage(page) &&
            (pagerAdapter.questionsOfPage(page)?.count() ?: 2) <= 1
        binding.renderPracticeHeader(multiBrowse, singleQuestionPage, splitMode, reciteMode)
        if (!useList && !splitMode && pagerAdapter.isSummary(page)) binding.btnSubmitTop.visibility = View.GONE
        if (!singleQuestionPage) return
        val q = currentQuestion() ?: return
        val iconColor = ContextCompat.getColor(this, if (nightMode) R.color.fb_night_icon else R.color.fb_icon)
        val markedOn = q.id in marked
        binding.btnMarkTop.setImageResource(
            if (markedOn) R.drawable.ic_fb_pin_filled else R.drawable.ic_fb_pin
        )
        binding.btnMarkTop.setColorFilter(
            if (markedOn) {
                getColor(R.color.practice_current)
            } else {
                iconColor
            }
        )
        binding.btnMarkTop.contentDescription =
            getString(if (markedOn) R.string.action_marked else R.string.action_mark)
        val favoriteOn = q.id in favorites
        binding.btnFavoriteTop.setImageResource(if (favoriteOn) R.drawable.ic_fb_star_filled else R.drawable.ic_fb_star)
        binding.btnFavoriteTop.setColorFilter(if (favoriteOn) getColor(if (nightMode) R.color.fb_night_card_num_favorite else R.color.fb_card_num_favorite) else iconColor)
        binding.btnFavoriteTop.contentDescription = if (favoriteOn) "取消收藏" else getString(R.string.action_favorite)
        binding.btnFavoriteTop.isSelected = favoriteOn
    }

    // ---------------- 计时 ----------------

    /**
     * 起表。[elapsedSec] 为续做时上次已用掉的秒数：
     * 倒计时模式剩余时间 = 总时长 - 已用时；正计时模式直接从已用时接着往上走。
     */
    private fun startTimer(elapsedSec: Int = 0) {
        elapsedBaseSec = elapsedSec
        sessionStartWall = System.currentTimeMillis()
        timer?.cancel()
        uiHandler.removeCallbacks(countUpTick)
        // 练习 / 复习：正计时累计用时，没有截止时间
        if (countUpTimer) {
            binding.tvTimer.text = clockText(elapsedSec)
            uiHandler.post(countUpTick)
            return
        }
        if (durationMin <= 0) {
            binding.tvTimer.text = "不限时"
            return
        }
        var remaining = durationMin * 60_000L - elapsedSec * 1000L
        // 进度太久远导致「一进来就没时间」时，至少给一分钟缓冲，避免闪交
        if (remaining <= 0) remaining = 60_000L
        lastRemainingSec = (remaining / 1000).toInt()
        timerStartRemainingSec = lastRemainingSec
        armCountDown(remaining)
    }

    /** 秒数 → 顶栏时钟文案（正计时 / 倒计时共用） */
    private fun clockText(seconds: Int): String {
        val s = seconds.coerceAtLeast(0)
        return String.format(Locale.CHINA, "%02d:%02d", s / 60, s % 60)
    }

    /**
     * 挂上倒计时（先撤掉旧表，重复调用不会叠两个计时器）。
     *
     * 交卷失败后也用它按「剩余时间」重新挂表，到点自动交卷的判定随之恢复。
     */
    private fun armCountDown(remainingMs: Long) {
        timer?.cancel()
        uiHandler.removeCallbacks(countUpTick)
        timer = object : CountDownTimer(remainingMs, 1000L) {
            override fun onTick(millisUntilFinished: Long) {
                val s = millisUntilFinished / 1000
                lastRemainingSec = s.toInt()
                binding.tvTimer.text = String.format(Locale.CHINA, "%02d:%02d", s / 60, s % 60)
                if (s == 300L) {
                    android.widget.Toast.makeText(
                        this@ExamActivity, "离考试截止时间还剩5分钟，请合理安排答题时间",
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                }
            }

            override fun onFinish() {
                lastRemainingSec = 0
                binding.tvTimer.text = "00:00"
                android.widget.Toast.makeText(
                    this@ExamActivity, "时间到，自动交卷", android.widget.Toast.LENGTH_LONG
                ).show()
                submit(auto = true)
            }
        }.also { it.start() }
    }

    /**
     * 交卷失败、事务回滚之后把计时接回去。
     *
     * - 限时卷：用取消那一刻的剩余时间重挂倒计时（失败这段时间不算作答），到点自动交卷的判定恢复；
     * - 不限时卷：正计时按墙上时间，把失败窗口从已用时长里摘掉；
     * - 每题计时：`stop()` 已结算到失败那一刻，这里把表重新拨回当前题。
     *
     * 幂等：每次都先撤旧表再挂新表，连续失败不会叠出多个计时器，剩余时间也不会越走越少。
     */
    private fun resumeTimersAfterFailure(submitStartedAt: Long) {
        // 每题用时续上（stop() 已把失败前的秒数结算进 pending，switchTo 不会重复计）
        syncInkQuestion()
        val now = System.currentTimeMillis()
        if (countUpTimer || durationMin <= 0) {
            // 正计时 / 不限时都按墙上时间记，把失败窗口从已用时长里摘掉
            sessionStartWall += (now - submitStartedAt).coerceAtLeast(0L)
            if (countUpTimer) {
                binding.tvTimer.text = clockText(elapsedSec())
                uiHandler.removeCallbacks(countUpTick)
                uiHandler.post(countUpTick)
            }
            return
        }
        val remainingMs = lastRemainingSec.coerceAtLeast(0).toLong() * 1000L
        if (remainingMs <= 0L) {
            // 已经到点：不再自动重试（库还坏着的话会每秒撞一次），显示 00:00 交给用户手动重试
            binding.tvTimer.text = "00:00"
            return
        }
        // 先把失败前已经走过的这段并入历史基数，再以当前剩余作为新起点；
        // 否则 arm 后 elapsedSec() 会沿用旧起点，把失败等待窗口也算进用时。
        elapsedBaseSec = ExamBaselinePolicy.timedElapsedSec(
            elapsedBaseSec, durationMin, timerStartRemainingSec, lastRemainingSec,
        )
        lastRemainingSec = (remainingMs / 1000).toInt()
        timerStartRemainingSec = lastRemainingSec
        binding.tvTimer.text = String.format(
            Locale.CHINA, "%02d:%02d", remainingMs / 60_000L, remainingMs / 1000L % 60
        )
        armCountDown(remainingMs)
    }

    /** 本次答题已用掉的秒数（保存进度用，含续做前几次会话的累计） */
    private fun elapsedSec(): Int {
        if (countUpTimer || durationMin <= 0) {
            // 正计时 / 不限时卷按自然流逝记录，方便「用时」统计
            return elapsedBaseSec + ((System.currentTimeMillis() - sessionStartWall) / 1000).toInt()
        }
        // 限时卷：只算本次倒计时实际走过的时间。startRemaining 已扣除 elapsedBase，
        // 不能再用“整卷总时长 - 当前剩余”，否则续做时会把上次用时重复加一遍。
        return ExamBaselinePolicy.timedElapsedSec(
            elapsedBaseSec, durationMin, timerStartRemainingSec, lastRemainingSec,
        )
    }

    /**
     * 把「答了几题 / 一共几题 / 已用多久」写回这条未完成记录。
     *
     * 记录页看到的就是这些数：中途退出、切到后台时都不会只剩一条光秃秃的「未完成」。
     */
    private fun syncLiveRecord() {
        if (recordId <= 0L || submitted) return
        // 快照在投递时取好：后台真正执行时答案/计时可能已经被用户改过
        val rid = recordId
        val answered = questions.count { hasVisibleAnswer(it) }
        val total = questions.size
        val elapsed = elapsedSec()
        DbWrites.submit { db.updateRecordLive(rid, answered, total, elapsed) }
    }

    private fun launchFullScreenWriting(q: Question, text: String) {
        if (!PaperRef.isValid(paperId) || recordId <= 0L) return
        val index = questions.indexOfFirst { it.id == q.id }
        currentPos = index.takeIf { it >= 0 } ?: currentPos
        writingLauncher.launch(
            WritingActivity.intent(
                this, q, recordId, paperId, scopeKey, text, paperConfigJson,
                currentPos + 1, nightMode, fontScale, paperTextConfig.paperProfile
            )
        )
    }

    /** 文字输入只保存草稿；交卷或用户主动要求判分前不重绑整卡，避免输入框失焦。 */
    private fun onTextAnswered(q: Question) {
        if (reciteMode) return
        questions.indexOfFirst { it.id == q.id }.takeIf { it >= 0 }?.let { currentPos = it }
        markAnswerMutation(q)
        syncLiveRecord()
    }

    /** 配对/排序每次点按都是完整结构变更，直接保存 Map/List，避免从摘要反解。 */
    private fun onStructuredAnswered(q: Question, payload: Any, summary: String) {
        if (reciteMode||submitted||submitting) return
        questions.indexOfFirst { it.id == q.id }.takeIf { it >= 0 }?.let { currentPos = it }
        val kind = if (q.type == QuestionType.MATCH) AnswerState.KIND_MATCH else AnswerState.KIND_ORDER
        answerStates[q.id] = AnswerState(
            questionId = q.id,
            kind = kind,
            payload = payload,
            summary = summary,
            updatedAt = System.currentTimeMillis()
        )
        syncLiveRecord()
        enqueueQuestionProgress(q)
    }

    /** 选项/文本回调已经直接改写了 [answers]；在这里补题级时间戳与结构化状态。 */
    private fun markAnswerMutation(q: Question) {
        val value = answers[q.id].orEmpty()
        val previous = answerStates[q.id]
        val kind = answerKind(q)
        val response = ResponseSpec.fromJson(q.responseJson)
        val payload: Any = when {
            !q.isLongTextAnswer() && q.type == QuestionType.FILL &&
                response?.kind != "number" && fillBlankCount(q, response) > 1 ->
                value.split("||").map { it.trim() }
            else -> value
        }
        answerStates[q.id] = (previous ?: AnswerState.text(q.id, value)).copy(
            payload = payload,
            summary = value,
            kind = kind,
            updatedAt = System.currentTimeMillis()
        )
        enqueueQuestionProgress(q)
    }

    /** Save the changed answer immediately on the FIFO writer, not a full-paper rewrite. */
    private fun enqueueQuestionProgress(q: Question) {
        refreshExamEnd()
        if (reciteMode || submitted || !PaperRef.isValid(paperId)) return
        val rid = recordId
        if (sessionKey.isBlank() || rid <= 0L) {
            enqueueSaveProgress()
            return
        }
        val position = currentPos
        val qid = q.id
        val value = answers[qid].orEmpty()
        val savedAt = System.currentTimeMillis()
        val state = answerStates[qid]?.copy(updatedAt = savedAt)
            ?: if (value.isNotBlank()) AnswerState.text(qid, value, updatedAt = savedAt) else null
        val isMarked = qid in marked
        ExamOrder.saveSessionPosition(this, sessionKey, rid, qid)
        if (::questionTimer.isInitialized) {
            questionTimer.accumulate()
            questionTimer.flush()
        }
        DbWrites.submit {
            if (!db.canWriteDraft(rid)) return@submit
            val saveStarted = System.currentTimeMillis()
            val spent = db.getQuestionTimes(rid)[qid] ?: 0
            if (db.saveDraftAnswer(rid, qid, state?.toEnvelopeJson()?.toString() ?: "{}", value,
                    isMarked, spent, savedAt)) {
                db.updateSessionPosition(rid, position)
                // Keep save timing evidence for the immediate single-question write path.
                Log.d("QBankDraft",
                    "device=${android.os.Build.MODEL} api=${android.os.Build.VERSION.SDK_INT} " +
                        "record=$rid questions=1 ms=${System.currentTimeMillis() - saveStarted}")
            }
        }
    }

    private fun fillBlankCount(q: Question, response: ResponseSpec?): Int {
        response?.expectedCount?.takeIf { it > 0 }?.let { return it }
        if (q.type != QuestionType.FILL || response?.kind == "number") return 1
        return q.answer.split("||").takeIf { it.size > 1 }?.size ?: 1
    }

    private fun hasVisibleAnswer(q: Question): Boolean {
        val value = answers[q.id].orEmpty()
        if (q.type != QuestionType.FILL || q.isLongTextAnswer()) return value.isNotBlank()
        return Judge.fillAnswerSummary(q, value, answerStates[q.id]).isNotBlank()
    }

    private fun answerKind(q: Question): String = when (q.type) {
        QuestionType.SINGLE -> AnswerState.KIND_SINGLE
        QuestionType.MULTI, QuestionType.UNCERTAIN -> AnswerState.KIND_MULTI
        QuestionType.TRUE_FALSE -> AnswerState.KIND_JUDGE
        QuestionType.FILL -> {
            val response = ResponseSpec.fromJson(q.responseJson)
            when {
                response?.kind == "number" -> AnswerState.KIND_NUMBER
                response?.kind in setOf("longText", "subjective", "handwriting") || response?.taskKind in setOf(
                    TaskKind.ESSAY, TaskKind.CALCULATION, TaskKind.PROOF
                ) -> AnswerState.KIND_SUBJECTIVE
                fillBlankCount(q, response) > 1 -> AnswerState.KIND_BLANKS
                else -> AnswerState.KIND_TEXT
            }
        }
        QuestionType.SUBJECTIVE -> AnswerState.KIND_SUBJECTIVE
        QuestionType.MATCH -> AnswerState.KIND_MATCH
        QuestionType.ORDER -> AnswerState.KIND_ORDER
    }

    /** 把当前作答 / 标记 / 已用时长投递到写队列（顺序由队列保证，落库由 flush 保证） */
    private fun enqueueSaveProgress() {
        // 背题不写作答进度，也不改原草稿。
        if (reciteMode) return
        if (!PaperRef.isValid(paperId)) return
        questions.getOrNull(currentPos)?.id?.let { qid ->
            if (sessionKey.isNotBlank()) {
                ExamOrder.saveSessionPosition(this, sessionKey, recordId, qid)
            } else {
                ExamOrder.savePosition(this, paperId, scopeKey, recordId, qid)
            }
        }
        val answersCopy = answers.toMap()
        val statesCopy = answerStates.toMap()
        val markedCopy = marked.toSet()
        val elapsed = elapsedSec()
        val scope = scopeKey
        val sessionRecord = recordId
        val persistDraft = sessionKey.isNotBlank() && sessionRecord > 0L
        val questionsCopy = questions.toList()
        val current = currentPos
        val savedAt = System.currentTimeMillis()
        DbWrites.submit {
            if (persistDraft && db.canWriteDraft(sessionRecord)) {
                // 新会话草稿按 recordId + questionId 存，不写 paperId + scope 的旧进度，
                // 同卷多次重练的答案/标记/位置互不覆盖。
                val times = db.getQuestionTimes(sessionRecord)
                val saveStarted = System.currentTimeMillis()
                for (q in questionsCopy) {
                    val answer = answersCopy[q.id].orEmpty()
                    val state = statesCopy[q.id]?.copy(updatedAt = savedAt)
                        ?: if (answer.isNotBlank()) AnswerState.text(q.id, answer, updatedAt = savedAt) else null
                    db.saveDraftAnswer(
                        recordId = sessionRecord,
                        questionId = q.id,
                        answerJson = state?.toEnvelopeJson()?.toString() ?: "{}",
                        userAnswer = answer,
                        marked = q.id in markedCopy,
                        spentSec = times[q.id] ?: 0,
                        clientUpdatedAt = savedAt,
                    )
                }
                db.updateSessionPosition(sessionRecord, current)
                // 保存耗时留在 logcat，供真机验收采集；不在主线程做任何 DB 写。
                Log.d(
                    "QBankDraft",
                    "device=${android.os.Build.MODEL} api=${android.os.Build.VERSION.SDK_INT} " +
                        "record=$sessionRecord questions=${questionsCopy.size} " +
                        "ms=${System.currentTimeMillis() - saveStarted}",
                )
            } else {
                db.saveProgress(
                    paperId, answersCopy, markedCopy, elapsed,
                    scope = scope, answerStates = statesCopy,
                    mergeAnswers = true, mergeMarked = false
                )
            }
        }
    }

    // ---------------- 续做（中途退出保存进度） ----------------

    /**
     * 进上一次未交卷的进度：弹「继续 / 重新开始」。
     * 保存时机在退出确认与 onPause——所以这里能读到的进度一定是最后一次离开时的样子。
     */
    private fun maybeResume(progress: ExamProgress?) {
        if (progress == null) {
            startTimer()
            return
        }
        val answeredCount = progress.answers.size
        val firstUnanswered = questions.indexOfFirst { (progress.answers[it.id] ?: "").isBlank() }
        val pos = if (firstUnanswered >= 0) firstUnanswered + 1 else questions.size
        FbDialog.confirm(
            context = this,
            message = getString(R.string.resume_title) + "\n\n" +
                    getString(R.string.resume_msg, pos, answeredCount),
            okText = getString(R.string.resume_continue),
            cancelText = getString(R.string.resume_restart),
            cancelable = false,
            onOk = { restoreProgress(progress) },
            onCancel = {
                // 清进度也走写队列；restartDraftRecord 会先 flush，保证「清进度」早于「中止旧记录 / 开新记录」
                // 只清本范围的进度：重新开始「资料分析模块」不该把整卷的进度一起清掉
                val scope = scopeKey
                DbWrites.submit { db.clearProgress(paperId, scope) }
                if (sessionKey.isNotBlank()) {
                    ExamOrder.clearSession(this@ExamActivity, sessionKey)
                    ExamOrder.clearSessionPosition(this@ExamActivity, sessionKey, recordId)
                } else {
                    ExamOrder.clear(this@ExamActivity, paperId, scope)
                    ExamOrder.clearPosition(this@ExamActivity, paperId, scope, recordId)
                }
                binding.switchRandomOrder.setChecked(false, animate = false)
                applyQuestionOrder(paperOrder)
                restartDraftRecord()
                startTimer()
            }
        )
    }

    /**
     * 重新开始：上一轮的进度与标注一起作废，另起一条草稿记录。
     *
     * 上一轮**不删**，改成 `abandoned`（在记录列表里算「未完成」）——练过就该留痕；
     * 删掉的话反而像是没来过，而且它身上还挂着那一轮的圈画。
     */
    private fun restartDraftRecord() {
        if (reciteMode) return
        if (::questionTimer.isInitialized) questionTimer.stop()
        // 先把队列里排着的作答 / 进度写落完（含上面刚投递的 clearProgress），
        // 再中断旧记录、开新记录——否则旧的进度写可能晚到，下次进卷又弹「继续答题」
        DbWrites.flush()
        // 不看来源，但只看本范围：这份卷当前这个范围进行中的那条改成「未完成（已中断）」，
        // 整卷 / 其它模块的草稿不受影响
        db.abandonDraftRecords(paperId, scope = scopeKey)
        startedAt = System.currentTimeMillis()
        val settings = sessionSettings
        val cid = if (settings?.createsRecord != false) "local:" + java.util.UUID.randomUUID() else ""
        recordId = db.ensureDraftRecord(
            paperId, DRAFT_SOURCE, startedAt, recordName, scopeKey, questions.size,
            clientSessionId = cid,
            sessionMode = settings?.mode?.code.orEmpty(),
            sourceType = settings?.sourceType?.code.orEmpty(),
            preset = settings?.preset?.code.orEmpty(),
            settingsJson = settings?.toJson() ?: "{}",
            selectionJson = """{"scope":"$scopeKey","count":${questions.size}}""",
        )
        sessionKey = db.recordClientSessionId(recordId).ifBlank { cid }
        questionTimer.bindRecord(recordId)
        binding.inkOverlay.recordId = recordId
        syncInkQuestion()
    }

    private fun applyDrafts(drafts: List<DraftAnswerRow>) {
        for (draft in drafts) {
            val state = AnswerState.fromEnvelopeJson(draft.answerJson, draft.questionId)
            if (state != null) {
                answerStates[draft.questionId] = state
                answers[draft.questionId] = legacyAnswerText(state)
            } else {
                // 单题 envelope 损坏时只隔离这一题；兼容旧版纯文本草稿。
                answers[draft.questionId] = draft.userAnswer
            }
            if (draft.marked) marked.add(draft.questionId)
        }
    }

    private fun legacyAnswerText(state: AnswerState): String = when (val payload = state.payload) {
        is List<*> -> when (state.kind) {
            AnswerState.KIND_ORDER -> payload.joinToString(",") { it?.toString().orEmpty() }
            else -> payload.joinToString("||") { it?.toString().orEmpty() }
        }
        is Map<*, *> -> payload.entries.sortedBy { it.key?.toString() }
            .joinToString(";") { "${it.key}=${it.value}" }
        else -> state.summary
    }

    private fun lastSavedPosition(dbPosition: Int? = null): Int {
        val lastQid = if (sessionKey.isNotBlank()) {
            ExamOrder.restoreSessionPosition(
                this, sessionKey, recordId, questions.mapTo(HashSet()) { it.id }
            )
        } else {
            ExamOrder.restorePosition(
                this, paperId, scopeKey, recordId, questions.mapTo(HashSet()) { it.id }
            )
        }
        val prefPosition = lastQid?.let { id -> questions.indexOfFirst { it.id == id } }
            ?.takeIf { it >= 0 }
        if (prefPosition != null) return prefPosition
        val firstUnanswered = questions.indexOfFirst { !hasVisibleAnswer(it) }
            .takeIf { it >= 0 } ?: 0
        return ExamBaselinePolicy.restoredPosition(dbPosition, questions.size, firstUnanswered)
    }

    private fun restoreProgress(p: com.lytree.qbank.data.db.ExamProgress) {
        answers.putAll(p.answers)
        answerStates.putAll(p.answerStates)
        p.answerStates.forEach { (id, state) ->
            answers[id] = legacyAnswerText(state)
        }
        p.recoverableIssues.firstOrNull()?.let {
            android.widget.Toast.makeText(this, "部分答案数据已修复：$it", android.widget.Toast.LENGTH_LONG).show()
        }
        marked.addAll(p.marked)
        refreshCards()
        // 优先回到上次离开时的题；旧版本没有位置记录时，仍定位第一道未答题。
        val lastQid = if (sessionKey.isNotBlank()) {
            ExamOrder.restoreSessionPosition(
                this, sessionKey, recordId, questions.mapTo(HashSet()) { it.id }
            )
        } else {
            ExamOrder.restorePosition(
                this, paperId, scopeKey, recordId, questions.mapTo(HashSet()) { it.id }
            )
        }
        currentPos = lastQid?.let { id -> questions.indexOfFirst { it.id == id } }
            ?.takeIf { it >= 0 }
            ?: questions.indexOfFirst { !hasVisibleAnswer(it) }.takeIf { it >= 0 } ?: 0
        applyBrowseMode()
        syncInkQuestion()
        startTimer(p.elapsedSec)
    }

    /** 只接受比内存更新的同题状态；旧记录没有时间戳时保留当前会话输入。 */
    private fun mergeProgressFromDb(p: ExamProgress) {
        p.answerStates.forEach { (id, remote) ->
            val local = answerStates[id]
            if (local == null || remote.updatedAt >= local.updatedAt) {
                answerStates[id] = remote
                answers[id] = when (val payload = remote.payload) {
                    is List<*> -> payload.joinToString(if (remote.kind == AnswerState.KIND_ORDER) "," else "||") {
                        it?.toString().orEmpty()
                    }
                    is Map<*, *> -> payload.entries.sortedBy { it.key?.toString() }
                        .joinToString(";") { "${it.key}=${it.value}" }
                    else -> remote.summary.ifBlank { p.answers[id].orEmpty() }
                }
            }
        }
        p.answers.forEach { (id, value) ->
            if (id !in answerStates) answers[id] = value
        }
    }

    /**
     * 分屏页回来后同步作答：那边把本组题的作答并进了同一份进度，
     * 这里只从库里读回来更新内存，不回写，避免用本页的旧值覆盖对方。
     */
    private fun applyProgressFromDb() {
        if (submitted || !PaperRef.isValid(paperId)) return
        // 读库放后台；回来时页面已销毁 / 已交卷就丢弃这次结果
        lifecycleScope.launch {
            val scope = scopeKey
            val rid = recordId
            val useDraft = sessionKey.isNotBlank() && rid > 0L
            if (useDraft) {
                val drafts = withContext(Dispatchers.IO) { db.loadDraftAnswers(rid) }
                if (isFinishing || isDestroyed || submitted) return@launch
                mergeDraftsFromDb(drafts)
            } else {
                val p = withContext(Dispatchers.IO) { db.getProgress(paperId, scope) } ?: return@launch
                if (isFinishing || isDestroyed || submitted) return@launch
                mergeProgressFromDb(p)
                marked.addAll(p.marked)
            }
            refreshCards()
            syncInkQuestion()
            binding.inkOverlay.reload()
        }
    }

    /** 分屏/多页面回来后只合并不比内存旧的单题草稿。 */
    private fun mergeDraftsFromDb(drafts: List<DraftAnswerRow>) {
        for (draft in drafts) {
            val state = AnswerState.fromEnvelopeJson(draft.answerJson, draft.questionId)
            val localTs = answerStates[draft.questionId]?.updatedAt ?: 0L
            if (state != null && state.updatedAt >= localTs) {
                answerStates[draft.questionId] = state
                answers[draft.questionId] = legacyAnswerText(state)
            } else if (state == null && draft.userAnswer.isNotBlank()) {
                answers[draft.questionId] = draft.userAnswer
            }
            if (draft.marked) marked.add(draft.questionId) else marked.remove(draft.questionId)
        }
    }

    /** 离开页面就把进度落库（交卷后不需要）。进程被杀也能从最后一次 onPause 恢复 */
    override fun onPause() {
        questionMotion.cancel()
        if (::splitPane.isInitialized) { splitPane.rememberMaterialReading(); splitPane.cancelQuestionMotion() }
        cancelAutoNext()
        super.onPause()
        // 正计时只在页面可见时刷 UI（用时按墙上时间算，回到页面会自动补齐）
        uiHandler.removeCallbacks(countUpTick)
        // 笔迹是节流合并后再写的：离开页面前必须把没落库的最后一笔写出去，
        // 否则切后台 / 被系统回收就丢笔了（交卷后也照样 flush，标注不会因为交卷丢）
        binding.inkOverlay.flush()
        if (!submitted && !reciteMode && PaperRef.isValid(paperId)) {
            // 先停表再落库：这一步之后的时间不该再算到「正在看的那道题」上
            if (::questionTimer.isInitialized) questionTimer.stop()
            syncLiveRecord()
            enqueueSaveProgress()
            // 页面离开前等写队列落完：进程在后台被回收也不会只剩内存里的作答
            DbWrites.flush()
        }
    }

    /**
     * 回到答题页时重读笔迹：资料分析分屏页是另一个 Activity，同一道题可能刚在那边标过，
     * 不清缓存就会看到旧笔迹。每一笔抬手即落库，重读不会丢东西。
     */
    override fun onResume() {
        super.onResume()
        // 练习 / 复习的正计时在后台停过表，回到页面按累计用时接着走
        if (countUpTimer && !submitted) {
            binding.tvTimer.text = clockText(elapsedSec())
            uiHandler.removeCallbacks(countUpTick)
            uiHandler.post(countUpTick)
        }
        if (::inkToolbar.isInitialized && ::pagerAdapter.isInitialized) {
            binding.inkOverlay.reload()
            syncInkQuestion()
        }
    }

    /**
     * 旋转 / 分屏拖动 / 多窗口改尺寸：清单里声明了 configChanges，Activity 不重建，
     * 免得重走「继续答题 / 重新开始」；但题卡里的材料图与图表是按当时宽度渲染的，
     * 宽度变了要重绑一次，否则图片会按旧宽度留白或溢出。
     */
    private fun updateListSurface() {
        val landscape = resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
        binding.questionList.setBackgroundColor(
            if (!landscape) android.graphics.Color.TRANSPARENT
            else getColor(if (nightMode) R.color.practice_night_page else R.color.fb_page_bg)
        )
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        updateListSurface()
        refreshTopActions()
        val night = SettingsExamPrefs.isNight(this)
        if (nightMode != night) {
            nightMode = night
            if (::adapter.isInitialized) applyNightMode()
        }
        // 平板横竖屏都放开；手机万一本机型允许旋转，仍然钉在竖屏
        ScreenAdapt.applyOrientation(this)
        if (::adapter.isInitialized) {
            adapter.notifyDataSetChanged()
            summaryFooter.notifyDataSetChanged()
            pagerAdapter.notifyDataSetChanged()
        }
        // 分屏右栏：这组题的每一张卡都按新宽度重排（大图 / 表格才不会留白或溢出）
        if (::splitPane.isInitialized) splitPane.refresh()
    }

    // ---------------- 标记 / 收藏 / 笔记 ----------------

    private fun toggleMark(q: Question) {
        if (reciteMode) return
        if (!marked.add(q.id)) marked.remove(q.id)
        refreshCard(q)
    }

    private fun toggleFavorite(q: Question) {
        if (reciteMode) return
        val fav = q.id !in favorites
        if (fav) favorites.add(q.id) else favorites.remove(q.id)
        // 收藏跨会话保留：落库（对齐参考应用「我的收藏」）
        db.setFavorite(q.id, fav)
        refreshCard(q)
    }

    /**
     * 单张卡的状态变化只刷新这一条。
     * 不要用 notifyDataSetChanged——ViewPager2 在数据全集变更后会重新定位，
     * 可能回调一个偏移过的页码，把「当前题」带偏。
     */
    private fun refreshCard(q: Question) {
        val idx = questions.indexOfFirst { it.id == q.id }
        if (idx < 0) return
        adapter.notifyItemChanged(idx)
        refreshSummaryFooter()
        pagerAdapter.notifyItemChanged(pagerAdapter.pageOfQuestion(idx))
        // 单题浏览时同一个状态还挂在顶栏那两个按钮上
        refreshTopActions()
    }

    /** 字号 / 夜间 / 交卷这类全局状态变化，两套容器都要重绘 */
    private fun refreshCards() {
        // 背题/练习/交卷状态必须同时同步到两种浏览布局；只改 Activity 字段不会自动更新已有适配器。
        val showAllAnswers = submitted || revealAnswers || reciteMode
        adapter.revealAnswers = showAllAnswers
        pagerAdapter.revealAnswers = showAllAnswers
        adapter.compact = compactMode
        pagerAdapter.compact = compactMode
        adapter.readOnly = reciteMode
        pagerAdapter.readOnly = reciteMode
        adapter.showMarkFavorite = !reciteMode
        pagerAdapter.showMarkFavorite = !reciteMode
        adapter.showInk = !reciteMode
        pagerAdapter.showInk = !reciteMode
        adapter.notifyDataSetChanged()
        summaryFooter.notifyDataSetChanged()
        pagerAdapter.notifyDataSetChanged()
        refreshAnswerEntry()
        // 顶栏两个按钮的显隐 / 状态与题卡口径一起刷新（夜间颜色也在这里换）
        refreshTopActions()
    }

    /** 「导入答案」行标出还差多少题没答案，免得补完不知道有没有补全。 */
    private fun refreshAnswerEntry() {
        val missing = questions.count { !Judge.hasStandard(it) }
        binding.tvImportAnswerLabel.text = if (missing > 0) {
            getString(R.string.more_import_answer_missing, missing)
        } else {
            getString(R.string.more_import_answer_ready)
        }
    }

    private fun showNoteDialog(q: Question) {
        openNoteEditor(q.id, db.getNote(q.id)) { note ->
            db.setNote(q.id, note)
        }
    }

    // ---------------- 更多面板：状态同步 ----------------

    private fun refreshMorePanelState() {
        val idx = FONT_SCALES.indexOfFirst { it == fontScale }.let { if (it < 0) 1 else it }
        styleAa(binding.btnFontSmall, idx == 0)
        styleAa(binding.btnFontMedium, idx == 1)
        styleAa(binding.btnFontLarge, idx == 2)

        styleSegment(binding.btnDay, !nightMode)
        styleSegment(binding.btnNight, nightMode)

        (binding.switchAutoNext.parent as View).visibility =
            if (!splitMode && !reciteMode) View.VISIBLE else View.GONE
        styleSegment(binding.btnMultiBrowse, multiBrowse)
        styleSegment(binding.btnSingleBrowse, !multiBrowse)
    }

    /** 字号档位：参考应用是三个不同字号的「Aa」，选中加深、未选浅灰 */
    private fun styleAa(view: TextView, selected: Boolean) {
        view.setTextColor(
            ContextCompat.getColor(
                this,
                when {
                    selected && nightMode -> R.color.fb_night_text
                    selected -> R.color.fb_text_title
                    nightMode -> R.color.fb_night_text_meta
                    else -> R.color.fb_text_meta
                }
            )
        )
        view.setTypeface(null, if (selected) android.graphics.Typeface.BOLD else android.graphics.Typeface.NORMAL)
    }

    /** segmented 项（分段胶囊）：选中项白底深字，未选中透明底灰字；夜间换成深色胶囊 */
    private fun styleSegment(view: TextView, selected: Boolean) {
        view.setBackgroundResource(
            when {
                selected && nightMode -> R.drawable.bg_fb_segment_pill_night
                selected -> R.drawable.bg_fb_segment_pill
                else -> R.drawable.bg_fb_segment_pill_off
            }
        )
        view.setTextColor(
            ContextCompat.getColor(
                this,
                when {
                    selected && nightMode -> R.color.fb_night_segment_text_sel
                    selected -> R.color.fb_segment_text_sel
                    nightMode -> R.color.fb_night_segment_text
                    else -> R.color.fb_segment_text
                }
            )
        )
    }

    // ---------------- 浏览模式 ----------------

    /**
     * 把当前模式落到界面上，并把视图定位到 [currentPos]。
     * 多题浏览：连续滚动所有题；单题浏览：一屏一题，左右滑动切题。
     */
    private fun applyBrowseMode() {
        questionMotion.cancel()
        val target = currentPos.coerceIn(0, (questions.size - 1).coerceAtLeast(0))
        if (pagerAdapter.multiQuestionActions != multiBrowse) {
            pagerAdapter.multiQuestionActions = multiBrowse
            pagerAdapter.notifyDataSetChanged()
        }
        if (useList) {
            binding.pager.visibility = View.GONE
            binding.questionList.visibility = View.VISIBLE
            binding.questionList.scrollToPosition(target)
        } else {
            binding.questionList.visibility = View.GONE
            binding.pager.visibility = View.VISIBLE
            showQuestion(target)
        }
        // 容器刚切完还没排版，遮盖层这一帧拿不到「能不能滚动」，等排版完再让它重画一次右侧轨道
        binding.inkOverlay.post { binding.inkOverlay.invalidate() }
        refreshTopActions()
    }

    /** 定位到第 [position] 题（答题卡跳转 / 单题内切换共用），两种模式都生效 */
    private fun jumpTo(position: Int) {
        cancelAutoNext()
        if (position !in questions.indices) return
        val from = currentPos
        questionMotion.cancel()
        currentPos = position
        if (splitMode) {
            // A split answer never auto-advances. Explicit navigation stays within the right pane.
            splitPane.showQuestion(position, from = from)
        } else if (useList) {
            binding.questionList.scrollToPosition(position)
            if (!inkMode) questionMotion.afterLayout(binding.questionList, from, position,
                stillCurrent = { useList && !splitMode && !inkMode && currentPos == position },
                target = { binding.questionList.findViewHolderForAdapterPosition(position)?.itemView })
        } else {
            // 材料组页一页多题：换页之后还要在页内滚到这一题
            showQuestion(position)
            if (!inkMode) questionMotion.afterLayout(binding.pager, from, position,
                stillCurrent = { !useList && !splitMode && !inkMode && currentPos == position },
                target = {
                    if (binding.pager.currentItem != pagerAdapter.pageOfQuestion(position)) null
                    else currentPageRoot()?.let { root ->
                        locateInPage(position)
                        root.findViewById<View>(R.id.pageScroll)
                    }
                })
        }
        syncInkQuestion()
    }

    // ---------------- 夜间模式 ----------------

    /**
     * 把夜间配色铺到整页。
     *
     * 本 App 的夜间是「答题页局部换色」，不用系统 DayNight（见 themes.xml 的说明），
     * 所以每一处颜色都得显式处理——早期版本只换了页面底色和顶栏，题目卡、状态栏、
     * 更多面板全是日间色，看起来就像「主题没生效」。
     *
     * 顺序有讲究：先定面板分段控件的选中态（依赖 [nightMode]），再统一刷新卡片。
     */
    private fun applyNightMode() {
        val night = nightMode

        val pageBg = color(if (night) R.color.fb_night_sheet_bg else R.color.fb_page_bg)
        val barBg = color(if (night) R.color.fb_night_bar else R.color.fb_bar_bg)
        val titleColor = color(if (night) R.color.fb_night_text else R.color.fb_text_title)
        val bodyColor = color(if (night) R.color.fb_night_text_body else R.color.fb_text_secondary)
        val metaColor = color(if (night) R.color.fb_night_text_meta else R.color.fb_text_meta)
        val iconColor = color(if (night) R.color.fb_night_icon else R.color.fb_icon)
        val dividerColor = color(if (night) R.color.fb_night_divider else R.color.fb_divider)

        // 页面与顶栏
        binding.root.setBackgroundColor(pageBg)
        updateListSurface()
        binding.topBar.setBackgroundColor(barBg)
        binding.tvExamTitle.setTextColor(titleColor)
        binding.tvPaperName.setTextColor(metaColor)
        binding.tvExamProgress.setTextColor(metaColor)
        binding.examInfo.setBackgroundColor(barBg)
        binding.splitQuestionPane.setBackgroundResource(if (night) R.drawable.bg_fb_sheet_night else R.drawable.bg_fb_sheet)
        binding.tvTimer.setTextColor(bodyColor)

        // 顶栏图标：交卷 / 答题卡 / 更多 / 倒计时
        listOf(
            binding.btnCard, binding.btnMore,
            binding.btnExamBack, binding.btnExamInk, binding.icTimer, binding.icSubmit
        ).forEach { it.setColorFilter(iconColor) }
        binding.tvSubmitLabel.setTextColor(iconColor)
        binding.btnExtraTools.setTextColor(metaColor)

        // 更多面板
        binding.morePanel.setBackgroundResource(
            if (night) R.drawable.bg_fb_panel_night else R.drawable.bg_fb_panel
        )
        val trackRes =
            if (night) R.drawable.bg_fb_segment_track_night else R.drawable.bg_fb_segment_track
        binding.rowDayNight.setBackgroundResource(trackRes)
        binding.rowBrowseMode.setBackgroundResource(trackRes)
        binding.tvPracticeModeLabel.setTextColor(titleColor)
        binding.tvInkModeLabel.setTextColor(titleColor)
        binding.switchInkMode.setNightMode(night)
        binding.switchAutoNext.setNightMode(night)
        binding.tvAutoNextLabel.setTextColor(if (night) getColor(R.color.fb_night_text) else getColor(R.color.fb_text_primary))

        // 写画工具条：底色跟着日夜走，图标（含笔/橡皮选中态）由控制器算
        inkToolbar.applyNightMode(night)
        binding.inkOverlay.night = night

        // 系统栏跟着顶栏走，否则深色顶栏上会压一条白状态栏
        applySystemBars(night, barBg)

        // 分屏：左栏材料底 / 「材料」标签 / 进度 / 收起 / 手柄，右栏整组卡片一起换夜间配色
        //（与解析页共用 SplitPaneController.applyColors，色板同源）
        splitPane.refresh()

        // 面板里分段控件的选中态依赖 nightMode，必须先刷新
        refreshMorePanelState()

        // 题目卡（两套容器共用 binder 的配色）
        adapter.night = night
        pagerAdapter.night = night
        refreshCards()
    }

    /** 状态栏 / 导航栏：夜间用深底 + 浅色图标，日间反之 */
    private fun applySystemBars(night: Boolean, barColor: Int) {
        window.applySystemBarColors(barColor)
        window.applySystemBarIcons(darkIcons = !night && !inkMode)
    }

    private fun color(res: Int): Int = ContextCompat.getColor(this, res)

    // ---------------- 偏好持久化 ----------------

    private fun loadPrefs() {
        val p = getSharedPreferences(PREFS, MODE_PRIVATE)
        fontScale = FONT_SCALES.getOrElse(p.getInt(KEY_FONT_SCALE, 1)) { 1f }
        nightMode = SettingsExamPrefs.isNight(this)
        // 平板默认单题浏览：材料组页是「上材料 / 下题目」一题一页，多题连续卷面用不上这套版式
        autoNext = p.getBoolean(KEY_AUTO_NEXT, true)
        multiBrowse = p.getBoolean(KEY_MULTI_BROWSE, !isTablet)
        // 老安装里存着「多题浏览」，会把平板新的一题一页盖掉：平板头一次进来清一次，之后按用户选的来
        if (isTablet && !p.getBoolean(KEY_TABLET_SPLIT_SEEN, false)) {
            multiBrowse = false
            p.edit().putBoolean(KEY_TABLET_SPLIT_SEEN, true).apply()
        }
        compactMode = false
    }

    private fun savePrefs() {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().apply {
            putInt(KEY_FONT_SCALE, FONT_SCALES.indexOfFirst { it == fontScale }.let { if (it < 0) 1 else it })
            putBoolean(KEY_AUTO_NEXT, autoNext)
            putBoolean(KEY_MULTI_BROWSE, multiBrowse)
            putBoolean(KEY_COMPACT, compactMode)
        }.apply()
    }

    // ---------------- 答题卡 ----------------

    private val summaryFooter = object : androidx.recyclerview.widget.RecyclerView.Adapter<SummaryHolder>() {
        override fun getItemCount() = if (reciteMode) 0 else 1
        override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int) = SummaryHolder(parent)
        override fun onBindViewHolder(holder: SummaryHolder, position: Int) = bindSummary(holder)
    }

    private fun bindSummary(holder: SummaryHolder) {
        val card = holder.card
        if (card.list.adapter == null || holder.gridWidthDp != resources.configuration.screenWidthDp) {
            card.configureCardGrid(holder.grid, nightMode)
            holder.gridWidthDp = resources.configuration.screenWidthDp
        }
        holder.grid.night = nightMode
        val bg = getColor(if (nightMode) R.color.fb_night_bg else R.color.fb_card_bg)
        card.sheet.setBackgroundColor(bg)
        card.list.setBackgroundColor(bg)
        card.cardStats.setTextColor(getColor(if (nightMode) R.color.fb_night_text_body else R.color.fb_text_secondary))
        val states = questions.map {
            when {
                isFullyAnswered(it) -> R.string.card_done
                hasVisibleAnswer(it) -> R.string.card_partial
                else -> R.string.card_blank
            }
        }
        val pins = questions.indices.filter { questions[it].id in marked }.toSet()
        val stars = questions.indices.filter { questions[it].id in favorites }.toSet()
        val partial = states.count { it == R.string.card_partial }
        card.cardStats.text = cardStats(questions.size, states.count { it != R.string.card_blank }, pins.size, partial)
        holder.grid.submit(questions.indices.toList(), states, null, pins, stars, emptyList(), -1)
        holder.grid.onClick = { jumpTo(it) }
        card.btnSubmit.backgroundTintList = null
        card.btnSubmit.setBackgroundResource(if (nightMode) R.drawable.bg_fb_submit_wide_night else R.drawable.bg_fb_submit_wide)
        card.btnSubmit.setTextColor(androidx.core.content.ContextCompat.getColorStateList(this, if (nightMode) R.color.fb_button_text_night else R.color.fb_button_text))
        card.btnSubmit.setOnClickListener { if (!submitting && !submitted) confirmSubmit() }
    }

    private val endCards = java.util.WeakHashMap<android.widget.TextView, Unit>()

    private fun bindExamEnd(card: ItemQuestionPageBinding, position: Int) {
        endCards.remove(card.endCard)
        if (position != questions.lastIndex || reciteMode || submitted) return
        card.examEnd.visibility = View.VISIBLE
        val color = getColor(if (nightMode) R.color.fb_night_card_num_answered else R.color.fb_primary)
        card.endCard.setTextColor(color)
        card.endSubmit.setTextColor(color)
        card.endCard.setOnClickListener { openAnswerCard() }
        card.endSubmit.setOnClickListener { if (!submitting && !submitted) confirmSubmit() }
        endCards[card.endCard] = Unit
        refreshExamEnd()
    }

    private fun refreshSummaryFooter() {
        if (::adapter.isInitialized && !reciteMode) summaryFooter.notifyItemChanged(0)
    }

    private fun refreshExamEnd() {
        refreshSummaryFooter()
        if (endCards.isEmpty()) return
        val answered = questions.count { hasVisibleAnswer(it) }
        val partial = answered - questions.count { isFullyAnswered(it) }
        val status = "答题卡  ›\n已答 ${answered - partial} · 未答 ${questions.size - answered}" +
            if (partial > 0) " · 部分作答 $partial" else ""
        endCards.keys.forEach { it.text = status }
    }

    private fun openAnswerCard() {
        if (inlineAnswerCard?.isShowing == true) return
        val states = questions.map { q ->
            when {
                isFullyAnswered(q) -> R.string.card_done
                hasVisibleAnswer(q) -> R.string.card_partial
                else -> R.string.card_blank
            }
        }
        val card = inlineAnswerCard ?: InlineAnswerCard(this) {
            if (::pagerAdapter.isInitialized) syncInkQuestion()
        }.also { inlineAnswerCard = it }
        if (::questionTimer.isInitialized) questionTimer.switchTo(null)
        paceController?.focus(PaceExamFocus.Navigation)
        card.show(states, questions.indices.filter { questions[it].id in marked }.toSet(),
            questions.indices.filter { questions[it].id in favorites }.toSet(), groupLabels(), currentPos, nightMode,
            onJump = { jump -> if (jump in questions.indices) { if (splitMode) closeSplit(); jumpTo(jump) } },
            onSubmit = if (reciteMode) null else { { confirmSubmit() } })
    }

    /** 按大类分组，得到每题所属的分组标题（与卷面「大类题型」同一口径，不另算一套） */
    private fun groupLabels(): ArrayList<String> {
        val out = ArrayList<String>(questions.size)
        questions.forEachIndexed { index, q ->
            // 大类名为空（多数手打试题不填 subject）时退回知识点，都没有就归「未分类」
            out.add(structure.sectionAt(index)?.name ?: q.knowledge.ifBlank { "未分类" })
        }
        return out
    }

    // ---------------- 交卷 ----------------

    internal fun formatQuestionNumbers(positions: List<Int>, maxShown: Int = 30): String {
        if (positions.isEmpty()) return ""
        val shown = positions.take(maxShown).joinToString(",") { (it + 1).toString() }
        return if (positions.size > maxShown) "$shown …（共 ${positions.size} 题）" else shown
    }

    private fun isFullyAnswered(q: Question): Boolean {
        if (!hasVisibleAnswer(q)) return false
        if (q.type != QuestionType.FILL || q.isLongTextAnswer()) return true
        val response = ResponseSpec.fromJson(q.responseJson)
        val blankCount = fillBlankCount(q, response)
        if (blankCount <= 1) return true

        val raw = answers[q.id].orEmpty()
        val structured = (answerStates[q.id]?.payload as? List<*>)
            ?.map { it?.toString().orEmpty() }
        val values = when {
            structured != null -> structured
            raw.contains("||") -> raw.split("||").map { it.trim() }
            raw.isBlank() -> emptyList()
            else -> raw.split('|', '；', ';', '\n').map { it.trim() }
        }
        return values.size >= blankCount && values.take(blankCount).all { it.isNotBlank() }
    }

    private fun confirmExit() {
        if (submitted) { finish(); return }
        // 背题是只读浏览：不保存进度、不改原草稿，退出即返回。
        if (reciteMode) { finish(); return }
        val unanswered = questions.count { !hasVisibleAnswer(it) }
        // 对齐参考应用：退出即保存进度，下次进入可「继续答题」接着做
        val msg = if (unanswered > 0) {
            "你还有 $unanswered 道题目未做完。退出后进度会保留，下次进入可以继续答题。"
        } else {
            "退出后进度会保留，下次进入可以继续答题。确定退出吗？"
        }
        FbDialog.confirm(this, msg, okText = "退出", cancelText = "继续答题", onOk = {
            enqueueSaveProgress()
            // 退出即结束：等这一笔写完再 finish，避免刚退就被回收时进度没落库
            DbWrites.flush()
            finish()
        })
    }

    private fun confirmSubmit() {
        if (reciteMode) {
            Toast.makeText(this, "背题模式不计作答；关闭背题模式后可交卷", Toast.LENGTH_SHORT).show()
            return
        }
        val total = questions.size
        val unansweredNumbers = questions.indices.filter { !hasVisibleAnswer(questions[it]) }
        val partialNumbers = questions.indices.filter { index ->
            hasVisibleAnswer(questions[index]) && !isFullyAnswered(questions[index])
        }
        val answered = total - unansweredNumbers.size
        val partial = partialNumbers.size
        val fullyAnswered = answered - partial
        val missingNumbers = questions.indices.filter { !Judge.hasStandard(questions[it]) }
        val missing = missingNumbers.size
        val subjectiveNumbers = questions.indices.filter { index ->
            questions[index].type == QuestionType.SUBJECTIVE && hasVisibleAnswer(questions[index])
        }
        val markedNumbers = questions.indices.filter { questions[it].id in marked }
        val unanswered = unansweredNumbers.size
        val remainingSeconds =
            if (countUpTimer || durationMin <= 0) null else lastRemainingSec.coerceAtLeast(0)

        val summary = buildString {
            append("试卷：").append(displayTitle.ifBlank { paperName }.ifBlank { "本卷" }).append('\n')
            append("已作答 ").append(answered).append(" / ").append(total)
            append("；完全作答 ").append(fullyAnswered)
            append("；部分作答 ").append(partial)
            append("；未作答 ").append(unanswered).append('\n')
            if (unansweredNumbers.isNotEmpty()) {
                append("未作答题号：").append(formatQuestionNumbers(unansweredNumbers)).append('\n')
            }
            if (partialNumbers.isNotEmpty()) {
                append("部分作答题号：").append(formatQuestionNumbers(partialNumbers)).append('\n')
            }
            if (markedNumbers.isNotEmpty()) {
                append("已标记复查 ").append(markedNumbers.size).append(" 题：")
                    .append(formatQuestionNumbers(markedNumbers)).append('\n')
            }
            if (subjectiveNumbers.isNotEmpty()) {
                append("已作答主观题 ").append(subjectiveNumbers.size).append(" 题：")
                    .append(formatQuestionNumbers(subjectiveNumbers)).append("；交卷后进入待人工确认\n")
            }
            when {
                // 练习 / 复习是正计时：交卷确认里说「已用时」，不编一个剩余时间
                countUpTimer -> append("已用时：").append(clockText(elapsedSec())).append('\n')
                remainingSeconds == null -> append("剩余时间：不限时\n")
                else -> append("剩余时间：")
                    .append(String.format(Locale.CHINA, "%02d:%02d", remainingSeconds / 60, remainingSeconds % 60))
                    .append('\n')
            }
            append("交卷后不能再修改本次作答。")
        }

        if (missing > 0) {
            FbDialog.list(
                context = this,
                title = "确认交卷 · ${getString(R.string.pending_answer)}",
                message = summary + "\n\n" +
                    ExamBaselinePolicy.missingAnswersMessage(unanswered, missing) + "\n\n" +
                    "缺少标准答案题号：" + formatQuestionNumbers(missingNumbers),
                items = arrayOf("导入答案文件", "逐题补录答案", "继续交卷"),
                onPick = { which ->
                    when (which) {
                        0 -> {
                            submitAfterAnswerEntry = true
                            launchAnswerPicker()
                        }
                        1 -> {
                            submitAfterAnswerEntry = true
                            answerEntryLauncher.launch(
                                Intent(this, AnswerEntryActivity::class.java).apply {
                                    putExtra(AnswerEntryActivity.EXTRA_PAPER_ID, paperId)
                                    putExtra(AnswerEntryActivity.EXTRA_RECORD_ID, recordId)
                                }
                            )
                        }
                        else -> submit(auto = false)
                    }
                },
            )
            return
        }
        FbDialog.confirm(
            context = this,
            title = "确认交卷",
            message = summary,
            okText = if (unanswered > 0) "仍然交卷" else "交卷",
            cancelText = "继续答题",
            onOk = { submit(auto = false) },
            onCancel = { submitAfterAnswerEntry = false },
        )
    }

    private fun submit(auto: Boolean) {
        if (submitted || reciteMode || submitting) return
        submitting = true
        submitted = true
        // 记下交卷开始时刻：失败回滚后用它把失败窗口从计时里摘掉
        val submitStartedAt = System.currentTimeMillis()
        // 收表：把当前题的秒数结算掉，之后的时间不再算进任何一题
        if (::questionTimer.isInitialized) questionTimer.stop()
        paceController?.pauseForSubmit()
        timer?.cancel()
        uiHandler.removeCallbacks(countUpTick)
        // 交卷前先把节流中的笔迹写出去：交卷事务里不含笔迹，
        // 之后进程立刻退出的话内存里那几笔就没机会落库了
        binding.inkOverlay.flush()
        if (::binding.isInitialized) {
            binding.btnSubmitTop.isEnabled = false
            binding.btnCard.isEnabled = false
        }

        val policy = judgePolicy
        val submissionQuestions = if(paceController!=null)questions.toList() else paperOrder.takeIf { it.size == questions.size } ?: questions
        val answerStatesSnapshot = answerStates.toMap()
        val results = submissionQuestions.map { q ->
            Judge.judge(q, answers[q.id] ?: "", policy, answerStatesSnapshot[q.id])
                .copy(answerState = answerStatesSnapshot[q.id])
        }
        val summary = Judge.summarize(results)
        val now = System.currentTimeMillis()

        val record = ExamRecord(
            paperId = paperId,
            name = recordName,
            mode = if (auto) "超时自动交卷" else "手动交卷",
            // 答题范围：记录列表点回来续做时按它回到同一个范围
            scope = scopeKey,
            startedAt = startedAt,
            submittedAt = now,
            // 用时取「实际做了多久」而不是墙上时间差：中途退出再进来续做时，
            // 两次会话之间的空档不该算进做题时间
            durationSec = elapsedSec(),
            totalCount = summary.total,
            answeredCount = summary.answered,
            correctCount = summary.correct,
            partialCount = summary.partial,
            score = summary.score,
            fullScore = summary.fullScore,
            // 标记随本次作答留档：清进度时 marked 会一起没掉，这里先写进记录
            marked = marked.toSet(),
            // 草稿转正：这条记录从「未完成」变成「已完成」，成绩与用时都能回看
            status = QBankDb.STATUS_DONE
        )
        // 交卷收成一个事务：记录转正 + 逐题作答 + 清进度一起提交。
        // 失败就整体回滚（记录还是进行中、进度还在），把 submitted 放回去让用户重试，别把答案弄丢。
        // DB 工作与等待已投递写入均放在 IO；主线程不阻塞。
        val paperIdSnapshot = paperId
        val recordIdSnapshot = recordId
        val scopeSnapshot = scopeKey
        lifecycleScope.launch {
            try {
                val rid = withContext(Dispatchers.IO) {
                    // 队列里排着的每题用时 / 作答进度先落完，交卷事务才读得到「最后一次切题」的结果
                    DbWrites.flush()
                    paceController?.persistBeforeSubmit()?.let{ c->db.replacePaceQuestionSeconds(recordIdSnapshot,submissionQuestions.mapIndexed{i,q->q.id to c.itemTimes.getValue(i)}.toMap()) }
                    db.finishSubmission(
                        paperIdSnapshot,
                        recordIdSnapshot,
                        record,
                        results,
                        scopeSnapshot,
                        answerStatesSnapshot,
                    )
                }
                onSubmissionSaved(rid)
            } catch (e: kotlinx.coroutines.CancellationException) {
                submitting = false
                if (::binding.isInitialized && !isFinishing && !isDestroyed) {
                    binding.btnSubmitTop.isEnabled = true
                    binding.btnCard.isEnabled = true
                }
                throw e
            } catch (e: Exception) {
                onSubmissionFailed(e, submitStartedAt)
            }
        }
    }

    private fun onSubmissionFailed(e: Throwable, submitStartedAt: Long) {
        // 事务异步结束时页面可能已退出。先解除提交锁，只有存活的页面才恢复交互和计时。
        submitting = false
        if (isFinishing || isDestroyed) return
        submitted = false
        if (::binding.isInitialized) {
            binding.btnSubmitTop.isEnabled = true
            binding.btnCard.isEnabled = true
        }
        // 计时接回去：倒计时按剩余时间重挂（到点自动交卷继续有效），每题用时也续上，
        // 否则失败后用户只能干等手动重试
        resumeTimersAfterFailure(submitStartedAt)
        paceController?.visible(paceVisible)
        // 记录页的「答了几题 / 已用多久」跟着回滚后的实际状态刷新
        syncLiveRecord()
        android.util.Log.e("ExamActivity", "交卷失败，已整体回滚，可重试", e)
        FbDialog.confirm(
            this,
            "交卷失败，答案与进度已保留。\n\n${e.message ?: "请重试交卷。"}",
            title = "交卷失败",
            okText = "重试交卷",
            cancelText = "关闭",
            onOk = { submit(auto = false) },
        )
    }

    private fun onSubmissionSaved(rid: Long) {
        com.lytree.qbank.engine.SevenGapScratchStore(this,sessionKey,recordId).clear();gapScratchMemory.clear()
        paceController?.finished()
        if(paceController!=null)com.lytree.qbank.data.cloud.RecordSyncCoordinator.request(this)
        submitting = false
        if (isFinishing || isDestroyed) return
        // 只有交卷事务成功后才清除随机题序与阅读位置；失败重试仍能恢复同一顺序。
        if (sessionKey.isNotBlank()) {
            ExamOrder.clearSession(this, sessionKey)
            ExamOrder.clearSessionPosition(this, sessionKey, recordId)
        } else {
            ExamOrder.clear(this, paperId, scopeKey)
            ExamOrder.clearPosition(this, paperId, scopeKey, recordId)
        }
        revealAnswers = true
        adapter.revealAnswers = true
        adapter.notifyDataSetChanged()
        pagerAdapter.revealAnswers = true
        pagerAdapter.notifyDataSetChanged()

        startActivity(
            Intent(this, ReportActivity::class.java).apply {
                putExtra(ReportActivity.EXTRA_RECORD_ID, rid)
            }
        )
        finish()
    }

    // ---------------- 退出 ----------------

    /**
     * 返回键：分屏时先收起分屏（原来这一步是左上角那个「←」干的），已交卷直接退出，
     * 否则弹「确认退出」。走 OnBackPressedDispatcher，不再重写已废弃的 onBackPressed。
     */
    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (splitMode && inkMode) return
                if (inkMode) {
                    inkToolbar.setInkMode(false)
                    return
                }
                if (splitMode) {
                    closeSplit()
                    return
                }
                if (submitted) {
                    // 等价于原来的 super.onBackPressed()：交出去让系统处理（结束本页）
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                    return
                }
                confirmExit()
            }
        })
    }
}
