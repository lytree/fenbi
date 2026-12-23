package com.lytree.qbank.ui

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentManager
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityMainBinding
import com.lytree.qbank.data.offline.PaperDownloads
import com.lytree.qbank.ui.paper.PaperListFragment
import com.lytree.qbank.ui.recite.TrainingListFragment
import com.lytree.qbank.ui.study.StudyFragment
import com.lytree.qbank.ui.settings.SettingsFragment

/**
 * 四个学习入口共用原有记录/试卷/复习查询；设置从学习中心进入。
 * 导航仅切换目录，答题、解析、写画仍是独立会话。
 */
class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private var activeTab = R.id.nav_records
    private var syncing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.bottomNav.applyNavBarBottomPadding()
        PaperDownloads.resume(this)
        activeTab = savedInstanceState?.getInt("learning_root", R.id.nav_records) ?: R.id.nav_records
        if (binding.bottomNav.menu.findItem(activeTab) == null) activeTab = R.id.nav_records
        binding.bottomNav.setOnItemSelectedListener { item ->
            if (!syncing) navigate(item.itemId)
            true
        }
        binding.bottomNav.setOnItemReselectedListener { item -> if (!syncing) navigate(item.itemId) }
        syncSelection()
        if (supportFragmentManager.findFragmentById(R.id.container) == null) navigate(activeTab)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("learning_root", activeTab)
        super.onSaveInstanceState(outState)
    }

    fun openReview(mode: String = "due") = navigate(R.id.nav_records, reviewMode = mode)
    fun openScores(pending: Boolean = false) = navigate(R.id.nav_records, pending = pending, scores = true)

    private fun syncSelection() {
        syncing = true
        try {
            binding.bottomNav.selectedItemId = activeTab
        } finally { syncing = false }
    }

    private fun navigate(tabId: Int, reviewMode: String? = null, pending: Boolean = false, scores: Boolean = false) {
        val fm = supportFragmentManager
        if (fm.isStateSaved) return
        activeTab = tabId
        syncSelection()
        fm.executePendingTransactions()
        if (fm.backStackEntryCount > 0) {
            fm.popBackStackImmediate(null, FragmentManager.POP_BACK_STACK_INCLUSIVE)
        }
        val mode = when (tabId) {
            R.id.nav_records -> StudyFragment.Mode.HOME
            else -> null
        }
        val current = fm.findFragmentById(R.id.container)
        if (tabId == R.id.nav_papers && current is PaperListFragment) return
        if (tabId == R.id.nav_recite && current is TrainingListFragment) return
        if (tabId == R.id.nav_settings && current is SettingsFragment && current.arguments?.getBoolean("root_tab") == true) return
        if (current is StudyFragment && current.mode == mode) {
            if (reviewMode != null) current.showReview(reviewMode)
            else if (scores) current.showScores(pending)
            return
        }
        val root: Fragment = if (mode != null) {
            StudyFragment.newInstance(mode, reviewMode ?: "due", pending, scores, reviewMode != null)
        } else when (tabId) {
            R.id.nav_recite -> TrainingListFragment()
            R.id.nav_settings -> SettingsFragment.newRootTab()
            else -> PaperListFragment()
        }
        fm.beginTransaction().replace(R.id.container, root).commit()
    }

    override fun onResume() {
        super.onResume()
        supportFragmentManager.fragments.forEach { f ->
            if (f is Refreshable && f.view != null) f.refresh()
        }
    }
}

/** 可刷新的 fragment 接口 */
interface Refreshable { fun refresh() }
