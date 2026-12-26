package com.lytree.qbank.ui.paper

import com.lytree.qbank.ui.*

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.R
import com.lytree.qbank.data.importer.ImportIssue
import com.lytree.qbank.databinding.ItemImportIssueBinding

/** 校验问题列表 */
class IssueAdapter : RecyclerView.Adapter<IssueAdapter.VH>() {
    private val items = ArrayList<ImportIssue>()

    fun submit(list: List<ImportIssue>) {
        items.clear(); items.addAll(list); notifyDataSetChanged()
    }

    class VH(val binding: ItemImportIssueBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
        VH(ItemImportIssueBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val it = items[position]
        // rowNo = 0 是整卷级提示（文件级错误、卷面结构体检），没有具体行号可标
        holder.binding.tvText.text =
            if (it.rowNo > 0) "第 ${it.rowNo} 行 · ${it.message}" else it.message
        holder.binding.tvText.setTextColor(
            ContextCompat.getColor(
                holder.itemView.context,
                if (it.level == ImportIssue.Level.ERROR) R.color.wrong
                else R.color.partial
            )
        )
    }
}
