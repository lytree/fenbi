package com.lytree.qbank

import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.ui.paper.PaperTreeAdapter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class PaperTreeAdapterTest {
    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
    private val list = RecyclerView(context).apply { layoutManager = LinearLayoutManager(context) }
    private val adapter = PaperTreeAdapter()
    private val child = PaperSet(id = 2, title = "子套卷", papers = listOf(
        Paper(id = 1, gid = "a", questionCount = 30),
        Paper(id = 2, gid = "b"),
    ))
    private val root = PaperSet(id = 1, title = "父组", children = listOf(child))

    @Test
    @Config(qualifiers = "sw800dp-w1200dp-h800dp")
    fun categoriesSpanFullWidthAndPapersShareRows() {
        val grid = PaperTreeAdapter(3)
        list.layoutManager = GridLayoutManager(context, grid.columns).apply {
            spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
                override fun getSpanSize(position: Int) = grid.spanSize(position)
            }
        }
        list.adapter = grid
        val sets = listOf(root.copy(id = 3), root.copy(id = 4), root.copy(id = 5), root)
        grid.submit(sets, setOf(3L, 4L, 5L), emptySet(), emptySet(), emptyMap())
        val width = View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY)
        list.measure(width, width)
        list.layout(0, 0, 1200, 1200)
        val first = list.getChildAt(0)
        assertTrue(first.top < list.getChildAt(1).top)
        for (i in 0..4) assertEquals(3, grid.spanSize(i))
        assertEquals(1, grid.spanSize(5))
        assertEquals(1, grid.spanSize(6))
        grid.submit(sets, setOf(3L, 4L, 5L), setOf(1L), emptySet(),
            mapOf(1L to com.lytree.qbank.data.model.PaperStructure(emptyList())))
        assertEquals(3, grid.spanSize(5))
        val holder = list.getChildViewHolder(first) as PaperTreeAdapter.SetVH
        assertEquals(View.GONE, holder.binding.downloadSummary.visibility)
        assertTrue(holder.binding.subtitle.text.contains("已下载 1/2"))
        grid.onBindViewHolder(holder, 3)
        assertEquals(View.VISIBLE, holder.binding.downloadSummary.visibility)
    }

    private fun header(): PaperTreeAdapter.SetVH {
        adapter.submit(listOf(root), emptySet(), emptySet(), emptySet(), emptyMap())
        return adapter.onCreateViewHolder(list, adapter.getItemViewType(0)) as PaperTreeAdapter.SetVH
    }

    @Test
    @Config(qualifiers = "sw800dp-w1200dp-h800dp")
    fun parentSummarizesDescendantsAndResetsIndentWhenRecycled() {
        val holder = header()
        val row = holder.binding
        adapter.onBindViewHolder(holder, 1)
        val childMargin = (row.root.layoutParams as ViewGroup.MarginLayoutParams).marginStart
        adapter.onBindViewHolder(holder, 0)
        val margins = row.root.layoutParams as ViewGroup.MarginLayoutParams
        assertEquals(margins.marginEnd, margins.marginStart)
        assertTrue(childMargin > margins.marginStart)
        assertEquals("1 个子套卷 · 2 份试卷 · 本地 30 题", row.subtitle.text.toString())
        assertEquals(View.VISIBLE, row.downloadSummary.visibility)
        assertEquals(2, row.downloadProgress.max)
        assertEquals(1, row.downloadProgress.progress)
    }

    @Test
    @Config(qualifiers = "w360dp-h760dp")
    fun phoneShowsProgressInlineAndExcludesLocalOnlyPapersFromDownloadCount() {
        val holder = header()
        val mixed = root.copy(papers = listOf(Paper(id = 3, questionCount = 5)))
        adapter.submit(listOf(mixed), setOf(1L), emptySet(), emptySet(), emptyMap())
        adapter.onBindViewHolder(holder, 0)
        val row = holder.binding
        assertEquals(View.GONE, row.downloadSummary.visibility)
        assertTrue(row.subtitle.text.contains("3 份试卷 · 本地 35 题 · 已下载 1/2"))
        var toggled: PaperSet? = null
        adapter.onToggleSet = { set, _ -> toggled = set }
        row.root.performClick()
        assertEquals(mixed, toggled)
    }
}
