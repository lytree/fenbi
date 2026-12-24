package com.lytree.qbank

import com.lytree.qbank.ui.render.SvgFormulaSpan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * SVG 公式的尺寸与基线换算（TR-6.2）。
 *
 * 只测纯计算部分：像素宽高、等比缩放与下限、非法元数据处理。
 * 真正的绘制与基线落位需要真机截图走查，见 docs/25 §7。
 */
class SvgFormulaSpanTest {

    private fun style(
        widthEm: Float,
        heightEm: Float,
        depthEm: Float,
        fontPx: Float,
        available: Int,
    ) = SvgFormulaSpan.computeStyle(widthEm, heightEm, depthEm, fontPx, available)

    @Test
    fun pixels_follow_font_size() {
        val s = requireNotNull(style(2.0f, 1.0f, 0.2f, fontPx = 40f, available = 1000))
        assertEquals(80f, s.widthPx, 1e-4f)
        assertEquals(40f, s.heightPx, 1e-4f)
        assertEquals(8f, s.depthPx, 1e-4f)
    }

    @Test
    fun wide_formula_scales_uniformly() {
        // 200px 宽，可用 100px → 缩到一半，高与深度同比
        val s = requireNotNull(style(5.0f, 2.0f, 0.5f, fontPx = 40f, available = 100))
        assertEquals(100f, s.widthPx, 1e-4f)
        assertEquals(40f, s.heightPx, 1e-4f)
        assertEquals(10f, s.depthPx, 1e-4f)
    }

    @Test
    fun narrow_container_never_overflows() {
        // 可用宽度只有 10px：等比缩到 10px 宽，绝不允许横向溢出
        val s = requireNotNull(style(10.0f, 1.0f, 0.0f, fontPx = 40f, available = 10))
        assertEquals(10f, s.widthPx, 1e-3f)
        assertEquals(1f, s.heightPx, 1e-3f)
        assertEquals(0f, s.depthPx, 1e-3f)
    }

    @Test
    fun unknown_width_does_not_scale() {
        val s = requireNotNull(style(5.0f, 2.0f, 0.5f, fontPx = 40f, available = 0))
        assertEquals(200f, s.widthPx, 1e-4f)
    }

    @Test
    fun invalid_metadata_is_rejected() {
        assertNull(style(0f, 1f, 0f, 40f, 100))
        assertNull(style(-1f, 1f, 0f, 40f, 100))
        assertNull(style(1f, 0f, 0f, 40f, 100))
        assertNull(style(1f, 1f, 1.5f, 40f, 100))
        assertNull(style(1f, 1f, -0.1f, 40f, 100))
        assertNull(style(Float.NaN, 1f, 0f, 40f, 100))
        assertNull(style(1f, 1f, 0f, 0f, 100))
        assertNull(style(1f, 1f, 0f, Float.NaN, 100))
    }
}
