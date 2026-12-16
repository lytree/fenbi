package com.lytree.qbank.ui.settings

import android.content.Context
import android.content.SharedPreferences
import androidx.appcompat.app.AppCompatDelegate

/**
 * 设置页与答题页共用的显示偏好。
 *
 * 文件名和键名必须与 `ExamActivity` 内的私有常量保持一致：
 * 夜间模式由这里统一写入，避免后台页面保存其他偏好时覆盖当前主题。
 */
internal object SettingsExamPrefs {

    const val FILE = "exam_prefs"
    const val KEY_FONT_SCALE = "font_scale"
    private const val KEY_NIGHT = "night_mode"
    const val KEY_MULTI_BROWSE = "multi_browse"
    const val KEY_PRACTICE = "practice_mode"

    fun isNight(context: Context) = of(context).getBoolean(KEY_NIGHT, false)

    fun setNight(context: Context, on: Boolean) {
        of(context).edit().putBoolean(KEY_NIGHT, on).apply()
        applyTheme(context)
    }

    fun applyTheme(context: Context) {
        AppCompatDelegate.setDefaultNightMode(
            if (isNight(context)) AppCompatDelegate.MODE_NIGHT_YES else AppCompatDelegate.MODE_NIGHT_NO
        )
    }

    fun of(context: Context): SharedPreferences =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
