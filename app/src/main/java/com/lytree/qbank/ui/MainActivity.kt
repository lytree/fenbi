package com.lytree.qbank.ui

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.databinding.ActivityMainBinding
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.lytree.qbank.ui.paper.PaperListFragment
import com.lytree.qbank.ui.record.RecordListFragment

/**
 * 主框架：只有两页——试卷（做题入口）与记录（复盘入口）。
 *
 * 题库编辑已迁移到 Web / Server，手机端只负责离线作答与记录复盘。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        // Android 15 强制 edge-to-edge：底部导航需要自己让出系统导航栏高度
        binding.bottomNav.applyNavBarBottomPadding()

        binding.bottomNav.setOnItemSelectedListener { item ->
            val fragment: Fragment = when (item.itemId) {
                R.id.nav_records -> RecordListFragment()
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
                R.id.nav_records -> if (current is RecordListFragment) null else RecordListFragment()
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
        refreshVisibleFragments()
        ensureLegacySessionProfile()
    }

    private fun refreshVisibleFragments() {
        // 让当前 fragment 刷新数据（view 还没建好的跳过，避免 refresh 里拿空 binding）
        supportFragmentManager.fragments.forEach { f ->
            if (f is Refreshable && f.view != null) f.refresh()
        }
    }

    /** 旧版本 session 没有 accountId/role：在线时补齐并认领无主记录，失败不影响离线使用。 */
    private fun ensureLegacySessionProfile() {
        val session = CloudSync.load(this) ?: return
        if (session.accountId.isNotBlank() && session.role.isNotBlank()) return
        lifecycleScope.launch {
            val updated = runCatching {
                withContext(Dispatchers.IO) { CloudSync.fetchMe(this@MainActivity, session) }
            }.getOrNull() ?: return@launch
            withContext(Dispatchers.IO) { QBankDb.get(this@MainActivity).claimUnownedRecords(updated.accountId) }
            refreshVisibleFragments()
        }
    }
}

/** 可刷新的 fragment 接口 */
interface Refreshable {
    fun refresh()
}
