package com.lytree.qbank

import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.navigationrail.NavigationRailView
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.paper.PaperListFragment
import com.lytree.qbank.ui.recite.TrainingListFragment
import com.lytree.qbank.ui.study.StudyFragment
import com.lytree.qbank.ui.settings.SettingsFragment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BottomNavigationLayoutTest {
    @Test
    fun rootNavigationStaysAtBottomAndRetainsSelection() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            InstrumentationRegistry.getInstrumentation().waitForIdleSync()
            scenario.onActivity { activity ->
                val root = activity.findViewById<ViewGroup>(android.R.id.content)
                val bar = activity.findViewById<BottomNavigationView>(R.id.bottomNav)
                val content = activity.findViewById<View>(R.id.container)
                assertTrue(bar.isShown)
                assertEquals(4, bar.menu.size())
                assertFalse(containsRail(root))
                assertTrue(content.bottom <= bar.top)
                assertEquals(content.left, bar.left)
                assertEquals(content.right, bar.right)
                bar.selectedItemId = R.id.nav_recite
            }
            scenario.recreate()
            scenario.onActivity { activity ->
                val bar = activity.findViewById<BottomNavigationView>(R.id.bottomNav)
                assertTrue(bar.isShown)
                assertEquals(R.id.nav_recite, bar.selectedItemId)
            }
        }
    }

    @Test
    fun trainingHasIndependentRootAndPaperCatalogRemainsSeparate() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val bar = activity.findViewById<BottomNavigationView>(R.id.bottomNav)
                bar.selectedItemId = R.id.nav_papers
                activity.supportFragmentManager.executePendingTransactions()
                assertTrue(activity.supportFragmentManager.findFragmentById(R.id.container) is PaperListFragment)
                bar.selectedItemId = R.id.nav_recite
                activity.supportFragmentManager.executePendingTransactions()
                assertTrue(activity.supportFragmentManager.findFragmentById(R.id.container) is TrainingListFragment)
                assertTrue(activity.findViewById<View>(R.id.readingGroup).isShown)
                assertTrue(activity.findViewById<View>(R.id.calc).isShown)
                bar.selectedItemId = R.id.nav_papers
                activity.supportFragmentManager.executePendingTransactions()
                assertTrue(activity.supportFragmentManager.findFragmentById(R.id.container) is PaperListFragment)
            }
        }
    }

    @Test
    fun scoresAndPendingLiveInsideLearningCenterAndSettingsHasRootTab() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val bar = activity.findViewById<BottomNavigationView>(R.id.bottomNav)
                assertEquals(R.id.nav_papers, bar.selectedItemId)
                bar.selectedItemId = R.id.nav_records
                activity.supportFragmentManager.executePendingTransactions()
                assertEquals(R.id.nav_records, bar.selectedItemId)
                assertEquals(R.id.nav_settings, bar.menu.getItem(3).itemId)
                assertTrue(activity.findViewById<View>(R.id.overviewBox).isShown)
                activity.findViewById<View>(R.id.segRecords).performClick()
                assertEquals(R.id.nav_records, bar.selectedItemId)
                assertFalse(activity.findViewById<View>(R.id.overviewBox).isShown)
                assertEquals(StudyFragment.Mode.HOME, (activity.supportFragmentManager.findFragmentById(R.id.container) as StudyFragment).mode)
                activity.openScores(true)
                assertFalse(activity.findViewById<View>(R.id.overviewBox).isShown)
                assertEquals(R.id.nav_records, bar.selectedItemId)
            }
            scenario.recreate()
            scenario.onActivity { activity ->
                val bar = activity.findViewById<BottomNavigationView>(R.id.bottomNav)
                assertEquals(R.id.nav_records, bar.selectedItemId)
                assertFalse(activity.findViewById<View>(R.id.overviewBox).isShown)
                activity.findViewById<View>(R.id.segOverview).performClick()
                assertTrue(activity.findViewById<View>(R.id.overviewBox).isShown)
                activity.openReview("weak")
                assertEquals(R.id.nav_records, bar.selectedItemId)
                assertTrue(activity.findViewById<View>(R.id.reviewTabsWrap).isShown)
                assertTrue(activity.findViewById<View>(R.id.segReview).isSelected)
                assertTrue(activity.findViewById<View>(R.id.tabWeak).isSelected)
                assertFalse(activity.findViewById<View>(R.id.overviewBox).isShown)
                activity.findViewById<View>(R.id.segOverview).performClick()
                assertTrue(activity.findViewById<View>(R.id.overviewBox).isShown)
                bar.selectedItemId = R.id.nav_settings
                activity.supportFragmentManager.executePendingTransactions()
                val settings = activity.supportFragmentManager.findFragmentById(R.id.container)
                assertTrue(settings is SettingsFragment)
                assertTrue(settings?.arguments?.getBoolean("root_tab") == true)
                for (row in listOf(R.id.rowServer, R.id.rowSync, R.id.rowData, R.id.rowPractice, R.id.rowReview, R.id.rowAi, R.id.rowAbout)) {
                    assertFalse(activity.findViewById<View>(row).findViewById<TextView>(R.id.tvSettingTitle).text.isBlank())
                }
                bar.selectedItemId = R.id.nav_records
                activity.supportFragmentManager.executePendingTransactions()
                assertTrue(activity.findViewById<View>(R.id.overviewBox).isShown)
            }
        }
    }
    private fun containsRail(view: View): Boolean = when (view) {
        is NavigationRailView -> true
        is ViewGroup -> (0 until view.childCount).any { containsRail(view.getChildAt(it)) }
        else -> false
    }
}
