package com.lytree.qbank.ui.study

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ItemReviewQuestionBinding

/**
 * 复习题卡列表：学习中心「复习任务」分栏的适配器。
 *
 * 五档共用一套卡（题干 + 学科 / 知识点 + 状态），只有行内动作随档位变化：
 * 收藏档取消收藏、已掌握重新加入、不再复习档恢复，其余档位暂停复习。
 */
class ReviewQuestionAdapter : RecyclerView.Adapter<ReviewQuestionAdapter.VH>() {

    private val items = ArrayList<Question>()

    /** 当前档位：due / weak / favorite / mastered / suspended */
    var mode: String = "due"

    var onOpen: ((Question) -> Unit)? = null
    var onAction: ((Question) -> Unit)? = null

    fun submit(list: List<Question>) {
        items.clear()
        items.addAll(list)
        notifyDataSetChanged()
    }

    class VH(val binding: ItemReviewQuestionBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH =
        VH(ItemReviewQuestionBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val question = items[position]
        holder.binding.tvStem.text = "${position + 1}. ${question.stem.take(120)}"
        holder.binding.tvMeta.text = buildList {
            if (question.subject.isNotBlank()) add(question.subject)
            if (question.knowledge.isNotBlank()) add(question.knowledge)
            add(
                when (mode) {
                    "suspended" -> "已暂停复习"
                    "favorite" -> "收藏"
                    "mastered" -> "已掌握"
                    else -> "复习中"
                },
            )
        }.joinToString(" · ")
        holder.binding.btnAction.text = when (mode) {
            "favorite" -> "取消收藏"
            "mastered" -> "重新加入复习"
            "suspended" -> "恢复复习"
            else -> "不再复习"
        }
        holder.binding.root.setOnClickListener { onOpen?.invoke(question) }
        holder.binding.btnAction.setOnClickListener { onAction?.invoke(question) }
    }
}
