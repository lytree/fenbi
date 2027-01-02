package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.descendants
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.lytree.qbank.data.db.PaperSet
import com.lytree.qbank.data.model.Paper
import com.lytree.qbank.databinding.FragmentStudyBinding
import com.lytree.qbank.ui.MainActivity
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowDialog
import org.robolectric.util.ReflectionHelpers
import kotlin.math.roundToInt

@RunWith(RobolectricTestRunner::class)
class StudyOverviewLayoutTest {
    @Test fun toolsRouteToCatalogAndStudyListsAndReturnToTheirOwnRoots() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val activity = controller.get()
        val fm = activity.supportFragmentManager
        fun title() = activity.findViewById<TextView>(R.id.tvTitle).text.toString()
        fun open(menu: String, item: String) {
            val actions = activity.findViewById<ViewGroup>(R.id.barActions)
            actions.descendants.single { it.contentDescription == menu }.performClick()
            val panel = ShadowDialog.getLatestDialog()
            assertTrue(panel.isShowing)
            val root = panel.window!!.decorView as ViewGroup
            root.descendants.single { it.contentDescription == item }.performClick()
            assertFalse(panel.isShowing)
            fm.executePendingTransactions()
        }
        try {
            fm.executePendingTransactions()
            assertEquals("本地试卷", title())
            open("练习工具", "服务端试卷")
            assertEquals("服务端试卷", title())
            // 仅模拟目录加载结果，避免在导航测试里连接服务器或提交下载。
            val catalog = listOf(PaperSet(id = 1, title = "题库", papers = listOf(Paper(id = 2, name = "试卷"))))
            ReflectionHelpers.setField(fm.findFragmentById(R.id.container)!!, "remoteRoots", catalog)
            open("练习工具", "批量下载")
            val actions = activity.findViewById<ViewGroup>(R.id.barActions)
            val tools = actions.descendants.single { it.contentDescription == "练习工具" }
            assertEquals(View.GONE, tools.visibility)
            activity.onBackPressedDispatcher.onBackPressed()
            assertEquals("服务端试卷", title())
            assertEquals(View.VISIBLE, tools.visibility)
            activity.onBackPressedDispatcher.onBackPressed()
            assertEquals("本地试卷", title())
            activity.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId = R.id.nav_records
            fm.executePendingTransactions()
            assertEquals("学习中心", title())
            for (label in listOf("待复习", "我的错题", "我的收藏", "已掌握", "不再复习", "待评")) {
                open("学习工具", label)
                assertEquals(label, title())
                assertEquals(View.GONE, activity.findViewById<View>(R.id.overviewBox).visibility)
            }
            open("学习工具", "全部记录")
            assertEquals("练习记录", title())
            open("学习工具", "历史汇总")
            assertEquals("历史汇总", title())
            fm.popBackStackImmediate()
            assertEquals("练习记录", title())
            activity.findViewById<View>(R.id.btnBack).performClick()
            assertEquals("学习中心", title())
            assertEquals(View.VISIBLE, activity.findViewById<View>(R.id.overviewBox).visibility)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test fun compactMetricsUseOneRowOnWideScreensWithoutDuplicateActions() {
        val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
        val b = FragmentStudyBinding.inflate(LayoutInflater.from(context))
        val density = context.resources.displayMetrics.density
        fun measure(width: Int): Int {
            b.overviewBox.measure(View.MeasureSpec.makeMeasureSpec((width * density).roundToInt(), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec((800 * density).roundToInt(), View.MeasureSpec.AT_MOST))
            return b.overviewBox.measuredHeight
        }
        val narrow = measure(360)
        assertEquals(LinearLayout.VERTICAL, b.overviewMetrics.orientation)
        assertEquals((14 * density).roundToInt(), b.overviewBox.paddingTop + b.overviewBox.paddingBottom)
        val wide = measure(1000)
        assertEquals(LinearLayout.HORIZONTAL, b.overviewMetrics.orientation)
        assertTrue("width-adapted height: ${wide / density}dp vs ${narrow / density}dp", wide < narrow)
        listOf(b.quickDue, b.quickWrong, b.quickFavorite, b.quickPending).forEach {
            assertFalse(it.isClickable)
            assertFalse(it.isFocusable)
            assertTrue(it.measuredHeight >= (48 * density).roundToInt())
        }
        measure(360)
        assertEquals(LinearLayout.VERTICAL, b.overviewMetrics.orientation)
    }
}
