package com.lytree.qbank

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.ui.MathRenderer
import com.lytree.qbank.ui.MaterialRenderer
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 公式渲染的仪器测试：Android 端走原生 TextView，不允许出现 WebView。
 */
@RunWith(AndroidJUnit4::class)
class MathFormulaInstrumentedTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test
    fun native_math_formats_symbols_and_keeps_invalid_formula() {
        val text = "已知 ${'$'}x_1=\\frac{1}{2}${'$'}，计算 $$\\sum_{i=1}^{n}i=\\frac{n(n+1)}{2}$$；" +
            "错误示例 ${'$'}\\notACommand{x}${'$'} 必须保留可见。"

        var rendered: View? = null
        instrumentation.runOnMainSync {
            rendered = MathRenderer.buildParagraph(ctx, text, night = false, fontSp = 15f)
        }

        val tv = rendered as? TextView
        assertTrue("公式段落应使用原生 TextView", tv != null)
        assertFalse("安卓端不允许使用 WebView", rendered is WebView)

        val plain = tv!!.text.toString()
        assertTrue("分式应转成 1/2：$plain", plain.contains("1/2"))
        assertTrue("求和符号应保留：$plain", plain.contains("∑"))
        assertTrue("复合分式应转成 n(n+1)/2：$plain", plain.contains("n(n+1)/2"))
        assertTrue("非法公式源码必须保留：$plain", plain.contains("notACommand"))
        assertFalse("定界符不应原样露出：$plain", plain.contains("$"))
    }

    @Test
    fun rich_stem_renders_native_text_view_only() {
        val text = "普通文本 ${'$'}5 未闭合，" +
            "完整公式 ${'$'}x^2+\\sqrt{4}${'$'}。"
        val container = LinearLayout(ctx)

        instrumentation.runOnMainSync {
            MaterialRenderer.renderStemRich(ctx, container, text)
        }

        assertTrue("应渲染出内容", container.childCount > 0)
        assertTrue("应包含原生 TextView", collectTextViews(container).isNotEmpty())
        assertFalse("视图树里不应出现 WebView", containsWebView(container))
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
