package com.lytree.qbank.ui

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentManager
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityMainBinding
import com.lytree.qbank.data.offline.PaperDownloads
import com.lytree.qbank.ui.paper.PaperListFragment
import com.lytree.qbank.ui.recite.ReciteHubFragment
import com.lytree.qbank.ui.settings.SettingsFragment
import com.lytree.qbank.ui.study.StudyFragment

/**
 * 主框架：试卷（做题入口）、背诵（词库 / 政治 / 常识）、记录（学习中心）与设置。
 *
 * 「记录」Tab 就是学习中心：概览、复习任务与练习记录同页切换，不再拆成两个页面。
 * 题库编辑已迁移到 Web / Server，手机端负责离线作答、背诵与记录复盘。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        // Android 15 强制 edge-to-edge：底部导航需要自己让出系统导航栏高度
        binding.bottomNav.applyNavBarBottomPadding()

        // 上次没下完的试卷在冷启动时继续，不依赖用户先打开试卷页
        PaperDownloads.resume(this)

        binding.bottomNav.setOnItemSelectedListener { item ->
            showRootFragment(item.itemId)
            true
        }
        // 重选当前 Tab 与切换 Tab 使用同一套清栈逻辑：有二级页时先回到该 Tab 根页
        binding.bottomNav.setOnItemReselectedListener { item ->
            showRootFragment(item.itemId)
        }
        // 首次启动直接放首页：BottomNavigationView 载入菜单时第一项已经是选中态，
        // 再 setSelectedItemId 同一个 id 不会回调 onItemSelected，容器会一直是空的
        if (savedInstanceState == null && supportFragmentManager.findFragmentById(R.id.container) == null) {
            supportFragmentManager.beginTransaction()
                .replace(R.id.container, PaperListFragment())
                .commit()
        }
    }

    private fun showRootFragment(tabId: Int) {
        val fm = supportFragmentManager
        // 先执行已提交但尚未落地的事务，避免连续点击时漏清刚加入的返回栈
        fm.executePendingTransactions()
        if (fm.backStackEntryCount > 0) {
            fm.popBackStackImmediate(null, FragmentManager.POP_BACK_STACK_INCLUSIVE)
        }

        // 清栈后若已回到目标 Tab 的现有根 Fragment，就不要再次 replace 丢状态
        if (isRootFragment(fm.findFragmentById(R.id.container), tabId)) return

        val root: Fragment = when (tabId) {
            R.id.nav_recite -> ReciteHubFragment()
            R.id.nav_records -> StudyFragment()
            R.id.nav_settings -> SettingsFragment.newRootTab()
            else -> PaperListFragment()
        }
        fm.beginTransaction()
            .replace(R.id.container, root)
            .commit()
    }

    private fun isRootFragment(fragment: Fragment?, tabId: Int): Boolean = when (tabId) {
        R.id.nav_recite -> fragment is ReciteHubFragment
        R.id.nav_records -> fragment is StudyFragment
        // 试卷页也会打开不带 root_tab 参数的 SettingsFragment，不能仅凭类型复用
        R.id.nav_settings -> fragment is SettingsFragment &&
            fragment.arguments?.getBoolean(KEY_SETTINGS_ROOT_TAB) == true
        else -> fragment is PaperListFragment
    }

    override fun onResume() {
        super.onResume()
        // 让当前 fragment 刷新数据（view 还没建好的跳过，避免 refresh 里拿空 binding）
        supportFragmentManager.fragments.forEach { f ->
            if (f is Refreshable && f.view != null) f.refresh()
        }
    }

    private companion object {
        // 与 SettingsFragment.ARG_ROOT_TAB 的持久化参数保持一致（该常量在原类中为 private）
        const val KEY_SETTINGS_ROOT_TAB = "root_tab"
    }
}

/** 可刷新的 fragment 接口 */
interface Refreshable {
    fun refresh()
}
