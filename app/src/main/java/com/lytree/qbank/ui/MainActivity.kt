package com.lytree.qbank.ui

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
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
            val fragment: Fragment = when (item.itemId) {
                R.id.nav_recite -> ReciteHubFragment()
                R.id.nav_records -> StudyFragment()
                R.id.nav_settings -> SettingsFragment.newRootTab()
                else -> PaperListFragment()
            }
            supportFragmentManager.beginTransaction()
                .replace(R.id.container, fragment)
                .commit()
            true
        }
        // 停在设置等二级页时，再点所属 Tab 应回到它的首页
        binding.bottomNav.setOnItemReselectedListener { item ->
            val current = supportFragmentManager.findFragmentById(R.id.container)
            val home = when (item.itemId) {
                R.id.nav_recite ->
                    if (current is ReciteHubFragment) null else ReciteHubFragment()
                // 停在学习中心二级页（复习设置）时再点「记录」：回到学习中心默认态
                R.id.nav_records ->
                    if (current is StudyFragment) null else StudyFragment()
                R.id.nav_settings ->
                    if (current is SettingsFragment) null else SettingsFragment.newRootTab()
                else -> if (current is PaperListFragment) null else PaperListFragment()
            } ?: return@setOnItemReselectedListener
            supportFragmentManager.beginTransaction()
                .replace(R.id.container, home)
                .commit()
        }
        // 首次启动直接放首页：BottomNavigationView 载入菜单时第一项已经是选中态，
        // 再 setSelectedItemId 同一个 id 不会回调 onItemSelected，容器会一直是空的
        if (savedInstanceState == null && supportFragmentManager.findFragmentById(R.id.container) == null) {
            supportFragmentManager.beginTransaction()
                .replace(R.id.container, PaperListFragment())
                .commit()
        }
    }

    override fun onResume() {
        super.onResume()
        // 让当前 fragment 刷新数据（view 还没建好的跳过，避免 refresh 里拿空 binding）
        supportFragmentManager.fragments.forEach { f ->
            if (f is Refreshable && f.view != null) f.refresh()
        }
    }
}

/** 可刷新的 fragment 接口 */
interface Refreshable {
    fun refresh()
}
