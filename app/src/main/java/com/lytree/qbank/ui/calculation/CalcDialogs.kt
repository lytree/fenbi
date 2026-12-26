package com.lytree.qbank.ui.calculation

import android.app.Dialog
import android.content.Context
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.collect
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import com.lytree.qbank.databinding.DialogCalcCountBinding
import com.lytree.qbank.databinding.DialogCalcCustomBinding
import com.lytree.qbank.databinding.DialogCalcHistoryBinding
import com.lytree.qbank.databinding.DialogCalcResultBinding
import com.lytree.qbank.databinding.ItemCalcHistoryBinding
import com.lytree.qbank.ui.widget.FbDialog

/**
 * 基础计算的选择弹层：题量、自定义题型、历史记录、触控笔说明。
 *
 * 与 [FbDialog] 同款白卡外观；自定义 / 历史内容较长时限制在六成屏高内滚动。
 */
object CalcDialogs {

    private enum class Tab { STANDARD, POWER }

    private enum class SecondMode { DIGITS, FIXED, RANGE }

    private enum class BaseMode { DIGITS, RANGE }

    // ---------------------------------------------------------------- 触控笔说明

    fun showPenHelp(context: Context) {
        FbDialog.alert(
            context = context,
            title = context.getString(R.string.calc_pen_help_title),
            message = context.getString(R.string.calc_pen_help)
        )
    }

    // ---------------------------------------------------------------- 题量

