package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.webkit.WebView
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.ui.MaterialPopupActivity
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class MathFormulaInstrumentedTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test
    fun offline_katex_renders_fraction_sum_and_invalid_formula_without_network() {
        val text = "已知 ${'$'}x_1=\\frac{1}{2}${'$'}，计算 $$\\sum_{i=1}^{n}i=\\frac{n(n+1)}{2}$$；" +
            "错误示例 ${'$'}\\notACommand{x}${'$'} 必须保留可见。"
        val activity = instrumentation.startActivitySync(
            Intent(ctx, MaterialPopupActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(MaterialPopupActivity.EXTRA_MATERIAL, text)
        ) as MaterialPopupActivity
        val container = activity.findViewById<android.widget.LinearLayout>(R.id.materialContent)
        val webView = waitForWebView(container)
        assertTrue("公式段落应使用离线 WebView", webView != null)
        var jsResult = "null"
        val deadline = System.currentTimeMillis() + 8000
        while (System.currentTimeMillis() < deadline && !jsResult.contains("katex\\\":true")) {
            val latch = CountDownLatch(1)
            instrumentation.runOnMainSync {
                webView!!.evaluateJavascript(
                    "JSON.stringify({katex:!!document.querySelector('.katex')," +
                        "error:document.body.innerText.includes('notACommand')," +
                        "overflow:document.body.scrollWidth<=document.documentElement.clientWidth+1," +
                        "ready:document.readyState,text:document.body?document.body.innerText.slice(0,80):''})"
                ) { value ->
                    jsResult = value ?: "null"
                    latch.countDown()
                }
            }
            latch.await(2, TimeUnit.SECONDS)
            if (!jsResult.contains("katex\\\":true")) Thread.sleep(250)
        }
        var webStatus = ""
        instrumentation.runOnMainSync {
            webStatus = "progress=${webView!!.progress} height=${webView.height} url=${webView.url}"
        }
        assertTrue("KaTeX JS 应在时限内执行，last=$jsResult $webStatus", jsResult.contains("katex\\\":true"))
        assertTrue("应生成 KaTeX 节点：$jsResult", jsResult.contains("katex\\\":true"))
        assertTrue("非法公式源码应可见：$jsResult", jsResult.contains("error\\\":true"))
        assertTrue("内容不应横向溢出：$jsResult", jsResult.contains("overflow\\\":true"))

        instrumentation.runOnMainSync {
            com.lytree.qbank.ui.MaterialRenderer.renderStemRich(
                activity, container, "普通文本 ${'$'}5 未闭合"
            )
        }
        assertTrue(
            "无完整公式时应退回原生 TextView",
            container.childCount == 1 && container.getChildAt(0) is TextView
        )
        activity.finish()
    }

    private fun waitForWebView(container: android.view.ViewGroup): WebView? {
        val deadline = System.currentTimeMillis() + 8000
        while (System.currentTimeMillis() < deadline) {
            var found: WebView? = null
            instrumentation.runOnMainSync {
                for (i in 0 until container.childCount) {
                    val child = container.getChildAt(i)
                    if (child is WebView) found = child
                }
            }
            if (found != null && found!!.height > 40) return found
            Thread.sleep(100)
        }
        return null
    }
}
