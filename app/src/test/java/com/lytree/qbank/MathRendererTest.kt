package com.lytree.qbank

import com.lytree.qbank.ui.render.MathRenderer
import org.junit.Assert.assertEquals
import org.junit.Test

/** 公式宽度换算的纯 JVM 测试。 */
class MathRendererTest {

    @Test
    fun wide_formula_scales_down_proportionally() {
        // 10 × 100 / 200 × 0.98 = 4.9
        assertEquals(4.9f, MathRenderer.fitFontDp(10f, 200, 100), 0.0001f)
    }

    @Test
    fun formula_that_fits_keeps_font_size() {
        assertEquals(10f, MathRenderer.fitFontDp(10f, 100, 100), 0.0001f)
        assertEquals(10f, MathRenderer.fitFontDp(10f, 80, 100), 0.0001f)
    }

    @Test
    fun invalid_width_keeps_font_size() {
        assertEquals(10f, MathRenderer.fitFontDp(10f, 200, 0), 0.0001f)
        assertEquals(10f, MathRenderer.fitFontDp(10f, 0, 100), 0.0001f)
        assertEquals(0f, MathRenderer.fitFontDp(0f, 200, 100), 0.0001f)
    }
}
