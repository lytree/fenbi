package com.lytree.qbank.ui

import com.lytree.qbank.ui.layout.ScreenAdapt
import com.lytree.qbank.ui.layout.applyNavBarBottomPadding
import com.lytree.qbank.ui.render.MaterialRenderer

import android.os.Bundle
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.doOnPreDraw
import com.lytree.qbank.ui.layout.MaterialReadingStore
import com.lytree.qbank.R
import com.lytree.qbank.databinding.ActivityMaterialPopupBinding

/**
 * 「弹出材料」只读整页。
 *
 * 答题页就地左右分屏（[ExamActivity] 的左栏）与解析页都会进这里——栏内只有半屏宽，
 * 表格 / 图表常挤成一团，弹到整页看。A- / A+ 调字号。
 */
class MaterialPopupActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_MATERIAL = "material"
        const val EXTRA_NIGHT = "night"
        const val EXTRA_FONT_SCALE = "font_scale"
        const val EXTRA_READING_KEY = "material_reading_key"
        private const val STATE_FONT_SCALE = "state_font_scale"
        private const val STATE_MATERIAL = "state_material"
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putFloat(STATE_FONT_SCALE, fontScale)
        outState.putString(STATE_MATERIAL, material)
    }

    private lateinit var binding: ActivityMaterialPopupBinding

    private var night = false
    private var fontScale = 1f
    private var material = ""
    private var readingKey = ""
    private var readingRestorePending = false
    private var readingEpoch = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 手机锁竖屏 / 平板跟随旋转（方向锁是 Activity 级的，答题页锁了这里也要跟着锁）
        ScreenAdapt.applyOrientation(this)
        binding = ActivityMaterialPopupBinding.inflate(layoutInflater)
        setContentView(binding.root)

        night = intent.getBooleanExtra(EXTRA_NIGHT, false)
        fontScale = savedInstanceState?.getFloat(STATE_FONT_SCALE)
            ?: intent.getFloatExtra(EXTRA_FONT_SCALE, 1f)
        material = savedInstanceState?.getString(STATE_MATERIAL)
            ?: intent.getStringExtra(EXTRA_MATERIAL).orEmpty()
        if (material.isBlank()) { finish(); return }
        readingKey = intent.getStringExtra(EXTRA_READING_KEY).orEmpty()

        setupTitleBar()
        applyNightMode()
        renderMaterial()
    }

    private fun setupTitleBar() {
        binding.titleBar.setTitle(getString(R.string.split_material_title))
        binding.titleBar.addTextAction("A-") {
            rememberReading()
            fontScale = (fontScale - 0.15f).coerceAtLeast(0.85f)
            renderMaterial()
        }
        binding.titleBar.addTextAction("A+") {
            rememberReading()
            fontScale = (fontScale + 0.15f).coerceAtMost(1.6f)
            renderMaterial()
        }
    }

    override fun onPause() {
        rememberReading()
        super.onPause()
    }

    private fun rememberReading() {
        if (::binding.isInitialized && readingKey.isNotEmpty() && !readingRestorePending)
            MaterialReadingStore.save(this, readingKey, binding.materialScroll.scrollY)
    }

    private fun renderMaterial() {
        val token = ++readingEpoch
        readingRestorePending = readingKey.isNotEmpty()
        // 页面空间比题目卡里大，图表按 1.4 倍高画，刻度与折线更好读
        MaterialRenderer.render(this, binding.materialContent, material, night, fontScale)
        binding.materialContent.applyNavBarBottomPadding()
        binding.materialScroll.scrollTo(0, 0)
        if (readingKey.isNotEmpty()) binding.materialScroll.doOnPreDraw {
            if (token == readingEpoch) {
                binding.materialScroll.scrollTo(0, MaterialReadingStore.load(this, readingKey))
                readingRestorePending = false
            }
        }
    }

    private fun applyNightMode() {
        binding.root.setBackgroundColor(color(R.color.fb_night_bg, R.color.fb_page_bg))
        binding.titleBar.setBackgroundColor(color(R.color.fb_night_bar, R.color.fb_bar_bg))
        binding.titleBar.findViewById<TextView>(R.id.tvTitle)?.setTextColor(
            color(R.color.fb_night_text, R.color.fb_text_title)
        )
        binding.topDivider.setBackgroundColor(color(R.color.fb_night_divider, R.color.divider))
        binding.leftPane.setBackgroundColor(color(R.color.fb_night_material_bg, R.color.fb_split_bg))
    }

    private fun color(nightRes: Int, dayRes: Int): Int =
        ContextCompat.getColor(this, if (night) nightRes else dayRes)
}
