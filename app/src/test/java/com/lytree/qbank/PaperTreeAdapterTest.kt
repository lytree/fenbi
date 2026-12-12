package com.lytree.qbank

import android.view.View
import android.view.ViewGroup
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
        assertEquals(View.VISIBLE, row.groupAnswer.visibility)
        adapter.onBindViewHolder(holder, 0)
        val margins = row.root.layoutParams as ViewGroup.MarginLayoutParams
        assertEquals(margins.marginEnd, margins.marginStart)
        assertTrue(childMargin > margins.marginStart)
        assertEquals("1 个子套卷 · 2 份试卷 · 本地 30 题", row.subtitle.text.toString())
        assertEquals(View.VISIBLE, row.downloadSummary.visibility)
        assertEquals(2, row.downloadProgress.max)
        assertEquals(1, row.downloadProgress.progress)
        assertTrue(row.groupAnswer.visibility != View.VISIBLE)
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
        var answered: PaperSet? = null
        adapter.onGroupAnswer = { answered = it }
        row.groupAnswer.performClick()
        assertEquals(mixed, answered)
    }
}
