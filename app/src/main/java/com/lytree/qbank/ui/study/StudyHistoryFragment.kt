package com.lytree.qbank.ui.study

import android.os.Bundle
import android.util.TypedValue
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.addCallback
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.databinding.FragmentStudyHistoryBinding
import com.lytree.qbank.databinding.ItemStudyDayBinding
import com.lytree.qbank.databinding.ItemStudyHistoryRecordBinding
import com.lytree.qbank.ui.record.RecordAdapter
import com.lytree.qbank.ui.record.RecordLauncher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.util.Date
import java.util.Locale

/**
 * 学习记录：过往每天的学习汇总。
 *
 * 学习中心首页只保留今天的记录，昨天及更早的按天收在这一页：
 * 一天一张卡（日期 + 场次 / 题数 / 正确率 / 用时），点开在卡里铺出当天每一场，
 * 点某一場照旧进成绩报告或回答题页续做（[RecordLauncher]）。
 *
 * 日期归属与首页一致：按记录 `started_at` 的本地时区分天；今天不在本页重复展示。
 */
class StudyHistoryFragment : Fragment() {

    private var _binding: FragmentStudyHistoryBinding? = null
    private val binding get() = _binding!!
    private lateinit var db: QBankDb

    private val days = ArrayList<DayEntry>()
    private val adapter = DayAdapter()

    private data class DayEntry(
        val summary: StudyDaySummary,
        var expanded: Boolean = false,
        /** null = 还没取过；取到空列表表示那天只有场次没有作答明细 */
        var records: List<ExamRecord>? = null,
    )

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentStudyHistoryBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        db = QBankDb.get(requireContext())
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.setTitle(getString(R.string.study_history_summary))
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        binding.list.layoutManager = LinearLayoutManager(requireContext())
        binding.list.adapter = adapter
        loadDays()
        for(mixed in listOf(true,false)){
            if(com.lytree.qbank.ui.record.PrivateMixedTransferActivity.enabled(requireContext(),mixed)){
                val context=requireContext()
                viewLifecycleOwner.lifecycleScope.launch {
                    if(com.lytree.qbank.ui.record.PrivateMixedTransferActivity.available(context,false,mixed)&&_binding!=null){
                        binding.titleBar.addTextAction(if(mixed)"签名导入" else "主观卷导入"){
                            startActivity(com.lytree.qbank.ui.record.PrivateMixedTransferActivity.intent(context,mixed=mixed))
                        }
                    }
                }
            }
        }
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    private fun loadDays() {
        viewLifecycleOwner.lifecycleScope.launch {
            val today = LocalDate.now()
            val summaries = withContext(Dispatchers.IO) { db.studyDaySummaries() }
                .filter { it.date != today }
            if (_binding == null) return@launch
            days.clear()
            days.addAll(summaries.map { DayEntry(it) })
            adapter.notifyDataSetChanged()
            binding.emptyBox.visibility = if (days.isEmpty()) View.VISIBLE else View.GONE
            // 最近的一天默认展开：进来就有内容，不用先猜「点一下会怎样」
            if (days.isNotEmpty()) toggle(0)
        }
    }

    private fun toggle(position: Int) {
        if (position !in days.indices) return
        val entry = days[position]
        if (entry.expanded) {
            entry.expanded = false
            adapter.notifyItemChanged(position)
            return
        }
        entry.expanded = true
        adapter.notifyItemChanged(position)
        if (entry.records != null) return
        viewLifecycleOwner.lifecycleScope.launch {
            val records = withContext(Dispatchers.IO) { db.studyDayRecords(entry.summary.date) }
            if (_binding == null) return@launch
            entry.records = records
            val index = days.indexOf(entry)
            if (index >= 0) adapter.notifyItemChanged(index)
        }
    }

    // ---------------------------------------------------------------- 列表

