package com.lytree.qbank.data.formula

import java.security.MessageDigest

/**
 * 公式缓存键：与 `tools/contracts/formula.mjs`、`server/QBank.Rendering/FormulaModels.cs`
 * 三端必须逐字节一致，否则同一道题在 Web、服务端和 Android 会算出不同键，缓存与清单都对不上。
 *
 * 键 = SHA-256(规范化文本)，输出 64 位小写十六进制；任何影响输出的参数（版本、字号、
 * padding、描边、主题）变化都必须改变键。
 */
object FormulaKey {

    const val SCHEMA_VERSION = 1
    const val RENDERER_NAME = "ratex-svg"
    const val RENDERER_VERSION = "0.1.16"
    const val FONT_SIZE = 40
    const val PADDING = 0
    const val STROKE_WIDTH = 1.5

    const val THEME_LIGHT = "light"
    const val THEME_DARK = "dark"

    private const val HEX = "0123456789abcdef"

    /** 只做 CRLF/CR → LF 与首尾空白裁剪，不改 TeX 语义。 */
    fun normalize(tex: String?): String =
        (tex ?: "").replace("\r\n", "\n").replace('\r', '\n').trim()

    /** 参与哈希的规范化文本；格式与共享实现的模板字符串一一对应。 */
    fun canonical(tex: String?, display: Boolean, theme: String = THEME_LIGHT): String {
        require(theme == THEME_LIGHT || theme == THEME_DARK) { "theme must be light or dark" }
        return buildString {
            append("qbank.formula.v").append(SCHEMA_VERSION).append('\n')
            append("renderer=").append(RENDERER_NAME).append('@').append(RENDERER_VERSION).append('\n')
            append("theme=").append(theme).append('\n')
            append("display=").append(if (display) "true" else "false").append('\n')
            append("fontSize=").append(FONT_SIZE).append('\n')
            append("padding=").append(PADDING).append('\n')
            append("strokeWidth=").append(STROKE_WIDTH).append('\n')
            append("tex=").append(normalize(tex))
        }
    }

    fun of(tex: String?, display: Boolean, theme: String = THEME_LIGHT): String =
        sha256Hex(canonical(tex, display, theme))

    fun themeFor(night: Boolean): String = if (night) THEME_DARK else THEME_LIGHT

    /** 只接受服务端约定的 64 位小写十六进制，避免把路径片段当键使用。 */
    fun isValid(key: String?): Boolean =
        key != null && key.length == 64 && key.all { it in '0'..'9' || it in 'a'..'f' }

    fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        val out = StringBuilder(digest.size * 2)
        for (byte in digest) {
            val value = byte.toInt() and 0xFF
            out.append(HEX[value ushr 4]).append(HEX[value and 0x0F])
        }
        return out.toString()
    }
}
