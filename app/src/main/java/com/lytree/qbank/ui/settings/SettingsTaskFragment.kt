package com.lytree.qbank.ui.settings

import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.lytree.qbank.data.cloud.CloudSync
import kotlinx.coroutines.launch

/**
 * 设置二级页的公共任务外壳：进度条、防重复点击、统一异常提示。
 *
 * 服务器 / 同步 / 备份三个页面原来共用同一套 `runTask`；拆页后放在这里，
 * 避免把忙碌标志和异常处理抄三份。
 */
abstract class SettingsTaskFragment : Fragment() {

    private var taskRunning = false

    protected val busy: Boolean get() = taskRunning

    /** 页面没有进度区（如外观页）时返回 null。 */
    protected open fun progressViews(): ProgressViews? = null

    /** 忙碌状态变化时刷新按钮禁用态等。 */
    protected open fun onBusyChanged() = Unit

    protected data class ProgressViews(
        val box: View,
        val bar: ProgressBar,
        val label: TextView,
    )

    /**
     * 统一任务外壳：任务期间挡重复点击，进度条只在任务期间出现。
     * [block] 在主线程的协程里执行，耗时操作自行切到 IO。
     */
    protected fun runTask(title: String, block: suspend (report: (Float, String) -> Unit) -> Unit) {
        if (taskRunning || view == null) return
        taskRunning = true
        onBusyChanged()
        showProgress(title)
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                block { p, label -> setProgress(p, label) }
            } catch (e: CloudSync.CloudSyncException) {
                toast(e.message ?: "请求失败")
            } catch (e: Exception) {
                toast(e.message ?: "操作失败")
            } finally {
                taskRunning = false
                if (view != null) {
                    hideProgress()
                    onBusyChanged()
                }
            }
        }
    }

    /** 后台线程回报进度：切回主线程再碰 View。 */
    protected fun postProgress(value: Float, label: String) {
        Handler(Looper.getMainLooper()).post { setProgress(value, label) }
    }

    private fun showProgress(title: String) {
        val views = progressViews() ?: return
        views.box.visibility = View.VISIBLE
        views.bar.isIndeterminate = true
        views.label.text = title
    }

    protected fun setProgress(value: Float, label: String) {
        val views = progressViews() ?: return
        views.bar.isIndeterminate = value < 0f
        if (value >= 0f) views.bar.progress = (value * 100).toInt()
        views.label.text = label
    }

    private fun hideProgress() {
        val views = progressViews() ?: return
        views.box.visibility = View.GONE
        views.bar.isIndeterminate = true
    }

    protected fun toast(text: String) {
        if (view == null) return
        Toast.makeText(requireContext(), text, Toast.LENGTH_SHORT).show()
    }
}
