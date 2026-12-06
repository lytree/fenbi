package com.lytree.qbank.ui.search

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.data.db.QuestionSearchHit
import com.lytree.qbank.databinding.ItemSearchQuestionBinding

/**
 * 检索结果列表：默认全选，点整行切换勾选。
 *
 * 选中集合按题目 id 记，重新检索时整体重置为「全选」——换一批题之后还留着上一批的勾选，
 * 点「开始练习」会拿到看不见的题。
 */
class QuestionSearchAdapter(
    private val favorites: () -> Set<Long>,
    private val onSelectionChanged: () -> Unit,
) : RecyclerView.Adapter<QuestionSearchAdapter.Holder>() {

    private var items: List<QuestionSearchHit> = emptyList()
    private val selected = HashSet<Long>()

    fun submit(list: List<QuestionSearchHit>) {
        items = list
        selected.clear()
        selected.addAll(list.map { it.question.id })
        notifyDataSetChanged()
        onSelectionChanged()
    }

    /** 按结果顺序返回选中的题 id */
    fun selectedIds(): List<Long> =
        items.map { it.question.id }.filter { it in selected }

    fun selectedCount(): Int = selected.size

    fun selectAll(on: Boolean) {
        if (on) selected.addAll(items.map { it.question.id }) else selected.clear()
        notifyDataSetChanged()
        onSelectionChanged()
    }

    fun toggleAll() = selectAll(selected.size != items.size)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val binding = ItemSearchQuestionBinding.inflate(
            LayoutInflater.from(parent.context), parent, false
        )
        return Holder(binding)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        holder.bind(items[position])
    }

    override fun getItemCount(): Int = items.size

    inner class Holder(
        private val binding: ItemSearchQuestionBinding,
    ) : RecyclerView.ViewHolder(binding.root) {

        fun bind(hit: QuestionSearchHit) {
            val q = hit.question
            val checked = q.id in selected
            binding.check.isChecked = checked
            binding.tvType.text = q.type.label
            val difficulty = difficultyLabel(q.difficulty)
            binding.tvDifficulty.visibility = if (difficulty.isBlank()) View.GONE else View.VISIBLE
            binding.tvDifficulty.text = difficulty
            binding.ivFavorite.visibility =
                if (q.id in favorites()) View.VISIBLE else View.GONE

            val stem = q.stem.trim().replace(WHITESPACE, " ")
            binding.tvStem.text = if (stem.isBlank()) "（题干为空）" else stem

            val place = if (hit.setTitle.isNotBlank()) {
                "${hit.setTitle} · ${hit.paperName}"
            } else {
                hit.paperName
            }
            binding.tvMeta.text = if (hit.position > 0) "$place · 第 ${hit.position} 题" else place

            itemView.setOnClickListener {
                if (!selected.remove(q.id)) selected.add(q.id)
                notifyItemChanged(bindingAdapterPosition)
                onSelectionChanged()
            }
        }
    }

    private companion object {
        val WHITESPACE = Regex("\\s+")

        fun difficultyLabel(value: Int): String = when (value) {
            1 -> "易"
            2 -> "中"
            3 -> "难"
            else -> ""
        }
    }
}
