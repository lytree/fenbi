package com.lytree.qbank

import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.data.model.ExamRecord
import com.lytree.qbank.ui.paper.PaperTreeAdapter
import com.lytree.qbank.ui.paper.filterPaperCatalog
import com.lytree.qbank.ui.paper.catalogType
import com.lytree.qbank.ui.paper.CatalogType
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
    @Config(qualifiers = "w360dp-h760dp")
    fun catalogFiltersFitNarrowScreenWithTouchTargets() {
        val binding = com.lytree.qbank.databinding.FragmentListBinding.inflate(android.view.LayoutInflater.from(context))
        val dp = context.resources.displayMetrics.density
        val width = (360 * dp).toInt()
        binding.root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec((760 * dp).toInt(), View.MeasureSpec.EXACTLY))
        binding.root.layout(0, 0, width, binding.root.measuredHeight)
        for (control in listOf(binding.catalogSearch, binding.catalogType, binding.catalogToggle)) {
            assertTrue(control.measuredWidth >= 48 * dp && control.measuredHeight >= 48 * dp)
        }
        assertTrue(binding.catalogSearch.measuredWidth >= 110 * dp)
        assertTrue(binding.catalogToggle.right <= width)
    }

    @Test
    fun classifiesOnlyKnownEnabledQuestions() {
        assertEquals(CatalogType.OBJECTIVE, catalogType(3, 0))
        assertEquals(CatalogType.SUBJECTIVE, catalogType(3, 3))
        assertEquals(CatalogType.MIXED, catalogType(3, 1))
        assertEquals(null, catalogType(0, 0))
        assertEquals(null, catalogType(3, null))
    }

    @Test
    fun searchPreservesAncestorsAndCombinesWithPracticeStatus() {
        val source = listOf(root.copy(papers = listOf(Paper(id = 3, name = "Mock 2026"))))
        val match = filterPaperCatalog(source, "父组") { it.id == 2L }.single()
        assertTrue(match.papers.isEmpty())
        assertEquals(2L, match.children.single().papers.single().id)
        assertEquals(3L, filterPaperCatalog(source, "mock") { true }.single().papers.single().id)
        assertTrue(filterPaperCatalog(source, "子套卷") { it.id == 3L }.isEmpty())
        assertEquals(2, source.single().children.single().papers.size)
    }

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
        assertTrue("已下载" !in holder.binding.subtitle.text)
        grid.onBindViewHolder(holder, 3)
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
        assertEquals("已练 0/30 · 1 个子套卷 · 2 份试卷 · 本地 30 题", row.subtitle.text.toString())
    }

    @Test
    @Config(qualifiers = "w360dp-h760dp")
    fun phoneShowsLocalQuestionCountWithoutDownloadProgress() {
        val holder = header()
        val mixed = root.copy(papers = listOf(Paper(id = 3, questionCount = 5)))
        adapter.submit(listOf(mixed), setOf(1L), emptySet(), emptySet(), emptyMap())
        adapter.onBindViewHolder(holder, 0)
        val row = holder.binding
        assertTrue(row.subtitle.text.contains("3 份试卷 · 本地 35 题"))
        var toggled: PaperSet? = null
        adapter.onToggleSet = { set, _ -> toggled = set }
        row.root.performClick()
        assertEquals(mixed, toggled)
    }

    @Test
    @Config(qualifiers = "w360dp-h760dp")
    fun paperUsesActualProgressAndIndependentExpandAction() {
        val p = Paper(id=3, name="合成试卷", questionCount=30, gid="local")
        val remote = Paper(id=4, name="未下载", gid="remote")
        val set = PaperSet(id=7, title="合成题库", papers=listOf(p,remote))
        adapter.progress = mapOf((p.id to "") to ExamRecord(paperId=p.id, totalCount=30, answeredCount=7,status="ongoing"))
        adapter.submit(listOf(set), emptySet(), emptySet(),emptySet(),emptyMap())
        val holder=adapter.onCreateViewHolder(list,adapter.getItemViewType(1)) as PaperTreeAdapter.PaperVH
        adapter.onBindViewHolder(holder,1)
        assertEquals(View.VISIBLE,holder.binding.subtitle.visibility)
        assertTrue(holder.binding.subtitle.text.contains("已练 7/30"))
        assertTrue(holder.binding.progress is com.lytree.qbank.ui.paper.CatalogProgressView)
        assertEquals(30,holder.binding.progress.max)
        assertEquals(7,holder.binding.progress.progress)
        var expandCount=0
        var openCount=0
        adapter.onTogglePaper={ paper,expand -> assertEquals(p,paper);assertTrue(expand);expandCount++ }
        adapter.onPaperClick={ paper -> assertEquals(p,paper);openCount++ }
        holder.binding.expand.performClick()
        assertEquals(1,expandCount)
        assertEquals(0,openCount)
        holder.binding.root.performClick()
        assertEquals(1,openCount)
        adapter.onBindViewHolder(holder,2)
        assertEquals(View.GONE,holder.binding.progress.visibility)
        assertEquals(View.GONE,holder.binding.expand.visibility)
        assertTrue(!holder.binding.subtitle.text.contains("已练"))
    }
}
