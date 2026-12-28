package com.lytree.qbank.ui.recite

import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.recite.ReciteOffline
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.lytree.qbank.R
import com.lytree.qbank.databinding.FragmentTrainingListBinding
import com.lytree.qbank.ui.widget.FbSettingRow

class TrainingListFragment : Fragment(R.layout.fragment_training_list) {
    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val binding = FragmentTrainingListBinding.bind(view)
        binding.titleBar.usePageTitleStyle()
        binding.titleBar.showBack(false)
        binding.titleBar.setTitle(getString(R.string.tab_recite))

        fun open(page: ReciteHubFragment) {
            parentFragmentManager.beginTransaction()
                .replace(R.id.container, page)
                .addToBackStack(null)
                .commit()
        }
        fun FbSettingRow.entry(title: String, summary: String, page: () -> ReciteHubFragment) {
            setTitle(title)
            setSummary(summary)
            showOpenLabel()
            setOnClickListener { open(page()) }
        }

        binding.calc.entry(getString(R.string.recite_tab_calc), getString(R.string.training_calc_desc)) {
            ReciteHubFragment.newInstance(ReciteSection.CALC)
        }
        binding.contrast.entry("实词对比辨析", "对照学习、遮挡自评、确认选词与易混历史") { ReciteHubFragment.newContrast() }
        binding.titleBar.addTextAction("工作集目录") { open(ReciteHubFragment.newInstance(ReciteSection.WORKSPACE)) }
        fun updateContrast(){binding.contrast.visibility=if(ContrastSyncCoordinator.canOpen(requireContext()))View.VISIBLE else View.GONE}
        updateContrast()
        val context = requireContext()
        val session = CloudSync.load(context)
        if (session == null) {
            binding.catalogStatus.text = "登录服务器后查看背诵工作集"
            return
        }
        if (session.accountId != null) {
            viewLifecycleOwner.lifecycleScope.launch{
                runCatching{ContrastSyncCoordinator.sync(context,session)}
                if(isAdded)updateContrast()
            }
        }
        binding.catalogStatus.text = "正在加载工作集…"
        viewLifecycleOwner.lifecycleScope.launch {
            val prefs = context.getSharedPreferences(
                ReciteOffline.file(context, "study-v2", session).nameWithoutExtension, android.content.Context.MODE_PRIVATE)
            suspend fun render(doc: JSONObject?, message: String) {
                val rows = withContext(Dispatchers.Default) {
                    val spaces = doc?.optJSONArray("spaces")
                    val items = doc?.optJSONArray("items")
                    val counts = (0 until (items?.length() ?: 0)).groupingBy {
                        items?.optJSONObject(it)?.optString("workspaceId")
                    }.eachCount()
                    (0 until (spaces?.length() ?: 0)).mapNotNull { i ->
                        val space = spaces?.optJSONObject(i) ?: return@mapNotNull null
                        val id = space.optString("id")
                        val name = space.optString("name")
                        if (id.isBlank() || name.isBlank() || space.optBoolean("archived", prefs.getBoolean("archive:$id", false))) null
                        else Triple(id, name, counts[id] ?: 0)
                    }
                }
                if (CloudSync.load(context) != session) return
                val group = binding.readingGroup
                group.removeViews(0, group.indexOfChild(binding.catalogStatus))
                for ((id, name, count) in rows) {
                    val row = FbSettingRow(context)
                    row.entry(name, "$count 条内容") { ReciteHubFragment.newWorkspace(id) }
                    group.addView(row, group.indexOfChild(binding.catalogStatus))
                }
                val status = message.ifEmpty { if (rows.isEmpty()) "暂无背诵工作集" else "" }
                binding.catalogStatus.text = status
                binding.catalogStatus.visibility = if (status.isEmpty()) View.GONE else View.VISIBLE
            }
            val cache = withContext(Dispatchers.IO) {
                if (prefs.getBoolean("access-blocked:", false)) null else ReciteOffline.local(context, session, "")
            }
            if (cache != null) render(cache, "正在同步工作集…")
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val doc = CloudSync.fetchWorkspaces(session, "")
                    if (doc != null && CloudSync.load(context) == session) {
                        doc.getJSONArray("spaces")
                        doc.getJSONArray("items")
                        runCatching { ReciteOffline.saveCopy(context, session, "", doc) }
                    }
                    doc
                }
            }
            if (CloudSync.load(context) != session) return@launch
            when {
                result.isSuccess -> {
                    prefs.edit().putBoolean("access-blocked:", result.getOrNull() == null).apply()
                    render(result.getOrNull(), if (result.getOrNull() == null) "服务端未启用背诵工作集" else "")
                }
                result.exceptionOrNull() is SecurityException -> {
                    prefs.edit().putBoolean("access-blocked:", true).apply()
                    render(null, "无访问权限，请重新登录")
                }
                else -> render(cache, if (cache == null) "无法同步，请检查网络后重新进入" else "正在使用本机目录")
            }
        }
    }
}
