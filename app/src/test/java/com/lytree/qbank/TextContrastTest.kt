package com.lytree.qbank

import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class TextContrastTest {
    private val context = RuntimeEnvironment.getApplication()

    @Test
    fun body_meta_hint_and_primary_meet_aa_on_light_backgrounds() {
        listOf(
            R.color.fb_text_title,
            R.color.fb_text_body,
            R.color.fb_text_secondary,
            R.color.fb_text_meta,
            R.color.fb_text_hint,
            R.color.fb_primary
        ).forEach { foreground ->
            listOf(R.color.fb_card_bg, R.color.fb_page_bg, R.color.fb_primary_soft).forEach { background ->
                val ratio = contrast(foreground, background)
                assertTrue(
                    "color ${context.resources.getResourceEntryName(foreground)} on " +
                        "${context.resources.getResourceEntryName(background)} = $ratio < 4.5",
                    ratio >= 4.5
                )
            }
        }
        assertTrue(
            "主按钮白字对比度应至少 4.5",
            contrast(R.color.fb_white, R.color.fb_primary) >= 4.5
        )
    }

    @Test
    fun night_body_and_meta_meet_aa_on_night_surfaces() {
        listOf(
            R.color.fb_night_text,
            R.color.fb_night_text_body,
            R.color.fb_night_text_meta
        ).forEach { foreground ->
            listOf(R.color.fb_night_card, R.color.fb_night_bg, R.color.fb_night_bar).forEach { background ->
                val ratio = contrast(foreground, background)
                assertTrue(
                    "night color ${context.resources.getResourceEntryName(foreground)} on " +
                        "${context.resources.getResourceEntryName(background)} = $ratio < 4.5",
                    ratio >= 4.5
                )
            }
        }
    }

    private fun contrast(foregroundRes: Int, backgroundRes: Int): Double {
        val foreground = context.getColor(foregroundRes)
        val background = context.getColor(backgroundRes)
        val fg = relativeLuminance(foreground)
        val bg = relativeLuminance(background)
        val lighter = maxOf(fg, bg)
        val darker = minOf(fg, bg)
        return (lighter + 0.05) / (darker + 0.05)
    }

    private fun relativeLuminance(color: Int): Double {
        fun channel(value: Int): Double {
            val s = value / 255.0
            return if (s <= 0.04045) s / 12.92 else Math.pow((s + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel((color shr 16) and 0xFF) +
            0.7152 * channel((color shr 8) and 0xFF) +
            0.0722 * channel(color and 0xFF)
    }
}
