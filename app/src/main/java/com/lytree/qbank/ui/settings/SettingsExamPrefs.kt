package com.lytree.qbank.ui.settings

import android.content.Context
import android.content.SharedPreferences

/**
 * 设置页与答题页共用的显示偏好。
 *
 * 文件名和键名必须与 `ExamActivity` 内的私有常量保持一致：
 * 设置页只负责提前展示和修改，答题页仍按原逻辑加载，不引入第二套偏好体系。
 */
internal object SettingsExamPrefs {

    const val FILE = "exam_prefs"
    const val KEY_FONT_SCALE = "font_scale"
    const val KEY_NIGHT = "night_mode"
    const val KEY_MULTI_BROWSE = "multi_browse"
    const val KEY_PRACTICE = "practice_mode"

    fun of(context: Context): SharedPreferences =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