    private inner class DayAdapter : RecyclerView.Adapter<DayAdapter.VH>() {

        inner class VH(val binding: ItemStudyDayBinding) : RecyclerView.ViewHolder(binding.root)

        override fun getItemCount() = days.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH =
            VH(ItemStudyDayBinding.inflate(LayoutInflater.from(parent.context), parent, false))

        override fun onBindViewHolder(holder: VH, position: Int) {
            val entry = days[position]
            val b = holder.binding
            b.tvDate.text = dateLabel(entry.summary.date)
            b.tvStats.text = statsLabel(entry.summary)
            b.ivChevron.rotation = if (entry.expanded) 180f else 0f
            b.dayHeader.setOnClickListener {
                val at = holder.bindingAdapterPosition
                if (at != RecyclerView.NO_POSITION) toggle(at)
            }

            b.recordsBox.removeAllViews()
            b.recordsBox.visibility = if (entry.expanded) View.VISIBLE else View.GONE
            if (!entry.expanded) return
            when {
                entry.records == null -> b.recordsBox.addView(hintText("加载当天记录…"))
                entry.records.isNullOrEmpty() -> b.recordsBox.addView(hintText("这一天没有留下作答明细。"))
                else -> entry.records!!.forEach { record ->
                    b.recordsBox.addView(recordRow(record, b.recordsBox))
                }
            }
        }
    }

    private fun recordRow(record: ExamRecord, parent: LinearLayout): View {
        val row = ItemStudyHistoryRecordBinding.inflate(layoutInflater, parent, false)
        row.tvTime.text = timeFormat.format(Date(record.startedAt))
        row.tvTitle.text = record.displayTitle
        row.tvMeta.text = buildString {
            append(if (record.isDone) "已交卷" else "未完成")
            append(" · ").append(RecordAdapter.fmtCounts(record))
            if (record.isDone && record.answeredCount > 0) {
                append(" · 正确率 ${record.correctCount * 100 / record.answeredCount}%")
            }
            if (record.scope.isNotBlank()) append(" · ${record.scope}")
        }
        row.tvRight.text =
            if (record.isDone) String.format(Locale.CHINA, "%.1f", record.score) else "继续"
        row.root.setOnClickListener {
            RecordLauncher.open(requireContext(), db, record, viewLifecycleOwner.lifecycleScope)
        }
        return row.root
    }

    private fun hintText(text: String): TextView = TextView(requireContext()).apply {
        this.text = text
        setTextColor(ContextCompat.getColor(requireContext(), R.color.fb_text_meta))
        setTextSize(
            TypedValue.COMPLEX_UNIT_PX,
            resources.getDimension(R.dimen.fb_text_item_sub),
        )
        setPadding(
            0,
            resources.getDimensionPixelSize(R.dimen.fb_space_8),
            0,
            resources.getDimensionPixelSize(R.dimen.fb_space_8),
        )
    }

    // ---------------------------------------------------------------- 文案

    private fun dateLabel(date: LocalDate): String {
        val today = LocalDate.now()
        val prefix = when (date) {
            today.minusDays(1) -> "昨天"
            today.minusDays(2) -> "前天"
            else -> null
        }
        val day = "${date.monthValue}月${date.dayOfMonth}日 ${WEEK[date.dayOfWeek.value - 1]}"
        return if (prefix == null) day else "$prefix · $day"
    }

    private fun statsLabel(summary: StudyDaySummary): String = buildString {
        append("${summary.sessions} 场")
        append(" · ${summary.answered} 题")
        if (summary.accuracy >= 0) append(" · 正确率 ${summary.accuracy}%")
        if (summary.durationSec > 0) {
            append(" · 用时 ${RecordAdapter.fmtDuration(summary.durationSec)}")
        }
    }

    private companion object {
        val WEEK = arrayOf("周一", "周二", "周三", "周四", "周五", "周六", "周日")
        val timeFormat = SimpleDateFormat("HH:mm", Locale.CHINA)
    }
}
