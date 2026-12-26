package com.lytree.qbank

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.text.Spanned
import android.text.style.ReplacementSpan
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.render.MathRenderer
import com.lytree.qbank.ui.render.MaterialRenderer
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 公式渲染的仪器测试：原生 RaTeX Span 排版，不允许出现 WebView。
 */
@RunWith(AndroidJUnit4::class)
class MathFormulaInstrumentedTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val hosts = mutableListOf<Activity>()

    @After
    fun finishHosts() {
        instrumentation.runOnMainSync { hosts.forEach { it.finish() } }
        hosts.clear()
    }

    /** 渲染器只在已 attach 的窗口中工作；不能只对裸 View 调 measure/layout。 */
    private fun attachToTestWindow(group: ViewGroup, widthPx: Int) {
        val host = instrumentation.startActivitySync(
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        hosts += host
        instrumentation.runOnMainSync {
            host.addContentView(group, FrameLayout.LayoutParams(widthPx, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        instrumentation.waitForIdleSync()
    }

    @Test
    fun native_math_renders_ratex_spans_and_keeps_invalid_formula() {
        val text = "已知 ${'$'}x_1=\\frac{1}{2}${'$'}，计算 $$\\sum_{i=1}^{n}i=\\frac{n(n+1)}{2}$$；" +
            "错误示例 ${'$'}\\notACommand{x}${'$'} 必须保留可见。"
        val container = FrameLayout(ctx)
        var rendered: View? = null

        instrumentation.runOnMainSync {
            val view = MathRenderer.buildParagraph(ctx, text, night = false, fontSp = 15f)
            rendered = view
            container.addView(view, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT
            ))
        }
        attachToTestWindow(container, dp(360))

        val tv = rendered as? TextView
        assertTrue("公式段落应使用原生 TextView", tv != null)
        assertFalse("安卓端不允许使用 WebView", rendered is WebView)
        assertFalse("视图树里不应出现 WebView", containsWebView(container))

        assertTrue(
            "应为公式生成原生 ReplacementSpan（RaTeX）",
            waitUntil(8_000) { replacementSpanCount(tv!!) >= 2 }
        )
        val content = readText(tv!!)
        assertTrue("非法公式源码必须保留：$content", content.contains("notACommand"))
    }

    @Test
    fun rich_stem_renders_native_span_only() {
        val text = "完整公式 ${'$'}x^2+\\sqrt{4}${'$'}。"
        val container = LinearLayout(ctx)

        instrumentation.runOnMainSync {
            MaterialRenderer.renderStemRich(ctx, container, text)
        }
        attachToTestWindow(container, dp(360))

        val textViews = collectTextViews(container)
        assertTrue("应渲染出原生 TextView", textViews.isNotEmpty())
        assertTrue(
            "题干公式应生成原生 ReplacementSpan",
            waitUntil(8_000) { textViews.any { replacementSpanCount(it) > 0 } }
        )
        assertFalse("视图树里不应出现 WebView", containsWebView(container))
    }

    @Test
    fun wide_formula_shrinks_to_container_width() {
        val widthPx = dp(120)
        val formula = (1..30).joinToString("+") { "a_$it" }
        val text = "${'$'}$formula${'$'}"
        val container = FrameLayout(ctx)
        var rendered: View? = null

        instrumentation.runOnMainSync {
            val view = MathRenderer.buildParagraph(ctx, text, night = false, fontSp = 15f)
            rendered = view
            container.addView(view, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT
            ))
        }
        attachToTestWindow(container, widthPx)

        val tv = rendered as? TextView
        assertTrue("公式段落应使用原生 TextView", tv != null)
        assertTrue(
            "长公式应生成原生 ReplacementSpan（RaTeX）",
            waitUntil(8_000) { replacementSpanCount(tv!!) > 0 }
        )
        val spanWidth = replacementSpanWidth(tv!!)
        assertTrue("公式宽度应缩到容器内：$spanWidth > $widthPx", spanWidth in 1..widthPx)
        assertFalse("视图树里不应出现 WebView", containsWebView(container))
    }

    private fun replacementSpanCount(tv: TextView): Int {
        var count = 0
        instrumentation.runOnMainSync {
            val text = tv.text
            if (text is Spanned) {
                count = text.getSpans(0, text.length, ReplacementSpan::class.java).size
            }
        }
        return count
    }

    private fun replacementSpanWidth(tv: TextView): Int {
        var width = 0
        instrumentation.runOnMainSync {
            val content = tv.text
            if (content is Spanned) {
                val span = content.getSpans(0, content.length, ReplacementSpan::class.java)
                    .firstOrNull() ?: return@runOnMainSync
                width = span.getSize(
                    Paint(),
                    content,
                    content.getSpanStart(span),
                    content.getSpanEnd(span),
                    null
                )
            }
        }
        return width
    }

    private fun dp(value: Int): Int =
        (value * ctx.resources.displayMetrics.density).toInt()

    private fun readText(tv: TextView): String {
        var value = ""
        instrumentation.runOnMainSync { value = tv.text.toString() }
        return value
    }

    private fun waitUntil(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(100)
        }
        return condition()
    }

    private fun collectTextViews(group: ViewGroup): List<TextView> {
        val result = ArrayList<TextView>()
        fun walk(view: View) {
            if (view is TextView) result += view
            if (view is ViewGroup) {
                for (i in 0 until view.childCount) walk(view.getChildAt(i))
            }
        }
        walk(group)
        return result
    }

    private fun containsWebView(group: ViewGroup): Boolean {
        fun walk(view: View): Boolean {
            if (view is WebView) return true
            if (view is ViewGroup) {
                for (i in 0 until view.childCount) if (walk(view.getChildAt(i))) return true
            }
            return false
        }
        return walk(group)
    }
}
