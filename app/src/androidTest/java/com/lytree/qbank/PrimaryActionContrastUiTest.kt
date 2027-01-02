package com.lytree.qbank

import android.content.res.Configuration
import android.view.ContextThemeWrapper
import android.view.LayoutInflater
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.material.button.MaterialButton
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Native activity layouts share the real primary action style, not the default ghost tint. */
@RunWith(AndroidJUnit4::class)
class PrimaryActionContrastUiTest {
    @Test fun lessonGradingAndWritingUseReadablePrimaryActionsInBothThemes() {
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.runOnMainSync {
            val ctx = inst.targetContext
            for (mode in listOf(Configuration.UI_MODE_NIGHT_NO, Configuration.UI_MODE_NIGHT_YES)) {
                val config = Configuration(ctx.resources.configuration).apply {
                    uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode
                }
                val theme = ContextThemeWrapper(ctx.createConfigurationContext(config), R.style.Theme_QBank)
                val expectedFill = ContextCompat.getColor(theme, R.color.fb_button_primary)
                val expectedText = ContextCompat.getColor(theme, R.color.fb_button_on)
                for ((layout, id) in listOf(
                    R.layout.activity_lesson_player to R.id.btnNext,
                    R.layout.activity_grading to R.id.btnSaveNext,
                    R.layout.activity_writing to R.id.btnSave
                )) {
                    val action = LayoutInflater.from(theme).inflate(layout, null).findViewById<MaterialButton>(id)
                    action.isEnabled = true
                    val tint = requireNotNull(action.backgroundTintList)
                    val fill = tint.getColorForState(action.drawableState, tint.defaultColor)
                    assertEquals(expectedFill, fill)
                    assertEquals(expectedText, action.currentTextColor)
                    assertTrue("primary action contrast in $mode: ${ColorUtils.calculateContrast(action.currentTextColor, fill)}", ColorUtils.calculateContrast(action.currentTextColor, fill) >= 4.5)
                    action.isEnabled = false
                    assertEquals(ContextCompat.getColor(theme, R.color.fb_fill), tint.getColorForState(action.drawableState, tint.defaultColor))
                }
            }
        }
    }
}
