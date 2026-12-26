package com.lytree.qbank.ui.settings

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import com.lytree.qbank.R
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.LearningClientIdentity
import com.lytree.qbank.data.cloud.RecordSyncCoordinator
import com.lytree.qbank.data.cloud.ServerDiscovery
import com.lytree.qbank.databinding.FragmentSettingsServerBinding
import com.lytree.qbank.ui.widget.FbDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 账号与服务器：局域网发现、服务地址与登录。
 *
 * 从设置首页进入；登录态变化由首页在 [SettingsFragment.onResume] 时重新取摘要。
 */
class SettingsServerFragment : SettingsTaskFragment() {

    private var _binding: FragmentSettingsServerBinding? = null
    private val binding get() = _binding!!

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentSettingsServerBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.titleBar.setTitle("账号与服务器")
        binding.titleBar.showBack(true)
        val back = { parentFragmentManager.popBackStack() }
        binding.titleBar.onBack = back
        requireActivity().onBackPressedDispatcher.addCallback(viewLifecycleOwner) { back() }

        val session = CloudSync.load(requireContext())
        binding.etBaseUrl.setText(session?.baseUrl.orEmpty())
        binding.etIdentifier.setText(session?.identifier.orEmpty())

        binding.btnLogin.setOnClickListener { login() }
        binding.btnLogout.setOnClickListener { logout() }
        binding.btnRenameLearningClient.setOnClickListener { renameLearningClient() }
        binding.btnDiscover.setOnClickListener { discoverAndFill(manual = true) }

        renderSession()

