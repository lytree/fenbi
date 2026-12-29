package com.lytree.qbank

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.button.MaterialButton
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.MainActivity
import com.lytree.qbank.ui.settings.SettingsExamPrefs
import com.lytree.qbank.ui.widget.FbDialog
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Read-only real learner UI; opt in on an isolated guest emulator. */
@RunWith(AndroidJUnit4::class)
class LearningPaletteInstrumentedTest {
    @Test fun actualStartAndDialogLightAndDark() {
        val i=InstrumentationRegistry.getInstrumentation()
        assumeTrue(InstrumentationRegistry.getArguments().getString("paletteUiLocal")=="true")
        val context=i.targetContext
        assumeTrue(CloudSync.savedIdentity(context)==null)
        val old=SettingsExamPrefs.isNight(context)
        try {
            listOf(false,true).forEach { night ->
                i.runOnMainSync { SettingsExamPrefs.setNight(context,night) }
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    scenario.onActivity { a ->
                        a.findViewById<BottomNavigationView>(R.id.bottomNav).selectedItemId=R.id.nav_recite
                        a.supportFragmentManager.executePendingTransactions()
                        a.findViewById<View>(R.id.calc).performClick()
                        a.supportFragmentManager.executePendingTransactions()
                    }
                    i.waitForIdleSync()
                    scenario.onActivity { a ->
                        val fill=Color.parseColor(if(night) "#8FC4FF" else "#0062CE")
                        val ink=Color.parseColor(if(night) "#15202B" else "#FFFFFF")
                        val b=a.findViewById<MaterialButton>(R.id.btnStart)
                        assertTrue(b.isShown && b.isEnabled)
                        assertEquals(fill,b.backgroundTintList!!.defaultColor)
                        assertEquals(ink,b.currentTextColor)
                        assertTrue(ColorUtils.calculateContrast(ink,fill)>=4.5)
                        assertEquals(fill,a.getColor(R.color.fb_circle_fill))
                        assertTrue(ColorUtils.calculateContrast(a.getColor(R.color.fb_circle_on),fill)>=4.5)
                        // The actual visible control, not only tokens, must render the fill.
                        assertRenderedFill(b,fill)
                        val dialog=FbDialog.confirm(a,"Palette QA",onOk={})
                        try {
                            val ok=dialog.findViewById<TextView>(R.id.btnOk)
                            assertEquals(ink,ok.currentTextColor)
                            // Its real styled drawable resolves the current enabled state.
                            val drawableBitmap=Bitmap.createBitmap(48,32,Bitmap.Config.ARGB_8888)
                            val bg=ok.background.constantState!!.newDrawable().mutate()
                            bg.state=intArrayOf(android.R.attr.state_enabled)
                            bg.setBounds(0,0,48,32)
                            bg.draw(Canvas(drawableBitmap))
                            assertEquals(fill,drawableBitmap.getPixel(24,16))
                            drawableBitmap.recycle()
                        } finally { dialog.dismiss() }
                    }
                }
            }
        } finally { i.runOnMainSync { SettingsExamPrefs.setNight(context,old) } }
    }
    private fun assertRenderedFill(b: View,fill:Int) {
        assertTrue(b.width>16 && b.height>16)
        val bm=Bitmap.createBitmap(b.width,b.height,Bitmap.Config.ARGB_8888)
        try {
            b.draw(Canvas(bm))
            val pixels=IntArray(bm.width*bm.height)
            bm.getPixels(pixels,0,bm.width,0,0,bm.width,bm.height)
            assertTrue("Actual action uses the theme accent",pixels.count{it==fill}>pixels.size/4)
        } finally { bm.recycle() }
    }
}
