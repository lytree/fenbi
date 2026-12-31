package com.lytree.qbank

import android.content.Context
import android.graphics.Color
import androidx.core.graphics.ColorUtils
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class LearningPaletteTest {
    private val context: Context
        get() = RuntimeEnvironment.getApplication()

    private fun color(id: Int): Int = context.getColor(id)

    private fun assertColor(id: Int, expected: String) =
        assertEquals(expected, Color.parseColor(expected), color(id))

    private fun contrast(foreground: Int, background: Int, minimum: Double = 4.5) {
        val ratio = ColorUtils.calculateContrast(color(foreground), color(background))
        assertTrue("Contrast $ratio must be >= $minimum", ratio >= minimum)
    }

    private fun verifySharedContrast() {
        contrast(R.color.fb_text_on_primary, R.color.fb_primary_solid)
        contrast(R.color.fb_button_on, R.color.fb_button_primary)
        contrast(R.color.fb_button_on, R.color.fb_button_hover)
        contrast(R.color.fb_button_on, R.color.fb_button_pressed)
        contrast(R.color.fb_button_outline, R.color.fb_card_bg, 3.0)
        val button = context.getColorStateList(R.color.fb_button_fill)!!
        val label = context.getColorStateList(R.color.fb_button_text)!!
        val enabled = intArrayOf(android.R.attr.state_enabled)
        val pressed = intArrayOf(android.R.attr.state_enabled, android.R.attr.state_pressed)
        assertEquals(color(R.color.fb_button_primary), button.getColorForState(enabled, 0))
        assertEquals(color(R.color.fb_button_pressed), button.getColorForState(pressed, 0))
        assertEquals(color(R.color.fb_button_on), label.getColorForState(enabled, 0))
        assertEquals(color(R.color.fb_fill), button.getColorForState(intArrayOf(), 0))
        contrast(R.color.fb_success_text, R.color.fb_success_bg)
        contrast(R.color.fb_danger_text, R.color.fb_danger_bg)
        contrast(R.color.fb_text_title, R.color.fb_option_surface)
        contrast(R.color.fb_text_title, R.color.fb_card_bg)
        contrast(R.color.fb_text_secondary, R.color.fb_fill)
        contrast(R.color.fb_text_meta, R.color.fb_page_bg)
        contrast(R.color.fb_circle_on, R.color.fb_circle_fill)
        contrast(R.color.fb_option_badge_on_result, R.color.fb_option_badge_correct)
        contrast(R.color.fb_option_badge_on_result, R.color.fb_option_badge_wrong)
        contrast(R.color.fb_circle_stroke, R.color.fb_card_bg, 3.0)
        contrast(R.color.fb_circle_stroke, R.color.fb_fill, 3.0)
        val tagBackground = ColorUtils.compositeColors(color(R.color.fb_type_tag_bg), color(R.color.fb_card_bg))
        assertTrue(ColorUtils.calculateContrast(color(R.color.fb_type_tag_text), tagBackground) >= 4.5)
        assertColor(R.color.fb_launcher_primary, "#0068D9")
    }

    @Test
    @Config(qualifiers = "notnight")
    fun dayPaletteUsesAppleNeutralSurfacesAndSoftSemanticFeedback() {
        assertColor(R.color.fb_primary, "#0062CE")
        assertColor(R.color.fb_button_primary, "#0062CE")
        assertColor(R.color.fb_page_bg, "#F2F2F7")
        assertColor(R.color.fb_card_bg, "#FFFFFF")
        assertColor(R.color.fb_success, "#176B40")
        assertColor(R.color.fb_danger, "#B42331")
        assertColor(R.color.fb_option_badge_correct, "#087B69")
        assertColor(R.color.fb_option_badge_wrong, "#C13E4E")
        assertColor(R.color.fb_warning, "#875300")
        verifySharedContrast()
    }

    @Test
    @Config(qualifiers = "night")
    fun nightPaletteResolvesSoftAppleSurfacesWithDarkOnPrimaryText() {
        assertColor(R.color.fb_primary, "#8FC4FF")
        assertColor(R.color.fb_button_primary, "#8FC4FF")
        assertColor(R.color.fb_page_bg, "#1C1C1E")
        assertColor(R.color.fb_card_bg, "#2C2C2E")
        assertColor(R.color.fb_success, "#9AD5AC")
        assertColor(R.color.fb_danger, "#F3A7AD")
        assertColor(R.color.fb_option_badge_correct, "#286E61")
        assertColor(R.color.fb_option_badge_wrong, "#A03E49")
        assertColor(R.color.fb_warning, "#F3C687")
        assertColor(R.color.fb_night_sheet_bg, "#1C1C1E")
        assertColor(R.color.fb_night_material_bg, "#2C2C2E")
        assertColor(R.color.fb_night_success_bg, "#293730")
        assertColor(R.color.fb_night_danger_bg, "#372D32")
        assertColor(R.color.fb_night_option_success_border, "#52685B")
        assertColor(R.color.fb_night_option_danger_border, "#74565F")
        verifySharedContrast()
    }
}
