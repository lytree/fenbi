package com.lytree.qbank.ui

import com.lytree.qbank.ui.render.InlineMarkdown
import com.lytree.qbank.ui.render.MaterialRenderer
import com.lytree.qbank.ui.render.MathRenderer

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonBookmark
import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonSessions
import com.lytree.qbank.data.model.LessonState
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ActivityLessonPlayerBinding
import com.lytree.qbank.engine.LessonScripts
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 单题人工讲解播放器：PPT 式手动翻页，不自动播放、不录音。
 * 脚本可共享；播放位置、已看、书签和每页笔迹只属于当前 session。
 */
class LessonPlayerActivity : AppCompatActivity() {
    private lateinit var b: ActivityLessonPlayerBinding
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val writeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(1))
    private val dbDispatcher = Dispatchers.IO.limitedParallelism(1)
    private var question: Question? = null
    private var script: LessonScript? = null
    private var sessionKey = ""
    private var recordId = 0L
    private var questionId = 0L
    private var steps: List<LessonStep> = emptyList()
    private var currentIndex = 0
    private var restoredCurrentStepId: String? = null
    private var viewed = LinkedHashSet<String>()
    private var bookmarks = mutableListOf<LessonBookmark>()
    private var contentVersion = ""
    private var loadingStep = false
    private var inkLoadedFor: String? = null
    private var inkGeneration = 0L
    private var annotating = false
    private var catalogFilter = FILTER_ALL
    private var scriptDisplay = SCRIPT_FULL
    private var layoutMode = VIEW_FOCUS
    private var originalPaneQuestionId = 0L
    private var favorite = false
    private var recordMarked = false
    private var answersAllowed = false
    private lateinit var btnFavorite: TextView

    private data class Loaded(
        val question: Question,
        val script: LessonScript,
        val state: LessonState?,
        val favorite: Boolean,
        val recordMarked: Boolean
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        b = ActivityLessonPlayerBinding.inflate(layoutInflater)
        setContentView(b.root)
        setupBackNavigation()
        applyWideLayout()
        recordId = intent.getLongExtra(EXTRA_RECORD_ID, 0L)
        questionId = intent.getLongExtra(EXTRA_QUESTION_ID, 0L)
        answersAllowed = intent.getBooleanExtra(EXTRA_ALLOW_ANSWERS, false)
        sessionKey = if (recordId > 0) LessonSessions.record(recordId)
        else if (questionId > 0) LessonSessions.standalone(questionId) else ""
        if (sessionKey.isBlank() || (recordId <= 0 && questionId <= 0)) {
            finish(); return
        }
        b.titleBar.setTitle("单题讲解")
        b.titleBar.ensureMinimumTouchHeight()
        b.titleBar.onBack = { finish() }
        btnFavorite = b.titleBar.addTextAction("收藏") { toggleFavorite() }
        btnFavorite.minHeight = dp(48)
        b.btnPrevious.setOnClickListener { move(-1) }
        b.btnNext.setOnClickListener { move(1) }
        b.btnContents.setOnClickListener { showContents() }
        b.btnLayoutMode.setOnClickListener { cycleLayoutMode() }
        b.tvStepPosition.setOnClickListener { showContents() }
        b.progressLessonHit.setOnClickListener { showContents() }
        b.btnBookmark.setOnClickListener { toggleBookmark() }
        b.btnInk.setOnClickListener { setAnnotating(true) }
        b.lessonInkBar.btnInkClose.setOnClickListener { setAnnotating(false) }
        b.lessonInkBar.btnInkHighlighter.visibility = View.VISIBLE
        b.lessonInkBar.btnInkPen.setOnClickListener {
            showLessonInk()
            b.lessonInkOverlay.setHighlighter(false)
            b.lessonInkOverlay.setEraser(false); updateInkTools(false)
        }
        b.lessonInkBar.btnInkHighlighter.setOnClickListener {
            showLessonInk()
            b.lessonInkOverlay.setHighlighter(true); updateInkTools(false)
        }
        b.lessonInkBar.btnInkEraser.setOnClickListener {
            showLessonInk()
            b.lessonInkOverlay.setHighlighter(false)
            b.lessonInkOverlay.setEraser(true); updateInkTools(true)
        }
        b.lessonInkBar.btnInkUndo.setOnClickListener { b.lessonInkOverlay.undo() }
        b.lessonInkBar.btnInkRedo.setOnClickListener { b.lessonInkOverlay.redo() }
        b.lessonInkBar.btnInkClear.setOnClickListener { confirmClearInk() }
        b.lessonInkBar.btnInkShade.setImageResource(R.drawable.ic_ink_visibility)
        b.lessonInkBar.btnInkShade.setOnClickListener {
            b.lessonInkOverlay.inkVisible = !b.lessonInkOverlay.inkVisible
            updateInkTools(b.lessonInkBar.btnInkEraser.alpha == 1f)
        }
        b.lessonInkOverlay.onChanged = {
            persistInk()
            updateInkTools(b.lessonInkBar.btnInkEraser.alpha == 1f)
        }
        load()
    }

    private fun load() {
        scope.launch {
            val loaded = withContext(dbDispatcher) {
                val db = QBankDb.get(this@LessonPlayerActivity)
                // record 会话只信任该次考试记录中的题目快照，禁止用任意同 id 题目替代。
                val record = if (recordId > 0) db.getRecord(recordId) else null
                val ongoingRevealed = intent.getBooleanExtra(EXTRA_ONGOING_RECORD_ANSWERS_ALLOWED, false)
                val revealedQuestionId = intent.getLongExtra(EXTRA_ONGOING_RECORD_REVEALED_QID, 0L)
                val q = if (recordId > 0) {
                    val recordAllowsAnswers = record?.status == "done" ||
                        (record?.status == "ongoing" && answersAllowed && ongoingRevealed &&
                            revealedQuestionId == questionId)
                    if (record == null || !recordAllowsAnswers) null
                    else record.results.firstOrNull { it.question.id == questionId }?.question
                } else {
                    if (answersAllowed) db.getQuestion(questionId) else null
                }
                q?.let { question ->
                    val saved = db.getLessonScript(question.id)
                    val state = db.getLessonState(sessionKey, question.id)
                    val marked = record?.marked?.contains(question.id) == true
                    Loaded(
                        question, saved ?: LessonScripts.defaultOutline(question), state,
                        db.isFavorite(question.id), marked
                    )
                }
            }
            if (loaded == null) {
                Toast.makeText(this@LessonPlayerActivity, "题目或讲解不存在", Toast.LENGTH_SHORT).show()
                finish(); return@launch
            }
            if (!answersAllowed) {
                Toast.makeText(this@LessonPlayerActivity, "交卷后或进入题目解析后才能查看讲解与答案", Toast.LENGTH_LONG).show()
                finish(); return@launch
            }
            val (q, lesson, state, isFavorite, isMarked) = loaded
            question = q
            favorite = isFavorite
            recordMarked = isMarked
            questionId = q.id
            script = lesson
            contentVersion = LessonScripts.contentFingerprint(q)
            steps = lesson.visibleSteps()
            viewed = LinkedHashSet(state?.viewedStepIds?.filter { id -> steps.any { it.stepId == id } }.orEmpty())
            bookmarks = state?.bookmarks?.toMutableList() ?: mutableListOf()
            val modeParts = state?.scriptMode.orEmpty().split('|')
            catalogFilter = modeParts.firstOrNull()?.takeIf {
                it == FILTER_KEY_POINTS || it == FILTER_BOOKMARKS
            } ?: FILTER_ALL
            scriptDisplay = modeParts.firstOrNull { it.startsWith("script=") }
                ?.removePrefix("script=")?.takeIf { it == SCRIPT_KEY_POINTS || it == SCRIPT_HIDDEN }
                ?: SCRIPT_FULL
            layoutMode = modeParts.firstOrNull { it.startsWith("view=") }
                ?.removePrefix("view=")
                ?.takeIf { it == VIEW_ORIGINAL || it == VIEW_SCRIPT } ?: VIEW_FOCUS
            if (!isWide()) layoutMode = VIEW_FOCUS
            originalPaneQuestionId = 0L
            restoredCurrentStepId = state?.currentStepId
            val restored = restoredCurrentStepId?.let { id -> steps.indexOfFirst { it.stepId == id } } ?: -1
            currentIndex = restored.coerceAtLeast(0).coerceAtMost((steps.size - 1).coerceAtLeast(0))
            if (restored >= 0) restoredCurrentStepId = null
            if (steps.isEmpty()) {
                Toast.makeText(this@LessonPlayerActivity, "脚本没有可见步骤，可在编辑页恢复默认", Toast.LENGTH_LONG).show()
            }
            renderStep(loadInk = true)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!isWide() && layoutMode != VIEW_FOCUS) {
            layoutMode = VIEW_FOCUS
            saveState()
        }
        applyWideLayout()
        currentStep()?.let { renderLayoutPanes(it) }
    }

    private fun currentStep(): LessonStep? = steps.getOrNull(currentIndex)

    private fun move(delta: Int) {
        val target = currentIndex + delta
        if (target !in steps.indices) return
        persistInk()
        currentIndex = target
        restoredCurrentStepId = null
        renderStep(loadInk = true)
    }

    private fun renderStep(loadInk: Boolean) {
        val q = question ?: return
        val step = currentStep()
        b.stepContainer.removeAllViews()
        if (step == null) {
            b.tvStepPosition.text = "0/0"
            b.btnPrevious.isEnabled = false
            b.btnNext.isEnabled = false
            b.lessonInkOverlay.load(null)
            return
        }
        loadingStep = true
        viewed.add(step.stepId)
        b.tvStepPosition.text = "${currentIndex + 1}/${steps.size} · ${step.title.ifBlank { typeLabel(step) }}"
        val visibleStepIds = steps.mapTo(HashSet()) { it.stepId }
        val viewedInCurrentSequence = viewed.count { it in visibleStepIds }
        b.tvViewed.text = "已看 $viewedInCurrentSequence/${steps.size}"
        b.progressLesson.progress = if (steps.isEmpty()) 0 else viewedInCurrentSequence * 100 / steps.size
        b.btnPrevious.isEnabled = currentIndex > 0
        b.btnPrevious.alpha = if (currentIndex > 0) 1f else 0.45f
        b.btnNext.text = if (currentIndex == steps.lastIndex) "完成" else "下一步"
        b.btnNext.setOnClickListener {
            if (currentIndex == steps.lastIndex) finish() else move(1)
        }
        val bookmark = bookmarks.firstOrNull { it.stepId == step.stepId }
        b.btnBookmark.text = if (bookmark != null) "★" else "☆"
        b.btnBookmark.contentDescription = if (bookmark != null) "编辑或移除书签" else "添加当前步骤书签"

        addText(step.title.ifBlank { typeLabel(step) }, 20f, R.color.fb_text_title, bold = true)
        btnFavorite.text = if (favorite) "已收藏" else "收藏"
        btnFavorite.contentDescription = if (favorite) "取消收藏本题" else "收藏本题"
        if (recordMarked) addTag("原记录已标记（只读）")
        if (step.isKeyPoint) addTag("重点")
        if (step.hidden) addTag("隐藏页不会在播放中出现")

        val body = when (step.type) {
            LessonStepType.STEM -> step.text.ifBlank { q.stem }
            LessonStepType.CONDITION -> step.text.ifBlank { q.material }
            LessonStepType.OPTION -> {
                val option = q.options.firstOrNull { it.key == step.optionKey }
                step.text.ifBlank { option?.text.orEmpty() }
            }
            LessonStepType.ANSWER -> if (step.showAnswer) step.text.ifBlank { q.answer } else ""
            LessonStepType.ANALYSIS -> buildString {
                if (step.showAnswer && q.answer.isNotBlank()) append("答案：").append(q.answer).append("\n\n")
                append(step.text.ifBlank { q.analysis })
            }
            LessonStepType.KEY_POINT -> step.text.ifBlank { q.keywords }
            LessonStepType.FREE -> step.text
        }
        if (body.isNotBlank()) {
            val content = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
            }
            b.stepContainer.addView(content)
            MaterialRenderer.renderStemRich(this, content, body, false, 1f)
        } else if (step.type == LessonStepType.ANSWER && !step.showAnswer) {
            addText("本步暂不显示答案，可在脚本编辑中开启。", 14f, R.color.fb_text_meta)
        }
        if (step.showMaterial && q.material.isNotBlank() && step.type != LessonStepType.CONDITION) {
            addSection("材料")
            val materialBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            b.stepContainer.addView(materialBox)
            MaterialRenderer.render(this, materialBox, q.material, false, 1f)
        }
        if (step.script.isNotBlank() && scriptDisplay != SCRIPT_HIDDEN &&
            (scriptDisplay != SCRIPT_KEY_POINTS || step.isKeyPoint)
        ) {
            addSection(if (scriptDisplay == SCRIPT_KEY_POINTS) "重点讲稿" else "人工讲解")
            addText(step.script, 16f, R.color.fb_text_body)
        }
        val invalid = step.optionKey.isNotBlank() && q.options.none { it.key == step.optionKey }
        if (invalid) addText("题目已变化：选项 ${step.optionKey} 不存在，请编辑脚本修正。", 13f, R.color.wrong)
        script?.contentVersion?.takeIf { it != contentVersion }?.let {
            addText("题目内容已更新；旧脚本仍可播放，请检查失效引用。", 13f, R.color.partial)
        }
        renderLayoutPanes(step)
        loadingStep = false
        if (loadInk) {
            inkLoadedFor = null
            loadInk(step)
        }
        saveState()
        b.scrollStep.scrollTo(0, 0)
    }

    private fun loadInk(step: LessonStep) {
        val q = question ?: return
        val generation = ++inkGeneration
        b.lessonInkOverlay.load(null)
        scope.launch {
            val saved = withContext(dbDispatcher) {
                // 备份恢复或测试清理可能在异步读取途中关闭数据库；此处失败只影响本步笔迹。
                runCatching {
                    QBankDb.get(this@LessonPlayerActivity)
                        .getLessonInk(sessionKey, q.id, step.stepId, LessonSessions.ANCHOR_STEP_CARD)
                }.getOrNull()
            }
            val sameVersion = saved?.contentVersion == contentVersion || saved?.contentVersion.isNullOrBlank()
            if (generation != inkGeneration || currentStep()?.stepId != step.stepId) return@launch
            b.lessonInkOverlay.load(if (sameVersion) saved?.strokesJson else null)
            updateInkTools(false)
            inkLoadedFor = step.stepId
            if (saved != null && !sameVersion) {
                Toast.makeText(this@LessonPlayerActivity, "题目内容已变化，旧笔迹暂不显示", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun persistInk() {
        val step = currentStep() ?: return
        val q = question ?: return
        if (loadingStep || inkLoadedFor != step.stepId) return
        val json = b.lessonInkOverlay.strokesJson()
        val version = contentVersion
        val sid = step.stepId
        val qid = q.id
        writeScope.launch {
            runCatching {
                QBankDb.get(this@LessonPlayerActivity).saveLessonInk(
                    com.lytree.qbank.data.model.LessonInk(
                        sessionKey, qid, sid, LessonSessions.ANCHOR_STEP_CARD,
                        version, json, System.currentTimeMillis()
                    )
                )
            }
        }
    }

    private fun saveState() {
        val qid = questionId.takeIf { it > 0 } ?: return
        // 当前 stepId 已因编辑删除而失效时保留原值，不能借自动保存改挂到第 0 步。
        val stepId = currentStep()?.stepId ?: restoredCurrentStepId.orEmpty()
        val state = LessonState(
            sessionKey = sessionKey, questionId = qid, currentStepId = stepId,
            viewedStepIds = viewed.toSet(), bookmarks = bookmarks,
            scriptMode = "$catalogFilter|script=$scriptDisplay|view=$layoutMode",
            updatedAt = System.currentTimeMillis()
        )
        writeScope.launch {
            runCatching { QBankDb.get(this@LessonPlayerActivity).saveLessonState(state) }
        }
    }

    private fun showContents() {
        val all = script?.visibleSteps().orEmpty()
        if (all.isEmpty()) return
        val filtered = when (catalogFilter) {
            FILTER_KEY_POINTS -> all.withIndex().filter { it.value.isKeyPoint }
            FILTER_BOOKMARKS -> all.withIndex().filter { (_, step) ->
                bookmarks.any { it.stepId == step.stepId }
            } // 目录由 all 生成，天然排除已删除 stepId 的孤立书签。
            else -> all.withIndex().toList()
        }
        val items = filtered.map { (index, step) ->
            val bookmark = bookmarks.firstOrNull { it.stepId == step.stepId }
            val mark = when {
                bookmark != null -> "★ ${bookmark.label.ifBlank { "书签" }} · "
                step.isKeyPoint -> "◆ 重点 · "
                else -> ""
            }
            val seen = if (step.stepId in viewed) "✓ " else ""
            "$seen${index + 1}/${all.size} $mark${step.title.ifBlank { typeLabel(step) }}"
        }.toTypedArray()
        val filterLabel = when (catalogFilter) {
            FILTER_ALL -> "只看重点"
            FILTER_KEY_POINTS -> "我的书签"
            else -> "全部步骤"
        }
        val content = layoutInflater.inflate(R.layout.dialog_lesson_catalog, null)
        val dialog = AlertDialog.Builder(this).setView(content).create()
        content.findViewById<TextView>(R.id.tvCatalogTitle).text = "步骤目录（${items.size}）"
        val list = content.findViewById<androidx.recyclerview.widget.RecyclerView>(R.id.rvCatalog)
        list.layoutParams.height = minOf(dp(360), dp((items.size.coerceAtLeast(1)) * 56 + 8))
        list.layoutManager = androidx.recyclerview.widget.LinearLayoutManager(this)
        list.adapter = object : androidx.recyclerview.widget.RecyclerView.Adapter<CatalogRowHolder>() {
            override fun getItemCount(): Int = items.size
            override fun onCreateViewHolder(parent: android.view.ViewGroup, viewType: Int): CatalogRowHolder {
                val row = layoutInflater.inflate(R.layout.item_lesson_catalog, parent, false)
                row.minimumHeight = dp(56)
                return CatalogRowHolder(row)
            }
            override fun onBindViewHolder(holder: CatalogRowHolder, position: Int) {
                holder.itemView.layoutParams = holder.itemView.layoutParams.apply {
                    height = android.view.ViewGroup.LayoutParams.WRAP_CONTENT
                    width = android.view.ViewGroup.LayoutParams.MATCH_PARENT
                }
                holder.itemView.minimumHeight = dp(56)
                (holder.itemView as TextView).text = items[position]
                holder.itemView.setOnClickListener {
                    val target = filtered.getOrNull(holder.bindingAdapterPosition) ?: return@setOnClickListener
                    dialog.dismiss()
                    persistInk()
                    currentIndex = target.index
                    restoredCurrentStepId = null
                    renderStep(loadInk = true)
                }
            }
        }
        content.findViewById<Button>(R.id.btnCatalogFilter).text = filterLabel
        content.findViewById<Button>(R.id.btnCatalogFilter).setOnClickListener {
            catalogFilter = when (catalogFilter) {
                FILTER_ALL -> FILTER_KEY_POINTS
                FILTER_KEY_POINTS -> FILTER_BOOKMARKS
                else -> FILTER_ALL
            }
            saveState()
            dialog.dismiss()
            showContents()
        }
        content.findViewById<Button>(R.id.btnCatalogScript).text = "讲稿：${scriptModeLabel()}"
        content.findViewById<Button>(R.id.btnCatalogScript).setOnClickListener {
            scriptDisplay = when (scriptDisplay) {
                SCRIPT_FULL -> SCRIPT_KEY_POINTS
                SCRIPT_KEY_POINTS -> SCRIPT_HIDDEN
                else -> SCRIPT_FULL
            }
            saveState()
            renderStep(loadInk = false)
            dialog.dismiss()
            showContents()
        }
        content.findViewById<Button>(R.id.btnCatalogClose).setOnClickListener { dialog.dismiss() }
        dialog.show()
        // 高度交给内容决定：平板若强制按屏高铺满，少步骤时会出现大片空白。
        val dialogWidth = minOf((resources.displayMetrics.widthPixels * 0.92f).toInt(), dp(560))
        dialog.window?.setLayout(
            dialogWidth,
            android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        )
    }

    private class CatalogRowHolder(itemView: View) :
        androidx.recyclerview.widget.RecyclerView.ViewHolder(itemView)

    private fun scriptModeLabel(): String = when (scriptDisplay) {
        SCRIPT_KEY_POINTS -> "仅重点"
        SCRIPT_HIDDEN -> "已隐藏"
        else -> "全文"
    }

    private fun toggleBookmark() {
        val step = currentStep() ?: return
        val existing = bookmarks.firstOrNull { it.stepId == step.stepId }
        if (existing != null) {
            FbDialog.list(
                context = this,
                title = "书签「${existing.label.ifBlank { step.title }}」",
                items = arrayOf("移除书签", "重命名"),
                cancelText = "取消",
                onPick = { which ->
                    when (which) {
                        0 -> {
                            bookmarks.removeAll { it.stepId == step.stepId }
                            renderStep(loadInk = false)
                            saveState()
                        }
                        1 -> askBookmarkName(step, existing.label)
                    }
                },
            )
        } else {
            askBookmarkName(step, step.title.ifBlank { typeLabel(step) })
        }
    }

    private fun askBookmarkName(step: LessonStep, initial: String) {
        FbDialog.input(
            context = this,
            title = "书签名称",
            initial = initial,
            multiline = false,
            okText = "保存",
            onOk = { raw ->
                val label = raw.trim()
                if (label.isEmpty()) return@input
                bookmarks.removeAll { it.stepId == step.stepId }
                bookmarks += LessonBookmark(step.stepId, label, System.currentTimeMillis())
                renderStep(loadInk = false)
                saveState()
            },
        )
    }

    private fun toggleFavorite() {
        val qid = question?.id ?: return
        val target = !favorite
        favorite = target
        btnFavorite.text = if (target) "已收藏" else "收藏"
        btnFavorite.contentDescription = if (target) "取消收藏本题" else "收藏本题"
        writeScope.launch {
            QBankDb.get(this@LessonPlayerActivity).setFavorite(qid, target)
            withContext(Dispatchers.Main) {
                if (!isFinishing && !isDestroyed) {
                    Toast.makeText(this@LessonPlayerActivity, if (target) "已收藏" else "已取消收藏", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun setAnnotating(enabled: Boolean) {
        annotating = enabled
        b.lessonInkOverlay.editMode = enabled
        b.lessonInkBar.root.visibility = if (enabled) View.VISIBLE else View.GONE
        b.btnInk.visibility = if (enabled) View.GONE else View.VISIBLE
        b.bottomBar.visibility = if (enabled) View.GONE else View.VISIBLE
        updateInkTools(false)
    }

    private fun showLessonInk() {
        if (!b.lessonInkOverlay.inkVisible) {
            b.lessonInkOverlay.inkVisible = true
        }
    }

    private fun updateInkTools(eraser: Boolean) {
        b.lessonInkBar.btnInkPen.alpha = if (!eraser) 1f else 0.45f
        b.lessonInkBar.btnInkEraser.alpha = if (eraser) 1f else 0.45f
        b.lessonInkBar.btnInkUndo.isEnabled = b.lessonInkOverlay.canUndo()
        b.lessonInkBar.btnInkUndo.alpha = if (b.lessonInkOverlay.canUndo()) 1f else 0.35f
        b.lessonInkBar.btnInkRedo.isEnabled = b.lessonInkOverlay.canRedo()
        b.lessonInkBar.btnInkRedo.alpha = if (b.lessonInkOverlay.canRedo()) 1f else 0.35f
        val visible = b.lessonInkOverlay.inkVisible
        b.lessonInkBar.btnInkShade.alpha = if (visible) 1f else 0.45f
        b.lessonInkBar.btnInkShade.contentDescription = getText(
            if (visible) R.string.action_hide_lesson_ink else R.string.action_show_lesson_ink
        )
    }

    private fun confirmClearInk() {
        FbDialog.confirm(
            context = this,
            title = "清除当前步骤的全部笔迹？",
            message = "只清除当前步骤；其他步骤笔迹不受影响。",
            okText = "清除",
            cancelText = "取消",
            destructive = true,
            onOk = { b.lessonInkOverlay.clear() },
        )
    }

    private fun addText(text: String, sizeSp: Float, colorRes: Int, bold: Boolean = false) {
        addTextTo(b.stepContainer, text, sizeSp, colorRes, bold)
    }

    private fun addTextTo(
        container: LinearLayout,
        text: String,
        sizeSp: Float,
        colorRes: Int,
        bold: Boolean = false
    ) {
        if (!bold && MathRenderer.containsFormula(text)) {
            container.addView(
                MathRenderer.buildParagraph(this, text, false, sizeSp, 6f)
            )
            return
        }
        val tv = TextView(this).apply {
            this.text = InlineMarkdown.render(this@LessonPlayerActivity, text)
            textSize = sizeSp
            setTextColor(ContextCompat.getColor(this@LessonPlayerActivity, colorRes))
            setLineSpacing(0f, 1.3f)
            setPadding(0, dp(6), 0, dp(6))
            if (bold) paint.isFakeBoldText = true
        }
        container.addView(tv)
    }

    private fun addSection(text: String) {
        addText(text, 14f, R.color.fb_primary, bold = true)
    }

    private fun addTag(text: String) {
        val tv = TextView(this).apply {
            this.text = text
            textSize = 12f
            setTextColor(ContextCompat.getColor(this@LessonPlayerActivity, R.color.fb_text_meta))
            gravity = Gravity.CENTER_VERTICAL
            minHeight = dp(32)
        }
        b.stepContainer.addView(tv)
    }

    private fun typeLabel(step: LessonStep): String = when (step.type) {
        LessonStepType.STEM -> "题目"
        LessonStepType.CONDITION -> "材料/条件"
        LessonStepType.OPTION -> "选项 ${step.optionKey}"
        LessonStepType.ANSWER -> "答案"
        LessonStepType.ANALYSIS -> "解析"
        LessonStepType.KEY_POINT -> "重点"
        LessonStepType.FREE -> "讲解页"
    }

    /**
     * 平板/横屏三档版式：专注（单列居中）、原文（左原文右讲解）、提词（左讲解右讲稿）。
     * 手机宽度不足时固定专注，不增加多余入口。
     */
    private fun renderLayoutPanes(step: LessonStep) {
        if (!isWide()) {
            b.btnLayoutMode.visibility = View.GONE
            b.paneOriginal.visibility = View.GONE
            b.paneScript.visibility = View.GONE
            b.paneDivider.visibility = View.GONE
            applyStepPadding()
            return
        }
        b.btnLayoutMode.visibility = View.VISIBLE
        val label = when (layoutMode) {
            VIEW_ORIGINAL -> "原文"
            VIEW_SCRIPT -> "提词"
            else -> "专注"
        }
        b.btnLayoutMode.text = label
        b.btnLayoutMode.contentDescription = "切换讲解版式，当前$label"
        b.paneOriginal.visibility = if (layoutMode == VIEW_ORIGINAL) View.VISIBLE else View.GONE
        b.paneScript.visibility = if (layoutMode == VIEW_SCRIPT) View.VISIBLE else View.GONE
        b.paneDivider.visibility = if (layoutMode == VIEW_FOCUS) View.GONE else View.VISIBLE
        when (layoutMode) {
            VIEW_ORIGINAL -> fillOriginalPane()
            VIEW_SCRIPT -> fillScriptPane(step)
        }
        applyStepPadding()
    }

    /** 原文栏只放材料、题干和选项，不泄露答案。 */
    private fun fillOriginalPane() {
        val q = question ?: return
        if (originalPaneQuestionId == q.id) return
        b.originalContainer.removeAllViews()
        if (q.material.isNotBlank()) {
            addTextTo(b.originalContainer, "材料", 14f, R.color.fb_primary, bold = true)
            val materialBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            b.originalContainer.addView(materialBox)
            MaterialRenderer.render(this, materialBox, q.material, false, 1f)
        }
        addTextTo(b.originalContainer, "题干", 14f, R.color.fb_primary, bold = true)
        val stemBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        b.originalContainer.addView(stemBox)
        MaterialRenderer.renderStemRich(this, stemBox, q.stem, false, 1f)
        if (q.type.hasOptions && q.options.isNotEmpty()) {
            addTextTo(b.originalContainer, "选项", 14f, R.color.fb_primary, bold = true)
            q.options.forEach { option ->
                addTextTo(b.originalContainer, "${option.key}. ${option.text}", 15f, R.color.fb_text_body)
            }
        }
        originalPaneQuestionId = q.id
        b.originalScroll.scrollTo(0, 0)
    }

    /** 提词栏显示当前步讲稿，并预览下一步标题/讲稿，减少低头翻目录。 */
    private fun fillScriptPane(step: LessonStep) {
        b.scriptContainer.removeAllViews()
        addTextTo(
            b.scriptContainer,
            step.title.ifBlank { typeLabel(step) },
            18f, R.color.fb_text_title, bold = true
        )
        if (step.isKeyPoint) {
            addTextTo(b.scriptContainer, "◆ 重点步骤", 13f, R.color.fb_primary, bold = true)
        }
        when {
            scriptDisplay == SCRIPT_HIDDEN ->
                addTextTo(b.scriptContainer, "讲稿已隐藏，可在目录中切换为“全文”。", 16f, R.color.fb_text_meta)
            step.script.isBlank() ->
                addTextTo(b.scriptContainer, "本步没有单独讲稿。", 16f, R.color.fb_text_meta)
            scriptDisplay == SCRIPT_KEY_POINTS && !step.isKeyPoint ->
                addTextTo(b.scriptContainer, "本步不是重点，讲稿已隐藏。", 16f, R.color.fb_text_meta)
            else -> addTextTo(b.scriptContainer, step.script, 20f, R.color.fb_text_body)
        }
        val next = steps.getOrNull(currentIndex + 1) ?: return
        addTextTo(
            b.scriptContainer,
            "下一步 · ${next.title.ifBlank { typeLabel(next) }}",
            14f, R.color.fb_primary, bold = true
        )
        if (scriptDisplay != SCRIPT_HIDDEN && next.script.isNotBlank()) {
            addTextTo(b.scriptContainer, next.script, 16f, R.color.fb_text_meta)
        }
        b.scriptScroll.scrollTo(0, 0)
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    /** 平板/横屏提供“专注 / 原文 / 提词”三种讲解版式；手机隐藏入口。 */
    private fun applyWideLayout() {
        b.btnLayoutMode.visibility = if (isWide()) View.VISIBLE else View.GONE
        // 320dp 极窄屏放不下“已看 1/4”，进度可在目录中查看，避免挤成两行。
        b.tvViewed.visibility =
            if (resources.configuration.screenWidthDp < 360) View.GONE else View.VISIBLE
        applyStepPadding()
    }

    private fun isWide(): Boolean = resources.configuration.screenWidthDp >= 600

    private fun applyStepPadding() {
        if (!isWide()) return
        val side = if (layoutMode == VIEW_FOCUS) {
            ((resources.displayMetrics.widthPixels - dp(720)) / 2).coerceAtLeast(dp(24))
        } else {
            dp(12)
        }
        b.stepContainer.setPaddingRelative(side, dp(14), side, dp(24))
    }

    private fun cycleLayoutMode() {
        persistInk()
        layoutMode = when (layoutMode) {
            VIEW_FOCUS -> VIEW_ORIGINAL
            VIEW_ORIGINAL -> VIEW_SCRIPT
            else -> VIEW_FOCUS
        }
        saveState()
        renderStep(loadInk = false)
    }

    /** 返回键：正在批注就先退出批注，否则交回系统结束本页（不再重写已废弃的 onBackPressed） */
    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (annotating) {
                    setAnnotating(false)
                    return
                }
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        })
    }

    override fun onPause() {
        persistInk()
        saveState()
        super.onPause()
    }

    override fun onDestroy() {
        scope.cancel()
        // 不取消 writeScope：onPause 排队的最后一次进度/笔迹仍需落库；它是进程内单例工作队列。
        super.onDestroy()
    }

    companion object {
        const val EXTRA_RECORD_ID = "lesson_record_id"
        const val EXTRA_QUESTION_ID = "lesson_question_id"
        const val EXTRA_ALLOW_ANSWERS = "lesson_allow_answers"
        /** 仅调用方确认该题在未交卷练习/背题中已经揭示答案时传入；不能用于整卷考试绕过隐藏。 */
        const val EXTRA_ONGOING_RECORD_ANSWERS_ALLOWED = "lesson_ongoing_revealed"
        /** 未交卷记录中唯一已由调用方揭示答案的题目，防止一个授权作用于整份记录。 */
        const val EXTRA_ONGOING_RECORD_REVEALED_QID = "lesson_ongoing_revealed_qid"
        private const val FILTER_ALL = "all"
        private const val FILTER_KEY_POINTS = "keypoints"
        private const val FILTER_BOOKMARKS = "bookmarks"
        private const val SCRIPT_FULL = "full"
        private const val SCRIPT_KEY_POINTS = "keypoints"
        private const val SCRIPT_HIDDEN = "hidden"
        private const val VIEW_FOCUS = "focus"
        private const val VIEW_ORIGINAL = "original"
        private const val VIEW_SCRIPT = "script"

        fun intent(
            context: Context, questionId: Long, recordId: Long = 0L,
            allowAnswers: Boolean = false,
            ongoingRecordAnswersAllowed: Boolean = false,
            revealedQuestionId: Long = 0L
        ): Intent =
            Intent(context, LessonPlayerActivity::class.java)
                .putExtra(EXTRA_QUESTION_ID, questionId)
                .putExtra(EXTRA_RECORD_ID, recordId)
                .putExtra(EXTRA_ALLOW_ANSWERS, allowAnswers)
                .putExtra(EXTRA_ONGOING_RECORD_ANSWERS_ALLOWED, ongoingRecordAnswersAllowed)
                .putExtra(EXTRA_ONGOING_RECORD_REVEALED_QID, revealedQuestionId)
    }
}
