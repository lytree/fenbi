package com.lytree.qbank.ui

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.lytree.qbank.R
import org.json.JSONArray
import org.json.JSONObject

/**
 * 数学公式的离线渲染入口。
 *
 * 仅对包含 `$...$` / `$$...$$` / `\(...\)` / `\[...\]` 的段落启用 WebView；
 * 普通文字继续走原生 TextView，避免 100 题普通试卷承担 WebView 成本。
 * KaTeX 资源位于 assets/katex，trust=false，不访问网络。
 */
object MathRenderer {
    private val FORMULA = Regex("""(\$\$[\s\S]+?\$\$|(?<!\\)\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])""")

    fun containsFormula(text: String): Boolean = FORMULA.containsMatchIn(text)

    /** 回收段落中的 WebView，防止 ViewPager 复用容器时泄漏。 */
    fun clear(container: ViewGroup) {
        destroyWebViews(container)
        container.removeAllViews()
    }

    /** 销毁视图树中的公式 WebView；调用方随后可安全移除整棵树。 */
    fun destroyWebViews(view: View) {
        if (view is WebView) {
            view.destroy()
            return
        }
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) destroyWebViews(view.getChildAt(i))
        }
    }

    fun buildParagraph(
        context: Context,
        text: String,
        night: Boolean,
        fontSp: Float,
        lineSpacingDp: Float = 6f,
        textColorRes: Int? = null
    ): View {
        if (!containsFormula(text)) {
            return TextView(context).apply {
                this.text = InlineMarkdown.render(context, text)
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
        return FormulaParagraphView(context, text, night, fontSp, textColorRes)
    }

    private fun dp(context: Context, value: Float): Float =
        value * context.resources.displayMetrics.density

    @SuppressLint("SetJavaScriptEnabled")
    private class FormulaParagraphView(
        context: Context,
        text: String,
        night: Boolean,
        fontSp: Float,
        textColorRes: Int?
    ) : WebView(context) {
        init {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(context, 24f).toInt()
            )
            setBackgroundColor(Color.TRANSPARENT)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.javaScriptEnabled = true
            settings.allowFileAccess = true
            settings.allowContentAccess = false
            settings.allowFileAccessFromFileURLs = false
            settings.allowUniversalAccessFromFileURLs = false
            settings.domStorageEnabled = false
            settings.textZoom = 100
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    evaluateJavascript("renderParagraph()", null)
                }
            }
            addJavascriptInterface(HeightBridge(), "QBankHeight")

            val color = ContextCompat.getColor(
                context,
                textColorRes ?: if (night) R.color.fb_night_text_body else R.color.fb_text_body
            )
            val hex = String.format("#%06X", 0xFFFFFF and color)
            val payload = JSONArray()
            splitSegments(text).forEach { (formula, display, value) ->
                payload.put(JSONObject().apply {
                    put("formula", formula)
                    put("display", display)
                    put("value", value)
                })
            }
            // 题干是不可信输入；防止 </script> 提前结束内联脚本。
            val payloadJson = payload.toString()
                .replace("<", "\\u003c")
                .replace("\u2028", "\\u2028")
                .replace("\u2029", "\\u2029")
            // viewport 下 1 CSS px ≈ 1dp；调用方传入的已经是最终 sp，不能再乘 density，
            // 否则 WebView 会把字号和行高二次放大，公式题甚至一屏只能显示一行。
            val fontCssPx = fontSp
            val html = """
                <!doctype html>
                <html><head><meta charset="utf-8">
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <link rel="stylesheet" href="katex.min.css">
                <style>
                  html,body{margin:0;padding:0;background:transparent;overflow:hidden}
                  body{color:$hex;font-size:${fontCssPx}px;line-height:1.65;
                       font-family:sans-serif;word-wrap:break-word}
                  .seg{white-space:pre-wrap}
                  .katex{font-size:1.08em}
                  .katex-display{margin:.45em 0;overflow-x:auto;overflow-y:hidden}
                  .katex-error{color:inherit;background:rgba(180,60,60,.12);padding:2px 4px}
                  code{font-family:monospace;background:rgba(127,127,127,.16);border-radius:3px;padding:1px 3px}
                </style></head><body><div id="content"></div>
                <script src="katex.min.js"></script>
                <script>
                const segments = $payloadJson;
                function esc(s){return s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
                function inline(s){
                  return esc(s).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
                    .replace(/`([^`]+)`/g,'<code>$1</code>');
                }
                function renderParagraph(){
                  const root=document.getElementById('content');
                  for(const seg of segments){
                    if(!seg.formula){
                      const span=document.createElement('span');
                      span.className='seg'; span.innerHTML=inline(seg.value); root.appendChild(span);
                    }else{
                      const span=document.createElement('span');
                      if(seg.display) root.appendChild(document.createElement('div'));
                      try{
                        katex.render(seg.value,span,{displayMode:seg.display,throwOnError:false,
                          trust:false,strict:'ignore',output:'htmlAndMathml'});
                      }catch(e){ span.textContent=seg.value; }
                      root.appendChild(span);
                    }
                  }
                  requestAnimationFrame(()=>{
                    const h=Math.ceil(document.body.scrollHeight);
                    QBankHeight.onHeight(h);
                  });
                }
                </script></body></html>
            """.trimIndent()
            loadDataWithBaseURL("file:///android_asset/katex/", html, "text/html", "utf-8", null)
        }

        private fun splitSegments(text: String): List<Triple<Boolean, Boolean, String>> {
            val result = ArrayList<Triple<Boolean, Boolean, String>>()
            var last = 0
            FORMULA.findAll(text).forEach { match ->
                if (match.range.first > last) {
                    result += Triple(false, false, text.substring(last, match.range.first))
                }
                val raw = match.value
                val display = raw.startsWith("$$") || raw.startsWith("\\[")
                val start = when {
                    raw.startsWith("$$") -> 2
                    raw.startsWith("\\(") || raw.startsWith("\\[") -> 2
                    else -> 1
                }
                val end = when {
                    raw.endsWith("$$") -> 2
                    raw.endsWith("\\)") || raw.endsWith("\\]") -> 2
                    else -> 1
                }
                result += Triple(true, display, raw.substring(start, raw.length - end))
                last = match.range.last + 1
            }
            if (last < text.length) result += Triple(false, false, text.substring(last))
            return result
        }

        inner class HeightBridge {
            @JavascriptInterface
            fun onHeight(cssPx: Int) {
                val px = (cssPx * resources.displayMetrics.density).toInt()
                post {
                    if (px > 0 && layoutParams.height != px) {
                        layoutParams = layoutParams.apply { height = px }
                        requestLayout()
                    }
                }
            }
        }
    }
}
