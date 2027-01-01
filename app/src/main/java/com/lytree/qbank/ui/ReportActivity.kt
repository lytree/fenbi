package com.lytree.qbank.ui

import com.lytree.qbank.ui.exam.AnswerImportUi
import com.lytree.qbank.ui.layout.ScreenAdapt
import com.lytree.qbank.ui.record.reportWrongIndices
import com.lytree.qbank.ui.widget.FbDialog

import android.content.Intent
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.export.AttemptPackageExport
import com.lytree.qbank.data.export.AttemptPackageSaver
import com.lytree.qbank.data.export.RecordExport
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.databinding.ActivityReportBinding
import com.lytree.qbank.databinding.ItemReportNumBinding
import com.lytree.qbank.engine.GradingWorkspace
import com.lytree.qbank.ui.record.RecordAdapter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/**
 * 成绩报告（版式复刻粉笔练习报告，docs/fenbi-ui/README.md §2）：
 * 卡1「考试情况」= 四宫格（一共/答对/答错/总用时）+ 知识点行；卡2「答题卡」= 全卷对错一览；
 * 底部固定双按钮进解析。品牌色沿用本站主紫，其余尺寸间距按复刻资料来。
 *
 * 这里不再直接铺「逐题解析」那一长串卡片——一屏先给整卷的答题对错（答对绿、答错红），
 * 想深看再选：点某个题号 = 单题解析（可上下翻），「错题解析」只翻没答对的题，
 * 「全部解析」用同一个解析页翻整卷——两个入口只是「翻哪些题」不同，版式完全一致。
 *
 * 试卷常常是先导入、答案后补，所以这里也是补答案的主入口：
 * 导入答案后会按记录里的作答「重判」，不需要重做一遍。
 */
class ReportActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_RECORD_ID = "record_id"
        private const val FILTER_ALL = 0
        private const val FILTER_WRONG = 1
        private const val FILTER_PENDING = 2
        private const val FILTER_FAVORITE = 3
        private const val FILTER_MARKED = 4
    }

    private lateinit var binding: ActivityReportBinding
    private lateinit var db: QBankDb
    private var recordId = 0L

    /** 全库收藏的题：题号格子下方那颗小点用它点亮（收藏表是全局的，与答题卡同一口径） */
    private var favoriteIds: Set<Long> = emptySet()
    private var overviewFilter = FILTER_ALL
    private var questionTimes: Map<Long, Int> = emptyMap()

    private data class Loaded(
        val record: ExamRecord,
        val favorites: Set<Long>,
        val times: Map<Long, Int>,
        val contentChanged: Boolean,
    )

    /**
     * 进解析页。解析页里能收藏题（写进全局表），回来要按库重画题号格子下方的收藏点——
     * 所以走带结果码的启动，收过才重建，没动过就直接回来不闪一下。
     * （解析页里的「标记」只是临时记号，不写库，本页格子上那些橙点还是交卷时留的。）
     */
    private val reviewLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) recreate()
    }

    private val gradingLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) recreate()
    }

    /** 补答案 / 补解析：选文件 → 匹配 → 写库 → 重判本记录（0.5.x 起的入口，报告页始终保留） */
    private val answerPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) importAnswers(uri)
    }

    /** attempt-package/v1：选择保存位置后直接写 JSON，不上传。 */
    private var pendingPackageJson: String? = null
    private val createPackageDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        val text = pendingPackageJson
        pendingPackageJson = null
        if (uri != null && text != null) writePackageToUri(uri, text)
    }

    /** 补录答案：逐题手填（不用答案文件），回来后重建页面显示新成绩 */
    private val fillAnswerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) recreate()
    }

    /**
     * 补答案 / 补解析只有两种方式，不用先想清楚手里的文件是答案还是解析：
     * - **逐题补录**：不用准备文件，进补录页把答案填进去（最省事）；
     * - **导入文件**：选一个 Excel，App 自动识别是答案（`题号,答案`）还是解析
     *   （`题号,解析`——只更新解析、不动答案），确认弹窗里会写明。
     */
    private fun pickAnswerEntry(record: ExamRecord) {
        FbDialog.list(
            context = this,
            title = getString(R.string.action_answer_fix),
            items = arrayOf(
                getString(R.string.answer_fix_manual),
                getString(R.string.answer_fix_file)
            ),
            onPick = { which ->
                if (which == 0) openAnswerEntry(record) else launchAnswerPicker()
            }
        )
    }

    /** 逐题补录答案页：保存后本页会按记录里的作答重判并重建 */
    private fun openAnswerEntry(record: ExamRecord) {
        fillAnswerLauncher.launch(
            Intent(this, AnswerEntryActivity::class.java).apply {
                putExtra(AnswerEntryActivity.EXTRA_PAPER_ID, record.paperId)
                putExtra(AnswerEntryActivity.EXTRA_RECORD_ID, record.id)
            }
        )
    }

    private fun launchAnswerPicker() {
        try {
            answerPicker.launch(AnswerImportUi.MIME)
        } catch (_: Exception) {
            answerPicker.launch(arrayOf("*/*"))
        }
    }

    private fun importAnswers(uri: Uri) {
        // 读记录 + 读卷都是库操作：整段放后台，回到主线程再更新界面
        lifecycleScope.launch {
            val questions = withContext(Dispatchers.IO) {
                val record = db.getRecord(recordId) ?: return@withContext null
                // 优先按试卷当前题目匹配（答案可能刚被别的入口改过），试卷没了才退回记录里的快照
                db.getPaperOrGroup(record.paperId)?.questions ?: record.results.map { it.question }
            } ?: return@launch
            if (isFinishing || isDestroyed) return@launch
            AnswerImportUi.handle(this@ReportActivity, db, questions, uri) {
                // 答案已更新 → 按这条记录里的作答重判，然后整页重建数据显示对比结果
                db.rejudgeRecord(recordId)
                recreate()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 手机锁竖屏 / 平板跟随旋转（方向锁是 Activity 级的，答题页锁了这里也要跟着锁）
        ScreenAdapt.applyOrientation(this)
        binding = ActivityReportBinding.inflate(layoutInflater)
        setContentView(binding.root)
        db = QBankDb.get(this)
        binding.titleBar.setTitle("练习报告")
        binding.titleBar.fitTitleBetweenActions()

        recordId = intent.getLongExtra(EXTRA_RECORD_ID, 0L)
        // 题干 / 答案 / 判定一次读完再装配报告；每题用时留给解析页自己读
        lifecycleScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                val record = db.getRecord(recordId) ?: return@withContext null
                // 收藏与每题用时一次读全，模块统计不在每行里查库。
                Loaded(
                    record = record,
                    favorites = db.listFavoriteIds(),
                    times = db.getQuestionTimes(recordId),
                    contentChanged = db.contentChangedSinceSession(recordId),
                )
            }
            if (isFinishing || isDestroyed) return@launch
            if (loaded == null) {
                finish(); return@launch
            }
            favoriteIds = loaded.favorites
            questionTimes = loaded.times
            renderReport(loaded.record)
            if (loaded.contentChanged) {
                Toast.makeText(
                    this@ReportActivity,
                    "原卷题目已更新，本报告仍按交卷时的答案和分值展示",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    /**
     * 导出这场记录（spec 10.3）：JSON 保留完整结构，CSV 按题一行方便表格查看。
     * 导出内容只看交卷时的记录与快照，不按当前原卷重判；文件落在 cache 里走系统分享。
     */
    private fun exportRecord() {
        FbDialog.list(
            context = this,
            title = "导出本次记录",
            items = arrayOf("导出 JSON", "导出 CSV", "结构化作答包 JSON（v1）"),
            message = "普通导出便于查看；作答包用于结构化交卷/评分。包含当前题库题干快照，不含密钥、令牌或图片 ZIP，且不会自动上传。",
        ) { which ->
            if (which == 2) {
                exportAttemptPackage()
                return@list
            }
            lifecycleScope.launch {
                val bundle = withContext(Dispatchers.IO) {
                    val record = db.getRecord(recordId) ?: return@withContext null
                    RecordExport.Bundle(
                        record = record,
                        header = db.sessionHeader(recordId),
                        items = db.listSessionItems(recordId),
                    )
                }
                if (bundle == null) {
                    Toast.makeText(this@ReportActivity, "记录已不存在，无法导出", Toast.LENGTH_SHORT).show()
                    return@launch
                }
                val exportedAt = System.currentTimeMillis()
                val base = RecordExport.fileBaseName(bundle.record, exportedAt)
                val isJson = which == 0
                val text = withContext(Dispatchers.IO) {
                    if (isJson) {
                        RecordExport.buildJson(bundle, exportedAt).toString(2)
                    } else {
                        RecordExport.buildCsv(bundle, exportedAt)
                    }
                }
                val file = withContext(Dispatchers.IO) {
                    val dir = java.io.File(cacheDir, "exports").apply { mkdirs() }
                    java.io.File(dir, if (isJson) "$base.json" else "$base.csv").apply {
                        writeText(text, Charsets.UTF_8)
                    }
                }
                shareExport(file, if (isJson) "application/json" else "text/csv")
            }
        }
    }

    private fun exportAttemptPackage() {
        lifecycleScope.launch {
            val exportedAt = System.currentTimeMillis()
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val bundle = AttemptPackageExport.fromDatabase(db, recordId)
                        ?: error("记录不存在")
                    val json = AttemptPackageExport.buildJson(bundle, exportedAt).toString(2)
                    val base = RecordExport.fileBaseName(bundle.record, exportedAt)
                    json to "$base.attempt-v1.json"
                }
            }
            result.onSuccess { (json, fileName) ->
                pendingPackageJson = json
                createPackageDocument.launch(fileName)
            }.onFailure {
                Toast.makeText(
                    this@ReportActivity,
                    "结构化作答包生成失败：${it.message ?: "没有可导出的题目"}",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    private fun writePackageToUri(uri: android.net.Uri, text: String) {
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                AttemptPackageSaver.write(contentResolver, uri, text).isSuccess
            }
            Toast.makeText(
                this@ReportActivity,
                if (ok) "结构化作答包已保存（未上传）" else "保存失败，请重新选择位置",
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    private fun shareExport(file: java.io.File, mime: String) {
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(intent, "导出记录"))
    }

    private var paceAction:android.widget.TextView?=null
    private fun attachPaceReport(record:ExamRecord) {
        paceAction?.visibility=android.view.View.GONE
        lifecycleScope.launch {
            val owner=com.lytree.qbank.data.db.StudyStore.currentOwner(this@ReportActivity)
            val data=withContext(Dispatchers.IO) {
                runCatching {
                    val gid=db.gidOf("record",record.id)?:record.gid
                    if(gid.isBlank())return@runCatching null
                    val store=com.lytree.qbank.data.db.PaceStore(db.readableDatabase)
                    val local=store.draft(owner.key,record.id)
                    val tombstone=store.resultDeleted(owner.key,gid)
                    if(tombstone||local?.error=="PARENT_DELETED")return@runCatching null to com.lytree.qbank.data.db.PaceStore.reportStatus(false,local,tombstone)
                    val remote=store.result(owner.key,gid)
                    val payload=remote?:local?.takeIf{record.isDone && (it.state!="synced"||db.syncState("study_recovery_cutover:"+owner.key)==null)}?.let{
                        com.lytree.qbank.engine.PaceExamCheckpointCodec.resultPayload(it.checkpoint.copy(finished=true,wasActive=false),gid)
                    }?:return@runCatching null
                    val byQuestion=record.results.associateBy{it.question.id}
                    val answers=db.listSessionItems(record.id).mapNotNull{item->
                        val a=byQuestion[item.questionId]?:return@mapNotNull null
                        val qgid=db.gidOf("question",item.questionId)?:a.question.gid
                        if(qgid.isBlank())return@mapNotNull null
                        com.lytree.qbank.engine.PaceLatestAnswer(item.position,qgid,a.userAnswer.isNotBlank(),
                            a.correct,a.partial,a.pending,a.pendingReview,a.answerRev)
                    }
                    val report=com.lytree.qbank.engine.PaceExamReportRules.build(payload,
                        com.lytree.qbank.engine.PaceReportParent(gid,answers=answers))?:return@runCatching null
                    report to com.lytree.qbank.data.db.PaceStore.reportStatus(remote!=null,local,false)
                }.getOrNull()
            }?:return@launch
            if(isFinishing||isDestroyed||owner!=com.lytree.qbank.data.db.StudyStore.currentOwner(this@ReportActivity))return@launch
            val (report,status)=data
            fun ms(value:Long?)=value?.let{"${it/1000.0} 秒"}?:"未知"
            fun positions(list:List<Int>)=if(list.isEmpty())"无" else list.joinToString(","){(it+1).toString()}
            val message=buildString {
                append(status)
                if(report!=null)append(" · 总活动 ${ms(report.activeMs)}，导航 ${ms(report.navigationMs)}\n")
                for(s in report?.sections.orEmpty()){
                    append("\n${s.name} · ${s.questionCount} 题\n预算 ${ms(s.budgetMs)}  实耗 ${ms(s.actualMs)}  余额 ${ms(s.remainingMs)}\n")
                    append("正确/达标：${positions(s.correctNormal)}\n正确/超时：${positions(s.correctOvertime)}\n")
                    append("错误/达标：${positions(s.wrongNormal)}\n错误/超时：${positions(s.wrongOvertime)}\n")
                    append("未答 ${positions(s.unanswered)}；待评 ${positions(s.pending)}；部分分 ${positions(s.partial)}；未知 ${positions(s.unknownTime+s.missingAnswer)}\n")
                }
            }
            val click={_:android.view.View -> android.app.AlertDialog.Builder(this@ReportActivity).setTitle("模块控时报告").setMessage(message).setPositiveButton("关闭",null).show();Unit}
            val existing=paceAction
            if(existing?.parent==null)paceAction=binding.titleBar.addTextAction("控时报告"){click(binding.titleBar)}
            else{existing.visibility=android.view.View.VISIBLE;existing.setOnClickListener(click)}
        }
    }
    private fun renderReport(record: ExamRecord) {
        attachPaceReport(record)
        val mixedTransfer=record.results.any{it.question.type.objective}
        val pureSubjective=record.results.isNotEmpty()&&record.results.all{it.question.type==com.lytree.qbank.data.model.QuestionType.SUBJECTIVE}
        if(record.isDone&&record.results.any{it.question.type==com.lytree.qbank.data.model.QuestionType.SUBJECTIVE}&&(mixedTransfer||pureSubjective)&&com.lytree.qbank.ui.record.PrivateMixedTransferActivity.enabled(this,mixedTransfer)){
            lifecycleScope.launch {
                val gid=withContext(Dispatchers.IO){db.gidOf("record",record.id)?:record.gid}
                if(gid.isNotBlank()&&com.lytree.qbank.ui.record.PrivateMixedTransferActivity.available(this@ReportActivity,true,mixedTransfer)&&!isDestroyed&&!isFinishing){
                    binding.titleBar.addTextAction(if(mixedTransfer)"签名卷" else "主观卷签名"){
                        startActivity(com.lytree.qbank.ui.record.PrivateMixedTransferActivity.intent(this@ReportActivity,gid,mixedTransfer))
                    }
                }
            }
        }
        lifecycleScope.launch {
            if(com.lytree.qbank.ui.paper.StudyExportHost.capability(this@ReportActivity) && !isDestroyed && !isFinishing){
                val gid=withContext(Dispatchers.IO){db.gidOf("record",recordId)}
                if(!gid.isNullOrBlank())binding.titleBar.addTextAction("学习导出"){
                    com.lytree.qbank.ui.paper.StudyExportHost.openRecord(this@ReportActivity,lifecycleScope,gid)
                }
            }
        }
        // 补答案仍是报告页的主入口：试卷先导入、答案后补，补完按记录里的作答重判，不用重做
        binding.titleBar.addTextAction(getString(R.string.action_answer_fix)) {
            pickAnswerEntry(record)
        }
        val pending = record.pendingCount
        val pendingReview = record.results.count(GradingWorkspace::needsReview)
        val confirmed = record.results.count {
            it.reviewStatus == com.lytree.qbank.data.model.ReviewStatus.CONFIRMED.code
        }
        val snapshotMissing = !record.hasQuestionSnapshot && record.contentFingerprint.isBlank()
        val gradable = com.lytree.qbank.engine.GradingWorkspace.gradable(record)
        if (gradable.isNotEmpty()) {
            binding.titleBar.addTextAction(if (pendingReview > 0) "去评分" else "评分记录") {
                gradingLauncher.launch(GradingActivity.intent(this, record.id, pendingOnly = pendingReview > 0))
            }
        }
        binding.tvPendingHint.visibility =
            if (pending > 0 || pendingReview > 0 || snapshotMissing) View.VISIBLE else View.GONE
        when {
            pending > 0 -> {
                binding.tvPendingHint.text = getString(R.string.pending_answer_report_hint, pending) +
                    if (pendingReview > 0) "；$pendingReview 题待人工评分" else ""
                binding.tvPendingHint.setOnClickListener(null)
            }
            pendingReview > 0 -> {
                binding.tvPendingHint.text = "$pendingReview 题待人工评分；点此进入评分。当前总分仅为暂计，主观题确认后生成最终成绩"
                binding.tvPendingHint.setOnClickListener {
                    gradingLauncher.launch(GradingActivity.intent(this, record.id, pendingOnly = true))
                }
            }
            snapshotMissing -> {
                binding.tvPendingHint.text = "这份旧记录未保存交卷时题干快照；报告与解析使用当前题库，题目或答案更新后请结合原作答核对。"
                binding.tvPendingHint.setOnClickListener(null)
            }
            confirmed > 0 -> {
                binding.tvPendingHint.text = "$confirmed 题已确认评分；评语与最终分见逐题解析。"
                binding.tvPendingHint.setOnClickListener(null)
            }
            else -> binding.tvPendingHint.setOnClickListener(null)
        }

        // 四宫格（复刻粉笔「考试情况」）：值上色——答对绿 / 答错红 / 用时主紫
        binding.tvStatTotal.text = metric("一共", "${record.results.size}", R.color.fb_text_title)
        binding.tvStatRight.text = metric("答对", "${record.correctCount}", R.color.fb_success)
        // 答错只统计「答了但没对」，未作答不算答错；待补答案的题本来就不判分
        val wrong = reportWrongIndices(record).size
        binding.tvStatWrong.text = metric("答错", "$wrong", R.color.fb_danger)
        binding.tvStatBlank.text = metric("未答", (record.totalCount - record.answeredCount).coerceAtLeast(0).toString(), R.color.fb_text_meta)
        binding.scoreArc.bind(record)
        binding.tvReportMeta.text = buildString {
            append("练习类型：").append(record.displayTitle)
            if (record.submittedAt > 0L) {
                append("\n交卷时间：").append(java.text.DateFormat.getDateTimeInstance().format(java.util.Date(record.submittedAt)))
            }
            if (record.partialCount > 0) append("\n部分得分：").append(record.partialCount).append(" 题（含于答错）")
        }
        binding.tvStatTime.text =
            metric("总用时", RecordAdapter.fmtDuration(record.durationSec), R.color.fb_primary)
        setupKnowledge(record, pending)

        setupSubjectStats(record)
        setupRetryWrong(record)
        setupOverview(record)

        // 错题解析：只在本次「答了但没全对」的题里翻，口径与上面「答错」统计、错题重练一致；
        // 未作答与待补答案不算错题，想看得去点对应的题号
        binding.btnStepAnalysis.setOnClickListener {
            val wrongIdx = reportWrongIndices(record)
            if (wrongIdx.isEmpty()) {
                Toast.makeText(this, R.string.report_retry_empty, Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            openReview(record, wrongIdx, 0)
        }
        // 全部解析：与错题解析同一个解析页，只是要翻的题给整卷（含未作答 / 待补答案）
        binding.btnAllAnalysis.setOnClickListener {
            openReview(record, record.results.indices.toList(), 0)
        }
    }

    /**
     * 卡1 知识点行（复刻粉笔「资料分析 + 灰描述」）：主科目取整卷出现最多的科目，
     * 退回知识点，再退回「全卷」；灰描述给满分 / 题数 / 正确率摘要，待补答案时补一句。
     */
    private fun setupKnowledge(record: ExamRecord, pending: Int) {
        val name = record.results
            .map { it.question.subject.ifBlank { it.question.knowledge } }
            .filter { it.isNotBlank() }
            .groupingBy { it }
            .eachCount()
            .maxByOrNull { it.value }
            ?.key
        binding.tvKnowledgeName.text = buildString {
            if (record.preset.isNotBlank()) {
                append(com.lytree.qbank.engine.SessionPreset.parse(record.preset).label)
                if (record.sourceType.isNotBlank()) {
                    append(" · ")
                    append(com.lytree.qbank.engine.SessionSourceType.parse(record.sourceType).label)
                }
                append(" · ")
            }
            append(name ?: "全卷")
        }
        val rate = if (record.answeredCount > 0) record.correctCount * 100 / record.answeredCount else 0
        val confirmed = record.results.count {
            it.reviewStatus == com.lytree.qbank.data.model.ReviewStatus.CONFIRMED.code
        }
        val score = com.lytree.qbank.engine.ScoreBreakdown.from(record)
        binding.tvKnowledgeDesc.text = buildString {
            if (score.pendingReviewCount > 0) {
                append("暂计 ${trim(score.provisionalTotal)} 分")
            } else {
                append("得分 ${trim(record.score)} 分")
            }
            append(" / 满分 ${trim(record.fullScore)} 分 · 共 ${record.results.size} 题 · 正确率 $rate%")
            append("\n客观 ${trim(score.objectiveEarned)} 分 · 已确认主观 ${trim(score.subjectiveConfirmedEarned)} 分")
            if (pending > 0) append(" · $pending 题待补答案")
            if (score.pendingReviewCount > 0) append(" · ${score.pendingReviewCount} 题待评分")
            if (confirmed > 0) append(" · $confirmed 题已确认")
            record.gradingSource.takeIf { it.isNotBlank() }?.let { append(" · 来源 $it") }
        }
    }

    /**
     * 全部题目：答题卡式网格，一格一题。
     * 答对绿、答错红、未作答灰、部分得分橙、待补答案浅橙，整卷错在哪一眼就能扫出来。
     */
    private fun setupOverview(record: ExamRecord) {
        setupLegend(record)

        // 格子 42dp（32dp 圆 + 两侧 5dp，复刻粉笔报告页小格），按屏宽扣掉页面与卡片内边距后算列数
        val cellDp = (resources.getDimension(R.dimen.fb_report_num_size)
                + resources.getDimension(R.dimen.fb_report_num_pad) * 2) / resources.displayMetrics.density
        val padDp = (resources.getDimension(R.dimen.fb_page_pad) * 2
                + resources.getDimension(R.dimen.fb_card_pad) * 2) / resources.displayMetrics.density
        val usableDp = resources.configuration.screenWidthDp - padDp
        val columns = (usableDp / cellDp).toInt().coerceIn(5, 12)

        binding.grid.layoutManager = GridLayoutManager(this, columns)
        binding.grid.itemAnimator = null
        renderOverviewGrid(record)

        binding.tvSheetTitle.setOnClickListener { showOverviewFilter(record) }
        updateOverviewHint(record)
    }

    private fun updateOverviewHint(record: ExamRecord) {
        binding.tvSheetTitle.contentDescription = "答题卡筛选：当前${filterLabel()}"
        // 提示条保留待评快捷入口；筛选状态与数量另行显示，不改变成绩统计分母。
        val pendingReview = record.results.count(GradingWorkspace::needsReview)
        binding.tvOverviewHint.text = buildString {
            if (overviewFilter != FILTER_ALL) {
                append("当前筛选：${filterLabel()}，仅影响下方题格与解析范围；点“答题卡”可切换。")
            } else if (pendingReview > 0) {
                append("$pendingReview 题待评分，点此逐题评分")
            } else if (record.marked.isNotEmpty()) {
                append(getString(R.string.report_overview_hint_marked, record.marked.size))
            } else {
                append(getString(R.string.report_overview_hint))
            }
        }
        binding.tvOverviewHint.setOnClickListener {
            if (overviewFilter != FILTER_ALL) {
                showOverviewFilter(record)
            } else if (pendingReview > 0) {
                gradingLauncher.launch(GradingActivity.intent(this, record.id, pendingOnly = true))
            } else {
                showOverviewFilter(record)
            }
        }
    }

    private fun renderOverviewGrid(record: ExamRecord) {
        val indices = filteredIndices(record)
        val results = indices.map { record.results[it] }
        binding.grid.adapter = ReportGridAdapter(results, record.marked, favoriteIds, indices) { gridPosition ->
            val result = results[gridPosition]
            if (result.pendingReview) {
                val pending = GradingWorkspace.pendingOnly(record)
                val gradingIndex = pending.indexOfFirst { it.question.id == result.question.id }
                gradingLauncher.launch(GradingActivity.intent(this, record.id, gradingIndex.coerceAtLeast(0), true))
            } else {
                // numbers 传原卷下标用于显示题号；start 是筛选列表内的位置。
                openReview(record, indices, gridPosition)
            }
        }
    }

    private fun filteredIndices(record: ExamRecord): List<Int> =
        com.lytree.qbank.engine.ReportQuestionFilter.indices(record, overviewFilter, favoriteIds)

    private fun showOverviewFilter(record: ExamRecord) {
        val labels = arrayOf(
            "全部题目", "只看错题", "只看待评", "只看收藏", "只看标记"
        )
        val values = intArrayOf(FILTER_ALL, FILTER_WRONG, FILTER_PENDING, FILTER_FAVORITE, FILTER_MARKED)
        val checked = values.indexOf(overviewFilter).coerceAtLeast(0)
        FbDialog.list(
            context = this,
            title = "答题卡筛选（不改变成绩统计）",
            items = labels.mapIndexed { index, label ->
                if (index == checked) "✓ $label" else label
            }.toTypedArray(),
            cancelText = "关闭",
            onPick = { which ->
                overviewFilter = values[which]
                renderOverviewGrid(record)
                updateOverviewHint(record)
                if (overviewFilter != FILTER_ALL && filteredIndices(record).isEmpty()) {
                    Toast.makeText(this, "该筛选下没有题目", Toast.LENGTH_SHORT).show()
                }
            },
        )
    }

    private fun filterLabel(): String = when (overviewFilter) {
        FILTER_WRONG -> "错题"
        FILTER_PENDING -> "待评"
        FILTER_FAVORITE -> "收藏"
        FILTER_MARKED -> "标记"
        else -> "全部"
    }

    /**
     * 进解析页。版式与答题页完全相同（[QuestionReviewActivity]），
     * [numbers] 是要翻的题（原卷下标）：点题号给整卷，错题解析只给错题。
     * 解析页里收了题会带回结果码，那时本页重画（收藏是全局表，格子的收藏点跟着亮）。
     */
    private fun openReview(record: ExamRecord, numbers: List<Int>, start: Int) {
        reviewLauncher.launch(
            Intent(this, QuestionReviewActivity::class.java).apply {
                putExtra(QuestionReviewActivity.EXTRA_RECORD_ID, record.id)
                putExtra(QuestionReviewActivity.EXTRA_NUMBERS, numbers.toIntArray())
                putExtra(QuestionReviewActivity.EXTRA_START, start)
            }
        )
    }

    /** 图例：只列本卷实际出现的状态，全列 5 个反而要占两行、还都是没意义的灰点 */
    private fun setupLegend(record: ExamRecord) {
        val box = binding.legendBox
        box.removeAllViews()
        val statuses = record.results.map { it.status }.toSet()
        val entries = ArrayList<Pair<String, Int>>()
        if ("right" in statuses) entries += getString(R.string.report_legend_right) to R.color.right
        if ("wrong" in statuses) entries += getString(R.string.report_legend_wrong) to R.color.wrong
        if ("partial" in statuses) entries += getString(R.string.report_legend_partial) to R.color.partial
        if ("blank" in statuses) entries += getString(R.string.report_legend_blank) to R.color.blank
        if ("pending" in statuses) entries += getString(R.string.report_legend_pending) to R.color.fb_warning
        if ("pending_review" in statuses) entries += "待评分" to R.color.partial
        if (entries.isEmpty()) {
            box.visibility = View.GONE
            return
        }
        box.visibility = View.VISIBLE

        val rowGap = (6 * resources.displayMetrics.density).toInt()
        // 每行最多 3 个，最后一行补空位，列与列之间才能对齐
        entries.chunked(3).forEachIndexed { rowIndex, row ->
            val rowView = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            row.forEach { (label, color) -> rowView.addView(legendItem(label, color)) }
            repeat(3 - row.size) {
                rowView.addView(View(this), LinearLayout.LayoutParams(0, 0, 1f))
            }
            box.addView(
                rowView,
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { if (rowIndex > 0) topMargin = rowGap }
            )
        }
    }

    /** 图例一项：8dp 圆点 + 11sp 说明，占 1/3 行宽 */
    private fun legendItem(label: String, colorRes: Int): LinearLayout {
        val density = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            val dot = View(context).apply {
                background = ContextCompat.getDrawable(context, R.drawable.bg_num_blank)
                ViewCompat.setBackgroundTintList(
                    this,
                    ColorStateList.valueOf(ContextCompat.getColor(context, colorRes))
                )
            }
            addView(dot, LinearLayout.LayoutParams((8 * density).toInt(), (8 * density).toInt()))
            addView(
                TextView(context).apply {
                    text = label
                    setTextSize(TypedValue.COMPLEX_UNIT_PX, resources.getDimension(R.dimen.fb_text_tag))
                    setTextColor(ContextCompat.getColor(context, R.color.fb_text_meta))
                    includeFontPadding = false
                },
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { marginStart = (5 * density).toInt() }
            )
        }
    }

    /**
     * 分模块正确率（对齐参考应用练习报告）：按题目的「科目 → 知识点」聚合，
     * 已判分的题才进统计，定位薄弱模块。
     */
    private fun setupSubjectStats(record: ExamRecord) {
        data class Stat(
            var total: Int = 0,
            var answered: Int = 0,
            var right: Int = 0,
            var earned: Double = 0.0,
            var full: Double = 0.0,
            var seconds: Int = 0,
            var chars: Int = 0,
            var words: Int = 0,
            var wordRows: Int = 0,
            var charRows: Int = 0,
            var unresolvedCount: Int = 0,
            var subjective: Int = 0,
            var pendingReview: Int = 0,
            var firstIndex: Int = -1
        )

        val groups = LinkedHashMap<String, Stat>()
        record.results.forEachIndexed { index, r ->
            if (r.pending) return@forEachIndexed
            val label = r.question.subject.ifBlank { r.question.knowledge.ifBlank { "未分类" } }
            val s = groups.getOrPut(label) { Stat() }
            if (s.firstIndex < 0) s.firstIndex = index
            s.total++
            if (r.userAnswer.isNotBlank()) s.answered++
            if (r.correct && !r.pendingReview) s.right++
            s.earned += r.effectiveEarned
            s.full += r.full
            s.seconds += questionTimes[r.question.id] ?: 0
            if (r.question.type == com.lytree.qbank.data.model.QuestionType.SUBJECTIVE) {
                s.subjective++
                val count=com.lytree.qbank.ui.exam.WritingWordReview.summarize(r.question,r.userAnswer,record.hasQuestionSnapshot||record.contentFingerprint.isNotBlank())
                s.chars+=count.chars;s.words+=count.words
                if(count.usesWords)s.wordRows++;if(count.usesChars)s.charRows++;if(count.unknown)s.unresolvedCount++
                if (r.pendingReview) s.pendingReview++
            }
        }
        if (groups.size <= 1 && groups.values.none { it.subjective > 0 }) {
            // 只有一个客观模块时单独一行正确率没有信息量；申论/作文即使只有一科也展示小问汇总。
            binding.subjectStatsCard.visibility = View.GONE
            return
        }
        binding.subjectStatsCard.visibility = View.VISIBLE
        val box = binding.subjectStatsBox
        box.removeAllViews()
        val padV = (10 * resources.displayMetrics.density).toInt()
        groups.forEach { (label, s) ->
            val pct = if (s.answered > 0) s.right * 100 / s.answered else 0
            val detail = if (s.subjective > 0) {
                "$label · 主观题 ${s.subjective} 问 · 得分 ${trim(s.earned)}/${trim(s.full)}" +
                    (if(s.wordRows>0)" · ${s.words} 词" else "") + (if(s.charRows>0)" · 约 ${s.chars} 字" else "") + (if(s.unresolvedCount>0)" · ${s.unresolvedCount} 题计数不可核对" else "") + " · 用时 ${RecordAdapter.fmtDuration(s.seconds)}" +
                    if (s.pendingReview > 0) " · ${s.pendingReview} 问待评" else ""
            } else {
                getString(R.string.report_subject_row, label, s.right, s.answered, pct) +
                    " · 得分 ${trim(s.earned)}/${trim(s.full)} · 用时 ${RecordAdapter.fmtDuration(s.seconds)}"
            }
            val tv = TextView(this).apply {
                text = detail
                setTextSize(
                    TypedValue.COMPLEX_UNIT_PX,
                    resources.getDimension(R.dimen.fb_text_body_size)
                )
                setTextColor(ContextCompat.getColor(context, R.color.fb_text_secondary))
                setPadding(4, padV, 4, padV)
                minHeight = (48 * resources.displayMetrics.density).toInt()
                gravity = android.view.Gravity.CENTER_VERTICAL
                if (s.firstIndex >= 0) {
                    isClickable = true
                    contentDescription = "$detail，点击查看该模块题目"
                    setOnClickListener {
                        val first = record.results[s.firstIndex]
                        if (first.pendingReview) {
                            val pending = GradingWorkspace.pendingOnly(record)
                            val gi = pending.indexOfFirst { it.question.id == first.question.id }
                            gradingLauncher.launch(GradingActivity.intent(this@ReportActivity, record.id, gi.coerceAtLeast(0), true))
                        } else {
                            openReview(record, record.results.indices.toList(), s.firstIndex)
                        }
                    }
                }
            }
            box.addView(tv)
            if (s != groups.values.last()) {
                box.addView(View(this).apply {
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        (resources.displayMetrics.density * 0.5f).toInt().coerceAtLeast(1)
                    )
                    setBackgroundColor(ContextCompat.getColor(context, R.color.fb_divider))
                })
            }
        }
    }

    /** 错题重练：把本次答错 / 部分得分的题按原顺序生成一份新卷，直接开练（对齐参考应用「错题重练」闭环） */
    private fun setupRetryWrong(record: ExamRecord) {
        val wrongIds = record.results
            .filter { !it.pending && !it.pendingReview && it.userAnswer.isNotBlank() && !it.correct }
            .map { it.question.id }
        binding.titleBar.addTextAction(getString(R.string.report_retry_wrong)) {
            if (wrongIds.isEmpty()) {
                Toast.makeText(this, "本记录没有可重练的错题", Toast.LENGTH_SHORT).show()
                return@addTextAction
            }
            // 动态题集直接固化到新会话，不再生成一张临时卷：原记录答案、成绩和来源链接都保持不变。
            startActivity(
                Intent(this, ExamActivity::class.java).apply {
                    putExtra(ExamActivity.EXTRA_QUESTION_IDS, wrongIds.toLongArray())
                    putExtra(ExamActivity.EXTRA_PAPER_NAME, "${record.name}·错题重练")
                    putExtra(ExamActivity.EXTRA_SESSION_PRESET, "wrong_redo")
                }
            )
        }
    }

    /** 指标：小号灰标签 + 大号加粗数值（同一 TextView 内两级字号；数值颜色由调用方给——答对绿 / 答错红 / 用时主紫） */
    private fun metric(label: String, value: String, valueColor: Int): android.text.SpannableString {
        val raw = "$label\n$value"
        return android.text.SpannableString(raw).apply {
            val meta = ContextCompat.getColor(this@ReportActivity, R.color.fb_text_meta)
            val color = ContextCompat.getColor(this@ReportActivity, valueColor)
            setSpan(android.text.style.ForegroundColorSpan(meta), 0, label.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(android.text.style.RelativeSizeSpan(1.55f), label.length + 1, raw.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), label.length + 1, raw.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(android.text.style.ForegroundColorSpan(color), label.length + 1, raw.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    private fun trim(v: Double) =
        if (v == v.toLong().toDouble()) v.toLong().toString() else String.format(Locale.CHINA, "%.1f", v)
}

/**
 * 全部题目的题号网格（答题卡样式）。
 *
 * 颜色口径就一条：**答对绿、答错红**；未作答灰、部分得分橙、待补答案浅橙。
 * 圆点用底色填充（不走实心 drawable），新状态加进来只要在 [fillRes] / [textRes] 里补一行。
 *
 * 角标与答题卡一致：右上一点 = 本次标记过，下方一点 = 已收藏。
 */
class ReportGridAdapter(
    private val items: List<AnswerResult>,
    private val marked: Set<Long> = emptySet(),
    private val favorites: Set<Long> = emptySet(),
    private val originalIndices: List<Int>? = null,
    private val onClick: ((Int) -> Unit)? = null
) : RecyclerView.Adapter<ReportGridAdapter.VH>() {

    class VH(val binding: ItemReportNumBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
        VH(ItemReportNumBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val b = holder.binding
        val ctx = b.root.context
        val r = items[position]
        val status = r.status
        val originalNumber = originalIndices?.getOrNull(position)?.plus(1) ?: (position + 1)

        b.tvNum.text = originalNumber.toString()
        ViewCompat.setBackgroundTintList(
            b.tvNum,
            ColorStateList.valueOf(ContextCompat.getColor(ctx, fillRes(status)))
        )
        b.tvNum.setTextColor(ContextCompat.getColor(ctx, textRes(status)))
        b.vMark.visibility = if (r.question.id in marked) View.VISIBLE else View.GONE
        b.vFav.visibility = if (r.question.id in favorites) View.VISIBLE else View.GONE

        // 无障碍：读屏念出来是「第 3 题 错误」，而不是光一个数字
        b.root.contentDescription = "第 $originalNumber 题 ${statusStyle(ctx, r).first}"
        b.root.setOnClickListener { onClick?.invoke(position) }
    }

    /** 格子底色：对=绿 / 错=红 / 部分得分=橙 / 未作答=浅灰 / 待补答案=浅橙 */
    private fun fillRes(status: String) = when (status) {
        "right" -> R.color.right
        "wrong" -> R.color.wrong
        "partial" -> R.color.partial
        "blank" -> R.color.fb_card_num_blank_bg
        else -> R.color.fb_warning_bg
    }

    /** 实心判分色按实际对比度选前景：绿/橙用深色字，红用白字。 */
    private fun textRes(status: String) = when (status) {
        "right" -> R.color.on_right
        "wrong" -> R.color.on_wrong
        "partial" -> R.color.on_partial
        "blank" -> R.color.fb_card_num_blank_text
        else -> R.color.fb_warning
    }

    companion object {
        /** 判定状态 → 文案 + 配色（报告页对错总览的口径，与解析页判色一致） */
        fun statusStyle(ctx: android.content.Context, r: AnswerResult): Pair<String, Int> = when {
            r.pending -> ctx.getString(R.string.pending_answer) to R.color.partial
            r.pendingReview -> "待评分" to R.color.partial
            r.userAnswer.isBlank() -> "未作答" to R.color.blank
            r.correct -> "正确" to R.color.right
            r.partial -> "部分得分" to R.color.partial
            else -> "错误" to R.color.wrong
        }
    }
}
