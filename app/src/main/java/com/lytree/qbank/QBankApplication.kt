package com.lytree.qbank

import android.app.Application
import com.lytree.qbank.ui.settings.SettingsExamPrefs
import android.content.ComponentCallbacks2
import com.lytree.qbank.data.recite.MindMapRepository
import com.lytree.qbank.data.recite.ReciteLibraryRepository
import com.lytree.qbank.data.recite.ReciteRepository
import com.lytree.qbank.data.formula.FormulaStore
import com.lytree.qbank.ui.render.ImageLoader
import com.lytree.qbank.ui.render.SvgPictureCache

/**
 * 统一响应系统内存压力。
 *
 * 共享缓存都可以从磁盘 assets / SQLite 重建，因此先收缩、再按压力清空；
 * 不主动清理 Activity 或 View，避免影响当前页面状态。
 */
@Suppress("DEPRECATION") // ComponentCallbacks2 的压力等级仍是目前可用的回调口径。
class QBankApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        SettingsExamPrefs.applyTheme(this)
        com.lytree.qbank.data.cloud.RecordSyncCoordinator.start(this)
        com.lytree.qbank.data.cloud.StudySyncCoordinator.start(this)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_MODERATE ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> {
                ImageLoader.clearMemory()
                FormulaStore.clearMemory()
                SvgPictureCache.clear()
                ReciteRepository.clearMemoryCache()
                ReciteLibraryRepository.clearMemoryCache()
                MindMapRepository.clearMemoryCache()
            }

            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND ||
                level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> {
                ImageLoader.trimMemory(level)
                FormulaStore.trimMemory()
                SvgPictureCache.trim()
                ReciteRepository.clearMemoryCache()
                ReciteLibraryRepository.clearMemoryCache()
                MindMapRepository.clearMemoryCache()
            }

            level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> {
                ImageLoader.trimMemory(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
                FormulaStore.trimMemory()
                SvgPictureCache.trim()
            }

            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE ->
                ImageLoader.trimMemory(level)
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        ImageLoader.clearMemory()
        FormulaStore.clearMemory()
        SvgPictureCache.clear()
        ReciteRepository.clearMemoryCache()
        ReciteLibraryRepository.clearMemoryCache()
        MindMapRepository.clearMemoryCache()
    }
}
