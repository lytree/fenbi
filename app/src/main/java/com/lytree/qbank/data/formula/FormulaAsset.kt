package com.lytree.qbank.data.formula

import org.json.JSONObject

/**
 * 单条公式的渲染结果（对应服务端 `FormulaAsset`，docs/25 §3.2）。
 *
 * 尺寸一律以 **em** 为单位：服务端按 40px 字号渲染，像素值除以 40 得到 em，
 * 端上再乘当前字号得到实际像素。缺失或非法的元数据一律判为不可用，绝不拿估算值顶替。
 */
data class FormulaAsset(
    val key: String,
    val tex: String,
    val display: Boolean,
    val theme: String,
    val status: String,
    val svgUrl: String?,
    val widthEm: Float,
    val heightEm: Float,
    val depthEm: Float,
    val errorCode: String? = null,
) {

    /** 基线到公式顶部的距离（em）。 */
    val baselineEm: Float get() = heightEm - depthEm

    /**
     * 可显示条件：状态 ready，宽高为有限正数，深度落在 `[0, height]` 内。
     * 服务端偶尔会返回 `NaN`（异常 SVG 尺寸解析），必须在这里挡住。
     */
    val usable: Boolean
        get() = status == "ready" &&
            widthEm.isFinite() && widthEm > 0f &&
            heightEm.isFinite() && heightEm > 0f &&
            depthEm.isFinite() && depthEm >= 0f && depthEm <= heightEm

    companion object {

        /** 服务端渲染成功但尺寸异常时的兜底上限，避免超长公式撑爆布局。 */
        private const val MAX_EM = 4000f

        fun fromJson(json: JSONObject): FormulaAsset? {
            val key = json.optString("key")
            if (!FormulaKey.isValid(key)) return null
            val tex = json.optString("tex")
            val theme = json.optString("theme", FormulaKey.THEME_LIGHT)
                .takeIf { it == FormulaKey.THEME_LIGHT || it == FormulaKey.THEME_DARK }
                ?: FormulaKey.THEME_LIGHT
            val width = json.optDouble("widthEm", 0.0).toFloat()
            val height = json.optDouble("heightEm", 0.0).toFloat()
            val depth = json.optDouble("depthEm", 0.0).toFloat()
            if (width > MAX_EM || height > MAX_EM || depth > MAX_EM) return null
            val asset = FormulaAsset(
                key = key,
                tex = tex,
                display = json.optBoolean("display", false),
                theme = theme,
                status = json.optString("status", "ready"),
                svgUrl = json.optString("svgUrl").takeIf { it.isNotBlank() },
                widthEm = width,
                heightEm = height,
                depthEm = depth,
                errorCode = json.optString("errorCode").takeIf { it.isNotBlank() },
            )
            // 键必须与端上重算的一致，防止服务端版本漂移时用错资源
            if (FormulaKey.of(asset.tex, asset.display, asset.theme) != key) return null
            return asset
        }
    }
}

/** 一批公式的请求单元；`tex` 原样发送，规范化只在算键时做。 */
data class FormulaRequest(
    val tex: String,
    val display: Boolean = false,
    val theme: String = FormulaKey.THEME_LIGHT,
) {
    val key: String get() = FormulaKey.of(tex, display, theme)
}
