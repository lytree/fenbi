package com.lytree.qbank

import com.lytree.qbank.ui.render.LatexSegment
import com.lytree.qbank.ui.render.LatexSegmenter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 公式边界识别的纯 JVM 测试；公式排版本身由 RaTeX 负责。 */
class LatexSegmenterTest {

    @Test
    fun splits_inline_and_display_formulas() {
        val segments = LatexSegmenter.split("已知 ${'$'}x_1=\\frac{1}{2}${'$'}，算 $$\\sum_{i=1}^{n}i$$。")
        val math = segments.filterIsInstance<LatexSegment.Math>()
        assertEquals(2, math.size)
        assertEquals("x_1=\\frac{1}{2}", math[0].latex)
        assertEquals(false, math[0].display)
        assertEquals("\\sum_{i=1}^{n}i", math[1].latex)
        assertEquals(true, math[1].display)
    }

    @Test
    fun escapes_dollar_and_ignores_code_blocks() {
        assertEquals(
            0,
            LatexSegmenter.split("价格 \\${'$'}5，代码 `${'$'}x${'$'}` 不算公式").filterIsInstance<LatexSegment.Math>().size
        )
    }

    @Test
    fun rejects_unclosed_or_currency_dollar() {
        assertTrue(
            LatexSegmenter.split("普通文本 ${'$'}5 未闭合").none { it is LatexSegment.Math }
        )
    }
}
