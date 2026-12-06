package com.lytree.qbank.ui

import android.content.Context
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R

/**
 * 数学公式的本地渲染入口（不使用 WebView）。
 *
 * 采用 shiroha-quiz 的原生方案：把常见 LaTeX 片段转成可读的 Unicode / 括号文本，
 * 继续交给普通 TextView 显示。字号缩放、行距、字色与普通题干完全一致，
 * 也不会引入 WebView 的加载、滑动与内存问题。
 */
object MathRenderer {
    private val FORMULA = Regex("""(\$\$[\s\S]+?\$\$|(?<!\\)\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])""")

    fun containsFormula(text: String): Boolean = FORMULA.containsMatchIn(text)

    /** 清空公式容器；原生方案没有额外资源需要回收。 */
    fun clear(container: ViewGroup) {
        container.removeAllViews()
    }

    fun buildParagraph(
        context: Context,
        text: String,
        night: Boolean,
        fontSp: Float,
        lineSpacingDp: Float = 6f,
        textColorRes: Int? = null
    ): View {
        val formatted = LatexDisplayFormatter.format(text)
        return TextView(context).apply {
            this.text = InlineMarkdown.render(context, formatted)
            setTextColor(
                ContextCompat.getColor(
                    context,
                    textColorRes ?: if (night) R.color.fb_night_text_body else R.color.fb_text_body
                )
            )
            setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSp)
            setLineSpacing(dp(context, lineSpacingDp), 1f)
        }
    }

    private fun dp(context: Context, value: Float): Float =
        value * context.resources.displayMetrics.density
}