    fun showCount(
        context: Context,
        size: SessionSize,
        customCount: Int,
        onPick: (SessionSize, Int) -> Unit
    ) {
        val b = DialogCalcCountBinding.inflate(android.view.LayoutInflater.from(context))
        val dialog = prepare(context, b.root, 320)
        var mode = size
        var count = customCount.coerceIn(MIN_COUNT, MAX_COUNT)

        fun renderChips() {
            applyChip(b.chipFast, mode == SessionSize.FAST)
            applyChip(b.chipNormal, mode == SessionSize.NORMAL)
            applyChip(b.chipCustom, mode == SessionSize.CUSTOM)
            b.customPanel.visibility = if (mode == SessionSize.CUSTOM) View.VISIBLE else View.GONE
        }

        b.chipFast.text = context.getString(R.string.calc_count_short_fast) + " 10"
        b.chipNormal.text = context.getString(R.string.calc_count_short_normal) + " 15"
        b.chipCustom.text = context.getString(R.string.calc_count_short_custom)

        b.chipFast.setOnClickListener { mode = SessionSize.FAST; renderChips() }
        b.chipNormal.setOnClickListener { mode = SessionSize.NORMAL; renderChips() }
        b.chipCustom.setOnClickListener { mode = SessionSize.CUSTOM; renderChips() }

        b.etCount.setText(count.toString())
        b.sbCount.progress = count - MIN_COUNT
        b.sbCount.setOnSeekBarChangeListener(object : android.widget.SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: android.widget.SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                count = (progress + MIN_COUNT).coerceIn(MIN_COUNT, MAX_COUNT)
                b.etCount.setText(count.toString())
                b.etCount.setSelection(b.etCount.text.length)
                b.tvError.visibility = View.GONE
            }

            override fun onStartTrackingTouch(seekBar: android.widget.SeekBar?) = Unit
            override fun onStopTrackingTouch(seekBar: android.widget.SeekBar?) = Unit
        })
        b.etCount.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                val value = s?.toString()?.toIntOrNull() ?: return
                if (value in MIN_COUNT..MAX_COUNT && value - MIN_COUNT != b.sbCount.progress) {
                    b.sbCount.progress = value - MIN_COUNT
                }
            }
        })

        b.btnCancel.setOnClickListener { dialog.dismiss() }
        b.btnOk.setOnClickListener {
            showError(b.tvError, false)
            if (mode == SessionSize.CUSTOM) {
                val value = b.etCount.text?.toString()?.toIntOrNull()
                if (value == null || value !in MIN_COUNT..MAX_COUNT) {
                    b.tvError.text = context.getString(R.string.calc_count_error)
                    showError(b.tvError, true)
                    return@setOnClickListener
                }
                onPick(SessionSize.CUSTOM, value)
            } else {
                onPick(mode, mode.fixedCount)
            }
            dialog.dismiss()
        }

        renderChips()
        dialog.show()
    }

    // ---------------------------------------------------------------- 自定义题型

    fun showCustom(
        context: Context,
        initial: CustomSpec,
        onConfirm: (CustomSpec) -> Unit
    ) {
        val b = DialogCalcCustomBinding.inflate(android.view.LayoutInflater.from(context))
        val dialog = prepare(context, b.root, 360)
        val historyStore = CustomSpecHistoryStore(context)
        val generator = BasicCalculationGenerator(context.resources)

        var tab = if (initial is CustomSpec.Power) Tab.POWER else Tab.STANDARD

        val standard = initial as? CustomSpec.Standard ?: CustomSpec.Standard()
        val power = initial as? CustomSpec.Power ?: CustomSpec.Power()

        var firstDigits = standard.firstDigits.coerceIn(1, 4)
        val operators = standard.operators.ifEmpty { setOf(CustomOperator.PLUS) }.toMutableSet()
        var secondMode = when (standard.second) {
            is SecondOperand.Digits -> SecondMode.DIGITS
            is SecondOperand.Fixed -> SecondMode.FIXED
            is SecondOperand.Range -> SecondMode.RANGE
        }
        var secondDigits = (standard.second as? SecondOperand.Digits)?.digits ?: 2

        var baseDigits = power.baseDigits.coerceIn(1, 4)
        var baseMode = if (power.baseMin != null || power.baseMax != null) BaseMode.RANGE else BaseMode.DIGITS
        val powerModes = power.modes.ifEmpty { setOf(PowerMode.SQUARE) }.toMutableSet()

        fun applySpec(spec: CustomSpec) {
            when (spec) {
                is CustomSpec.Standard -> {
                    tab = Tab.STANDARD
                    firstDigits = spec.firstDigits
                    operators.clear()
                    operators.addAll(spec.operators.ifEmpty { setOf(CustomOperator.PLUS) })
                    when (val second = spec.second) {
                        is SecondOperand.Digits -> {
                            secondMode = SecondMode.DIGITS
                            secondDigits = second.digits
                        }

                        is SecondOperand.Fixed -> {
                            secondMode = SecondMode.FIXED
                            b.etFixed.setText(second.value.toString())
                        }

                        is SecondOperand.Range -> {
                            secondMode = SecondMode.RANGE
                            b.etRangeMin.setText(second.min.toString())
                            b.etRangeMax.setText(second.max.toString())
                        }
                    }
                }

                is CustomSpec.Power -> {
                    tab = Tab.POWER
                    baseDigits = spec.baseDigits
                    baseMode = if (spec.baseMin != null || spec.baseMax != null) {
                        BaseMode.RANGE
                    } else {
                        BaseMode.DIGITS
                    }
                    powerModes.clear()
                    powerModes.addAll(spec.modes.ifEmpty { setOf(PowerMode.SQUARE) })
                    b.etBaseMin.setText(spec.baseMin?.toString().orEmpty())
                    b.etBaseMax.setText(spec.baseMax?.toString().orEmpty())
                }
            }
        }

        fun render() {
            applyChip(b.tabStandard, tab == Tab.STANDARD)
            applyChip(b.tabPower, tab == Tab.POWER)
            b.standardPanel.visibility = if (tab == Tab.STANDARD) View.VISIBLE else View.GONE
            b.powerPanel.visibility = if (tab == Tab.POWER) View.VISIBLE else View.GONE
            showError(b.tvError, false)

            fillChipRow(
                b.firstDigitRow,
                (1..4).map { context.getString(R.string.calc_custom_digit_fmt, it) },
                isSelected = { it + 1 == firstDigits }
            ) { firstDigits = it + 1; render() }

            fillChipRow(
                b.opRow,
                CustomOperator.entries.map { it.symbol },
                isSelected = { operators.contains(CustomOperator.entries[it]) }
            ) {
                val op = CustomOperator.entries[it]
                if (operators.contains(op)) {
                    if (operators.size > 1) operators.remove(op)
                } else {
                    operators.add(op)
                }
                render()
            }

            fillChipRow(
                b.secondModeRow,
                listOf(
                    context.getString(R.string.calc_custom_second_digits),
                    context.getString(R.string.calc_custom_second_fixed),
                    context.getString(R.string.calc_custom_second_range)
                ),
                isSelected = { SecondMode.entries[it] == secondMode }
            ) {
                secondMode = SecondMode.entries[it]
                render()
            }

            b.secondDigitsPanel.visibility =
                if (secondMode == SecondMode.DIGITS) View.VISIBLE else View.GONE
            b.secondFixedPanel.visibility =
                if (secondMode == SecondMode.FIXED) View.VISIBLE else View.GONE
            b.secondRangePanel.visibility =
                if (secondMode == SecondMode.RANGE) View.VISIBLE else View.GONE

            fillChipRow(
                b.secondDigitRow,
                (1..4).map { context.getString(R.string.calc_custom_digit_fmt, it) },
                isSelected = { it + 1 == secondDigits }
            ) { secondDigits = it + 1; render() }

            fillChipRow(
                b.baseModeRow,
                listOf(
                    context.getString(R.string.calc_custom_base_digits),
                    context.getString(R.string.calc_custom_base_range)
                ),
                isSelected = { BaseMode.entries[it] == baseMode }
            ) {
                baseMode = BaseMode.entries[it]
                render()
            }

            b.baseDigitsPanel.visibility =
                if (baseMode == BaseMode.DIGITS) View.VISIBLE else View.GONE
            b.baseRangePanel.visibility =
                if (baseMode == BaseMode.RANGE) View.VISIBLE else View.GONE

            fillChipRow(
                b.baseDigitRow,
                (1..4).map { context.getString(R.string.calc_custom_digit_fmt, it) },
                isSelected = { it + 1 == baseDigits }
            ) { baseDigits = it + 1; render() }

            fillChipRow(
                b.powerRow,
                listOf(
                    context.getString(R.string.calc_power_square),
                    context.getString(R.string.calc_power_cube)
                ),
                isSelected = { powerModes.contains(PowerMode.entries[it]) }
            ) {
                val mode = PowerMode.entries[it]
                if (powerModes.contains(mode)) {
                    if (powerModes.size > 1) powerModes.remove(mode)
                } else {
                    powerModes.add(mode)
                }
                render()
            }

            renderHistory(historyStore, generator, b, tab) { spec ->
                applySpec(spec)
                render()
            }
        }

        b.tabStandard.text = context.getString(R.string.calc_custom_tab_standard)
        b.tabPower.text = context.getString(R.string.calc_custom_tab_power)
        b.tabStandard.setOnClickListener { tab = Tab.STANDARD; render() }
        b.tabPower.setOnClickListener { tab = Tab.POWER; render() }

        when (secondMode) {
            SecondMode.DIGITS -> Unit
            SecondMode.FIXED -> b.etFixed.setText((standard.second as? SecondOperand.Fixed)?.value?.toString().orEmpty())
            SecondMode.RANGE -> {
                val range = standard.second as? SecondOperand.Range
                b.etRangeMin.setText(range?.min?.toString().orEmpty())
                b.etRangeMax.setText(range?.max?.toString().orEmpty())
            }
        }
        b.etBaseMin.setText(power.baseMin?.toString().orEmpty())
        b.etBaseMax.setText(power.baseMax?.toString().orEmpty())

        b.btnCancel.setOnClickListener { dialog.dismiss() }
        b.btnOk.setOnClickListener {
            showError(b.tvError, false)
            if (tab == Tab.STANDARD) {
                if (operators.isEmpty()) {
                    showError(b.tvError, true, R.string.calc_custom_error_operator)
                    return@setOnClickListener
                }
                val second = when (secondMode) {
                    SecondMode.DIGITS -> SecondOperand.Digits(secondDigits)
                    SecondMode.FIXED -> {
                        val value = b.etFixed.text?.toString()?.toIntOrNull()
                        if (value == null || value !in 1..999) {
                            showError(b.tvError, true, R.string.calc_custom_error_fixed)
                            return@setOnClickListener
                        }
                        SecondOperand.Fixed(value)
                    }

                    SecondMode.RANGE -> {
                        val min = b.etRangeMin.text?.toString()?.toIntOrNull()
                        val max = b.etRangeMax.text?.toString()?.toIntOrNull()
                        if (min == null || max == null || min !in 10..9999 || max !in 10..9999 || min > max) {
                            showError(b.tvError, true, R.string.calc_custom_error_range)
                            return@setOnClickListener
                        }
                        SecondOperand.Range(min, max)
                    }
                }
                val spec = CustomSpec.Standard(firstDigits, operators.toSet(), second)
                historyStore.add(spec)
                onConfirm(spec)
            } else {
                if (powerModes.isEmpty()) {
                    showError(b.tvError, true, R.string.calc_custom_error_power)
                    return@setOnClickListener
                }
                var baseMin: Int? = null
                var baseMax: Int? = null
                if (baseMode == BaseMode.RANGE) {
                    val minText = b.etBaseMin.text?.toString()?.trim().orEmpty()
                    val maxText = b.etBaseMax.text?.toString()?.trim().orEmpty()
                    val minValue = minText.toIntOrNull()
                    val maxValue = maxText.toIntOrNull()
                    val minInvalid = minText.isNotEmpty() && (minValue == null || minValue !in 1..9999)
                    val maxInvalid = maxText.isNotEmpty() && (maxValue == null || maxValue !in 1..9999)
                    val empty = minText.isEmpty() && maxText.isEmpty()
                    val reversed = minValue != null && maxValue != null && minValue > maxValue
                    if (empty || minInvalid || maxInvalid || reversed) {
                        showError(b.tvError, true, R.string.calc_custom_error_base_range)
                        return@setOnClickListener
                    }
                    baseMin = minValue
                    baseMax = maxValue
                }
                val spec = CustomSpec.Power(baseDigits, baseMin, baseMax, powerModes.toSet())
                historyStore.add(spec)
                onConfirm(spec)
            }
            dialog.dismiss()
        }

        render()
        dialog.show()
        limitHeight(context, b.configScroll)
    }

    // ---------------------------------------------------------------- 历史记录

    internal fun showHistory(context: Context, store: CalculationHistoryStore, onReplay:(List<CalculationReplay.Group>)->Unit) {
        val b = DialogCalcHistoryBinding.inflate(android.view.LayoutInflater.from(context))
        val dialog = prepare(context, b.root, 360)

        fun render() {
            val records = store.load()
            b.tvSync.text = store.statusText()
            b.listContainer.removeAllViews()
            b.tvEmpty.visibility = if (records.isEmpty()) View.VISIBLE else View.GONE
            b.btnClear.visibility = if (!store.hasLegacy()) View.INVISIBLE else View.VISIBLE
            b.btnClaim.visibility=if(store.hasLegacy())View.VISIBLE else View.GONE

            records.asReversed().forEach { record ->
                val item = ItemCalcHistoryBinding.inflate(
                    android.view.LayoutInflater.from(context),
                    b.listContainer,
                    false
                )
                item.tvTitle.text = record.title
                item.tvEval.text = if(record.gradeAvailable) context.getString(record.evaluation.labelRes) else "未评级"
                item.tvEval.setTextColor(
                    ContextCompat.getColor(
                        context,
                        when (record.evaluation) {
                            Evaluation.EXCELLENT, Evaluation.GOOD -> R.color.fb_success
                            Evaluation.PASS -> R.color.fb_primary
                            Evaluation.KEEP_GOING -> R.color.fb_text_meta
                        }
                    )
                )
                val timeText = if(record.durationKnown) formatHms(record.timeSeconds) else "未知"
                val meta = if(record.accuracyKnown) context.getString(
                    R.string.calc_history_meta_fmt, record.finishedAt,record.answered,record.accuracy,timeText
                ) else "${record.finishedAt} · ${record.answered}题 · 正确率未评 · 用时$timeText"
                item.tvMeta.text = if (record.mode.isBlank()) meta else "$meta · ${record.mode}"

                item.detailContainer.removeAllViews()
                record.answers.forEachIndexed { index, answer ->
                    val row = TextView(context, null, 0, R.style.FbCaption).apply {
                        text = buildString {
                            append(context.getString(R.string.calc_question_no_fmt, index + 1))
                            append(' ')
                            append(answer.question.display)
                            append(" · "+(if(answer.durationKnown)"${answer.durationMs} ms" else "用时未知")+" / "+(answer.targetMs?.takeIf{it>0}?.let{"${it} ms"}?:"未设限"))
                            append("  ")
                            append(context.getString(R.string.calc_your_answer_fmt, answer.userAnswer))
                            append("  ")
                            append(
                                context.getString(
                                    R.string.calc_correct_answer_fmt,
                                    answer.correctDisplay ?: CalculationJudge.correctText(answer.question)
                                )
                            )
                            append("  ")
                            append(
                                context.getString(
                                    if (answer.skipped) R.string.calc_unanswered else if (!answer.correctKnown) R.string.calc_ungraded_label else if (answer.isCorrect) R.string.calc_correct_label else R.string.calc_wrong_label
                                )
                            )
                        }
                        setTextColor(
                            ContextCompat.getColor(
                                context,
                                if (!answer.correctKnown) R.color.fb_text_meta else if (answer.isCorrect) R.color.fb_success else R.color.fb_danger
                            )
                        )
                        setPadding(0, dp(context, 2), 0, dp(context, 2))
                    }
                    item.detailContainer.addView(row)
                }
                if (record.answers.isEmpty()) {
                    item.tvToggle.visibility = View.GONE
                }
                item.tvToggle.setOnClickListener {
                    val expand = item.detailContainer.visibility != View.VISIBLE
                    item.detailContainer.visibility = if (expand) View.VISIBLE else View.GONE
                    item.tvToggle.text = context.getString(
                        if (expand) R.string.calc_history_collapse else R.string.calc_history_expand
                    )
                }
                record.studyGid?.let { gid ->
                    item.btnDelete.visibility = View.VISIBLE
                    item.btnDelete.setOnClickListener {
                        FbDialog.confirm(context, "删除这场速算？已同步记录会从当前中心账号各端移除。", okText = "删除",
                            destructive = true, onOk = {
                                if (store.deleteSession(gid)) render()
                                else android.widget.Toast.makeText(context,"等待这场记录确认同步后再删除",android.widget.Toast.LENGTH_SHORT).show()
                            })
                    }
                }
                b.listContainer.addView(item.root)
            }
        }

        b.btnReplay.setOnClickListener {
            showReplay(context,store) { groups -> dialog.dismiss();onReplay(groups) }
        }
        b.btnClaim.setOnClickListener { showLegacyPreview(context,store) { if(dialog.isShowing)render() } }
        b.btnSync.setOnClickListener {
            com.lytree.qbank.data.cloud.StudySyncCoordinator.request(context)
            render()
        }
        b.btnClear.setOnClickListener {
            FbDialog.confirm(
                context = context,
                message = "仅清除未认领的旧版历史？新速算记录不受影响。",
                okText = "清除旧历史",
                onOk = {
                    store.clear()
                    render()
                }
            )
        }
        b.btnClose.setOnClickListener { dialog.dismiss() }

        render()
        dialog.show()
        com.lytree.qbank.data.cloud.StudySyncCoordinator.request(context)
        // Observe only this open dialog and only the current owner via store.load().
        val historyScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main + kotlinx.coroutines.SupervisorJob())
        historyScope.launch {
            com.lytree.qbank.data.cloud.StudySyncCoordinator.status.collect { if(dialog.isShowing) render() }
        }
        dialog.setOnDismissListener { historyScope.cancel() }
        limitHeight(context, b.scroll)
    }

    private fun showReplay(context:Context,store:CalculationHistoryStore,onReplay:(List<CalculationReplay.Group>)->Unit) {
        val owner=store.currentOwner()
        val roots=store.replayRoots()
        val filters=arrayOf("待复盘/未判定","错题","超时","已达标")
        android.app.AlertDialog.Builder(context).setTitle("速算复盘 · 根题去重")
            .setItems(filters){_,index->
                if(owner!=store.currentOwner())return@setItems
                val list=when(index){
                    0->roots.filter{it.state!="met"}
                    1->roots.filter{it.wrongEver}
                    2->roots.filter{it.overEver}
                    else->roots.filter{it.state=="met"}
                }
                if(list.isEmpty()){FbDialog.alert(context,"当前筛选没有题目");return@setItems}
                val checked=BooleanArray(list.size){true}
                fun time(item:org.json.JSONObject)=if(item.isNull("durationMs"))"未知" else "${item.getLong("durationMs")} ms"
                fun limit(item:org.json.JSONObject)=if(item.isNull("targetMs")||item.optLong("targetMs")<=0)"未设限" else "${item.getLong("targetMs")} ms"
                val rows=list.map{r->
                    val label=when(r.state){"met"->"已达标";"pending"->"待复盘";else->"未判定"}
                    "${r.rootItem.getString("prompt")}  · $label\n原答 ${r.rootItem.optString("input")} / ${time(r.rootItem)}；最近 ${time(r.latest)}；限 ${limit(r.rootItem)} · ${r.attempts} 次"
                }.toTypedArray()
                val selection=android.app.AlertDialog.Builder(context).setTitle("${filters[index]} · ${list.size} 题")
                    .setMultiChoiceItems(rows,checked){_,i,v->checked[i]=v}
                    .setNegativeButton("返回",null).setPositiveButton("重练选中",null).show()
                selection.getButton(android.content.DialogInterface.BUTTON_POSITIVE).setOnClickListener {
                    if(owner!=store.currentOwner()){selection.dismiss();return@setOnClickListener}
                    val current=store.replayRoots().associateBy{it.key}
                    val chosen=list.filterIndexed{i,_->checked[i]}.mapNotNull{current[it.key]}
                    if(chosen.isEmpty()){android.widget.Toast.makeText(context,"请至少选择一道现有原题",android.widget.Toast.LENGTH_SHORT).show();return@setOnClickListener}
                    val groups=CalculationReplay.groups(chosen)
                    selection.dismiss()
                    FbDialog.confirm(context,"将按 ${groups.size} 个原场次分批重练 ${chosen.size} 题，题面、容差和时间目标均使用原冻结值。",
                        okText="开始原题重练",onOk={if(owner==store.currentOwner())onReplay(groups)})
                }
            }.setNegativeButton("关闭",null).show()
    }

    private fun showLegacyPreview(context:Context,store:CalculationHistoryStore,refresh:()->Unit) {
        val owner=store.currentOwner()
        val previews=store.previewLegacy()
        val selectable=previews.filter{!it.claimed && it.entry.category==LegacyCalculationImport.Category.REPLAYABLE}
        val readOnly=previews.count{it.entry.category==LegacyCalculationImport.Category.READ_ONLY}
        val invalid=previews.count{it.entry.category==LegacyCalculationImport.Category.INVALID}
        val claimed=previews.count{it.claimed}
        val scope=if(owner.cloud)"当前登录账号" else "仅本机空间"
        val report="目标：$scope\n可复盘 ${selectable.size}；仅回看 $readOnly；不可解析 $invalid；已认领 $claimed。\n原始历史不会删除；旧题缺失原时间或冻结参数不会补造。"
        val failures=previews.filter{it.entry.payload==null}.take(8).joinToString("\n"){"${it.entry.title}：${it.entry.reason}"}
        if(selectable.isEmpty()){FbDialog.alert(context,report+"\n"+failures,title="旧历史预览");return}
        val checked=BooleanArray(selectable.size){true}
        android.app.AlertDialog.Builder(context).setTitle("确认认领 · $scope")
            .setMultiChoiceItems(selectable.map{it.entry.title+" · "+it.entry.payload!!.getJSONArray("items").length()+" 题"}.toTypedArray(),checked){_,i,v->checked[i]=v}
            .setPositiveButton("下一步"){_,_->
                val selected=selectable.filterIndexed{i,_->checked[i]}.map{it.entry.sourceKey}.toSet()
                if(selected.isEmpty())return@setPositiveButton
                FbDialog.confirm(context,report+"\n选中 ${selected.size} 场。\n"+failures,okText="确认认领",onOk={
                    val running=java.util.concurrent.atomic.AtomicBoolean(true)
                    val progress=android.app.AlertDialog.Builder(context).setMessage("正在逐条核验与认领，可中断后重新认领").setCancelable(false)
                        .setNegativeButton("停止导入"){_,_->running.set(false)}.show()
                    val scopeJob=kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main+kotlinx.coroutines.SupervisorJob())
                    scopeJob.launch {
                        try {
                            val r=kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO){store.claimLegacy(owner,selected){running.get()}}
                            progress.dismiss()
                            FbDialog.alert(context,"新增 ${r.added} 场，跳过 ${r.skipped} 场，未完成/失败 ${r.failed} 场。原始数据保留，可再次认领。",title="认领结果")
                            refresh()
                        } finally {scopeJob.cancel()}
                    }
                })
            }.setNegativeButton("取消",null).show()
    }
    // ---------------------------------------------------------------- 练习结果

    /** 整组答完后统一公布对错：汇总 + 逐题明细，按钮决定再来一组还是回选题页 */
    fun showResult(
        context: Context,
        answers: List<BasicAnswerRecord>,
        correct: Int,
        wrong: Int,
        timeSeconds: Long,
        evaluation: Evaluation,
        onAgain: () -> Unit,
        onBack: () -> Unit,
        againLabel:String?=null
    ) {
        val b = DialogCalcResultBinding.inflate(android.view.LayoutInflater.from(context))
        val dialog = prepare(context, b.root, 360)
        dialog.setCancelable(false)
        dialog.setCanceledOnTouchOutside(false)

        b.tvEval.setText(evaluation.labelRes)
        b.tvEval.setTextColor(
            ContextCompat.getColor(
                context,
                when (evaluation) {
                    Evaluation.EXCELLENT, Evaluation.GOOD -> R.color.fb_success
                    Evaluation.PASS -> R.color.fb_primary
                    Evaluation.KEEP_GOING -> R.color.fb_text_meta
                }
            )
        )
        b.tvSummary.text = context.getString(
            R.string.calc_completion_msg,
            correct,
            wrong,
            formatHms(timeSeconds)
        )

        b.detailContainer.removeAllViews()
        answers.forEachIndexed { index, answer ->
            b.detailContainer.addView(detailRow(context, index, answer))
        }

        b.btnBack.setOnClickListener {
            dialog.dismiss()
            onBack()
        }
        if(againLabel!=null)b.btnAgain.text=againLabel
        b.btnAgain.setOnClickListener {
            dialog.dismiss()
            onAgain()
        }

        dialog.show()
        limitHeight(context, b.scroll)
    }

    private fun detailRow(context: Context, index: Int, answer: BasicAnswerRecord): TextView =
        TextView(context, null, 0, R.style.FbCaption).apply {
            text = buildString {
                append(context.getString(R.string.calc_question_no_fmt, index + 1))
                append(' ')
                append(answer.question.display)
                append(" · "+(if(answer.durationKnown)"${answer.durationMs} ms" else "用时未知")+" / "+(answer.targetMs?.takeIf{it>0}?.let{"${it} ms"}?:"未设限"))
                append("  ")
                append(context.getString(R.string.calc_your_answer_fmt, answer.userAnswer))
                append("  ")
                append(
                    context.getString(
                        R.string.calc_correct_answer_fmt,
                        answer.correctDisplay ?: CalculationJudge.correctText(answer.question)
                    )
                )
                append("  ")
                append(
                    context.getString(
                        if (answer.skipped) R.string.calc_unanswered else if (!answer.correctKnown) R.string.calc_ungraded_label else if (answer.isCorrect) R.string.calc_correct_label else R.string.calc_wrong_label
                    )
                )
            }
            setTextColor(
                ContextCompat.getColor(
                    context,
                    if (!answer.correctKnown) R.color.fb_text_meta else if (answer.isCorrect) R.color.fb_success else R.color.fb_danger
                )
            )
            setPadding(0, dp(context, 2), 0, dp(context, 2))
        }

    // ---------------------------------------------------------------- 通用

    private fun prepare(context: Context, view: View, widthDp: Int): Dialog {
        val dialog = Dialog(context)
        dialog.setContentView(view)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            val dm = context.resources.displayMetrics
            val maxW = (widthDp * dm.density).toInt()
            val w = minOf(maxW, dm.widthPixels - (48 * dm.density).toInt())
            setLayout(w, WindowManager.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.CENTER)
        }
        return dialog
    }

    /** 内容超过六成屏高时改为内部滚动 */
    private fun limitHeight(context: Context, scroll: View) {
        val maxH = (context.resources.displayMetrics.heightPixels * 0.6f).toInt()
        scroll.post {
            if (scroll.height > maxH) {
                scroll.layoutParams = scroll.layoutParams.apply { height = maxH }
            }
        }
    }

    private fun fillChipRow(
        row: LinearLayout,
        labels: List<String>,
        isSelected: (Int) -> Boolean,
        onPick: (Int) -> Unit
    ) {
        row.removeAllViews()
        labels.forEachIndexed { index, label ->
            val chip = TextView(row.context, null, 0, R.style.FbChip).apply {
                text = label
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(
                    0,
                    row.resources.getDimensionPixelSize(R.dimen.fb_chip_h),
                    1f
                ).apply { if (index > 0) marginStart = dp(row.context, 8) }
                applyChip(this, isSelected(index))
                setOnClickListener { onPick(index) }
            }
            row.addView(chip)
        }
    }

    private fun applyChip(chip: TextView, selected: Boolean) {
        chip.setBackgroundResource(
            if (selected) R.drawable.bg_fb_chip_selected else R.drawable.bg_fb_chip
        )
        chip.setTextColor(
            ContextCompat.getColor(
                chip.context,
                if (selected) R.color.fb_text_on_primary else R.color.fb_text_secondary
            )
        )
    }

    private fun showError(view: TextView, visible: Boolean, messageRes: Int? = null) {
        if (messageRes != null) view.setText(messageRes)
        view.visibility = if (visible) View.VISIBLE else View.GONE
    }

    private fun dp(context: Context, value: Int): Int =
        (value * context.resources.displayMetrics.density).toInt()

    private fun renderHistory(
        store: CustomSpecHistoryStore,
        generator: BasicCalculationGenerator,
        binding: DialogCalcCustomBinding,
        tab: Tab,
        onPick: (CustomSpec) -> Unit
    ) {
        val specs: List<CustomSpec> = when (tab) {
            Tab.STANDARD -> store.loadStandard()
            Tab.POWER -> store.loadPower()
        }
        binding.historyLabelVisibility(specs.isNotEmpty())
        binding.historyRow.removeAllViews()
        if (specs.isEmpty()) return

        val ctx = binding.root.context
        specs.forEach { spec ->
            val chip = TextView(ctx, null, 0, R.style.FbChip).apply {
                text = generator.describe(spec)
                setPadding(dp(ctx, 12), 0, dp(ctx, 12), 0)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    resources.getDimensionPixelSize(R.dimen.fb_chip_h)
                ).apply { topMargin = dp(ctx, 6) }
                setOnClickListener { onPick(spec) }
            }
            binding.historyRow.addView(chip)
        }
    }

    /** ViewBinding 没有“按条件显示”的直写语法，收在这 */
    private fun DialogCalcCustomBinding.historyLabelVisibility(visible: Boolean) {
        tvHistoryLabel.visibility = if (visible) View.VISIBLE else View.GONE
        historyRow.visibility = if (visible) View.VISIBLE else View.GONE
    }

    private const val MIN_COUNT = 5
    private const val MAX_COUNT = 100
}
