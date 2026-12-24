package com.lytree.qbank.data.media

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

/**
 * 离线资源的下载偏好（docs/25 §7、FR-5.7）。
 *
 * 目前只有一个开关：[WIFI_ONLY_IMAGES]。公式 SVG 单条通常只有几 KB，全部预取对流量影响很小；
 * 真正吃流量的是 `/v1/files` 配图，所以开关只作用于配图。
 *
 * 开关状态存在自己的 SharedPreferences 里，跟着「清除数据」一起走，不进备份包——
 * 它只是本机网络偏好，换机没必要带过去。
 */
object MediaPrefs {

    private const val PREFS = "qbank_media_prefs"
    private const val WIFI_ONLY_IMAGES = "wifi_only_images"

    /** 默认只在非计费网络下预取配图：用户主动同步题库时不会悄悄吃掉几百兆流量。 */
    fun wifiOnlyImages(context: Context): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return prefs.getBoolean(WIFI_ONLY_IMAGES, true)
    }

    fun setWifiOnlyImages(context: Context, value: Boolean) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(WIFI_ONLY_IMAGES, value).apply()
    }

    /**
     * 当前是否允许预取配图。
     *
     * 关掉开关就永远允许；开着时只在非计费网络（Wi-Fi / 以太网）下允许。
     * 取不到网络信息（权限被回收、飞行模式）按「不允许」处理，避免误判成 Wi-Fi 后
     * 用移动网络下载一大批图片。
     */
    fun allowImagePrefetch(context: Context): Boolean {
        if (!wifiOnlyImages(context)) return true
        val manager = context.applicationContext
            .getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val network = manager.activeNetwork ?: return false
        val capabilities = manager.getNetworkCapabilities(network) ?: return false
        if (!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }
}
