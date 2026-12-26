package com.lytree.qbank.ui.layout

import com.lytree.qbank.ui.*

import android.view.View
import android.view.Window
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Android 15（targetSdk 35）强制 edge-to-edge 后，贴在屏幕底部的操作条必须自己
 * 让出系统导航栏高度，否则按钮会被手势条压住。
 */
fun View.applyNavBarBottomPadding() {
    val base = paddingBottom
    ViewCompat.setOnApplyWindowInsetsListener(this) { v, insets ->
        val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
        if (v.paddingBottom != base + nav) {
            v.setPadding(v.paddingLeft, v.paddingTop, v.paddingRight, base + nav)
        }
        insets
    }
    ViewCompat.requestApplyInsets(this)
}

/**
 * 系统栏上色。API 35 起 `statusBarColor` / `navigationBarColor` 已废弃：Android 15+ 由系统
 * 强制 edge-to-edge，条形区域露出的是窗口底色，这两个属性不再生效；低版本仍靠它们上色。
 * 整个工程只在这里 touch 一次废弃 API，页面里不要再直接赋值。
 */
@Suppress("DEPRECATION")
fun Window.applySystemBarColors(statusBar: Int, navigationBar: Int = statusBar) {
    statusBarColor = statusBar
    navigationBarColor = navigationBar
}

/** 系统栏图标配色：深色底配浅色图标（[darkIcons] = false），浅色底配深色图标（true） */
fun Window.applySystemBarIcons(darkIcons: Boolean) {
    WindowCompat.getInsetsController(this, decorView).apply {
        isAppearanceLightStatusBars = darkIcons
        isAppearanceLightNavigationBars = darkIcons
    }
}