        // 还没登录、地址也空着：静默搜一次局域网，省掉「去电脑上查 IP」这一步。
        if (session == null && binding.etBaseUrl.text.isNullOrBlank()) {
            discoverAndFill(manual = false)
        }
    }

    override fun progressViews(): ProgressViews? = _binding?.let {
        ProgressViews(it.progressBox, it.progressBar, it.tvProgress)
    }

    override fun onBusyChanged() = renderSession()

    // ---------------------------------------------------------------- 自动发现

    private fun discoverAndFill(manual: Boolean) {
        if (busy) return
        val appContext = requireContext().applicationContext
        runTask(if (manual) "正在搜索局域网服务器…" else "正在搜索局域网…") {
            val found = ServerDiscovery.discover(appContext) { label ->
                postProgress(-1f, label)
            }
            withContext(Dispatchers.Main) { onDiscovered(found, manual) }
        }
    }

    private fun onDiscovered(found: List<ServerDiscovery.Server>, manual: Boolean) {
        if (_binding == null) return
        if (found.isEmpty()) {
            binding.tvDiscoverHint.visibility = View.GONE
            if (manual) {
                FbDialog.alert(
                    requireContext(),
                    "没找到服务器。可以逐项确认：\n\n" +
                        "· 手机和电脑连的是同一个 Wi-Fi\n" +
                        "· 服务端用 http://0.0.0.0:8787 启动（只听 127.0.0.1 时手机连不上）\n" +
                        "· 电脑防火墙放行 TCP 8787 与 UDP 48787\n" +
                        "· 路由器没开「AP 隔离」\n\n" +
                        "仍然找不到时，手动填写电脑的局域网 IP 即可。",
                    title = "未发现服务器",
                    okText = "知道了",
                )
            }
            return
        }
        if (found.size == 1) {
            applyServer(found[0])
            return
        }
        FbDialog.list(
            requireContext(),
            title = "选择服务器",
            items = found.map { it.label }.toTypedArray(),
        ) { index -> applyServer(found[index]) }
    }

    private fun applyServer(server: ServerDiscovery.Server) {
        if (_binding == null) return
        binding.etBaseUrl.setText(server.baseUrl)
        binding.tvDiscoverHint.visibility = View.VISIBLE
        binding.tvDiscoverHint.text = buildString {
            append("已发现：")
            append(server.label)
            if (server.version.isNotBlank()) append("（v${server.version}）")
            if (!server.verified) append("，健康检查没通过")
        }
        toast(
            if (server.verified) "已填入服务器地址，输入账号密码登录即可"
            else "已填入地址，但 /healthz 没通过，可能端口或防火墙有问题"
        )
    }

    // ---------------------------------------------------------------- 账号

    private fun login() {
        val base = binding.etBaseUrl.text.toString().trim()
        val identifier = binding.etIdentifier.text.toString().trim()
        val password = binding.etPassword.text.toString()
        if (base.isEmpty() || identifier.isEmpty() || password.isEmpty()) {
            toast("服务地址、账号、密码都要填")
            return
        }
        val startLogin = {
        runTask("正在登录…") {
            val session = CloudSync.login(requireContext(), base, identifier, password)
            binding.etPassword.setText("")
            withContext(Dispatchers.Main) {
                renderSession()
                toast("已登录：${session.identifier}")
            }
        }
        }
        val context = requireContext()
        val currentOwner = com.lytree.qbank.data.db.StudyStore.currentOwner(context)
        val pending = com.lytree.qbank.data.db.StudyStore(com.lytree.qbank.data.db.QBankDb.get(context).readableDatabase).pendingCount(currentOwner)
        val prior = CloudSync.savedIdentity(context)
        if (pending > 0 && prior != null && (prior.first != CloudSync.normalizeBaseUrl(base) || prior.second != identifier))
            FbDialog.confirm(context, "切换账号将保留旧空间的 $pending 场待同步速算，不会上传到新账号。是否继续？", onOk = startLogin)
        else startLogin()
    }

    private fun logout() {
        val context = requireContext()
        val owner = com.lytree.qbank.data.db.StudyStore.currentOwner(context)
        val pending = com.lytree.qbank.data.db.StudyStore(com.lytree.qbank.data.db.QBankDb.get(context).readableDatabase).pendingCount(owner)
        val proceed = {
            CloudSync.clear(context)
            renderSession()
            toast("已退出登录，本地数据不受影响")
        }
        if (pending == 0) proceed()
        else FbDialog.confirm(context, "当前空间还有 $pending 场速算待同步。退出后保留，须重新登录相同账号继续同步。", onOk = proceed)
    }

    private fun renameLearningClient() {
        val context = requireContext().applicationContext
        val session = CloudSync.load(context) ?: return toast("请先登录")
        val identity = LearningClientIdentity.current(context, session)
        val field = android.widget.EditText(requireContext()).apply {
            setSingleLine(true)
            setText(identity.name)
            filters = arrayOf(android.text.InputFilter.LengthFilter(64))
            selectAll()
        }
        android.app.AlertDialog.Builder(requireContext())
            .setTitle("学习端名称（当前账号内唯一）")
            .setView(field)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存") { _, _ ->
                val name = field.text.toString().trim()
                if (name.isBlank()) toast("名称不能为空")
                else runTask("正在校验名称…") {
                    val saved = RecordSyncCoordinator.rename(context, session, name)
                    check(CloudSync.load(context) == session) { "登录已变更" }
                    check(saved.isNotBlank())
                    RecordSyncCoordinator.request(context)
                    withContext(Dispatchers.Main) { renderSession(); toast("学习端名称已保存") }
                }
            }.show()
    }

    private fun renderSession() {
        if (_binding == null) return
        val session = CloudSync.load(requireContext())
        binding.tvSession.text = if (session != null) {
            "已登录：${session.identifier}"
        } else {
            "未登录。登录后可以下载题库、同步作答记录与上传备份。"
        }
        binding.tvLearningClient.text = if (session == null) "学习端名称：未登录"
            else "学习端名称：${LearningClientIdentity.current(requireContext(), session).name}"
        binding.btnRenameLearningClient.isEnabled = session != null && !busy
        binding.btnLogin.isEnabled = !busy
        binding.btnDiscover.isEnabled = !busy
        binding.btnLogout.visibility = if (session != null) View.VISIBLE else View.GONE
        binding.btnLogout.isEnabled = !busy
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
