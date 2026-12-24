package com.lytree.qbank.data.ai

import android.content.Context
import android.content.SharedPreferences
import java.io.File

/**
 * 普通设置放 SharedPreferences；API Key 只以 Keystore 加密后的密文存于
 * noBackupFilesDir（不进入普通 prefs、数据库或备份）。本类不写任何日志。
 */
class AiSettingsStore(
    private val prefs: SharedPreferences,
    private val keyFile: File,
    private val crypto: KeyStoreCrypto = AndroidKeyStoreCrypto()
) {
    constructor(context: Context, crypto: KeyStoreCrypto = AndroidKeyStoreCrypto()) : this(
        prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
        keyFile = File(context.noBackupFilesDir, KEY_FILE_NAME),
        crypto = crypto
    )

    fun load(): AiSettings = AiSettings(
        baseUrl = prefs.getString(KEY_BASE_URL, "").orEmpty(),
        model = prefs.getString(KEY_MODEL, "").orEmpty(),
        timeoutSec = prefs.getInt(KEY_TIMEOUT_SEC, AiSettings.DEFAULT_TIMEOUT_SEC),
        wifiOnly = prefs.getBoolean(KEY_WIFI_ONLY, false),
        sendMaterialByDefault = prefs.getBoolean(KEY_SEND_MATERIAL, false),
        apiKeyRef = if (keyFile.isFile && keyFile.length() > 0L) AiSettings.KEY_REFERENCE else null,
        allowInsecureHttp = prefs.getBoolean(KEY_ALLOW_HTTP, false),
        source = prefs.getString(KEY_SOURCE, AiSettings.SOURCE_DIRECT)
            ?.takeIf { it == AiSettings.SOURCE_SERVER } ?: AiSettings.SOURCE_DIRECT,
    )

    /**
     * 保存非密钥配置。[AiSettings.apiKey] 非空时加密写入独立密文文件；
     * null/空白表示保留已存密钥，清除必须显式调用 [clearApiKey]。
     * [AiSettings.apiKeyRef] 本身不会被当作密钥写入。
     */
    fun save(settings: AiSettings) {
        settings.apiKey?.takeIf { it.isNotBlank() }?.let(::saveApiKey)
        prefs.edit()
            .putString(KEY_BASE_URL, settings.baseUrl.trim())
            .putString(KEY_MODEL, settings.model.trim())
            .putInt(KEY_TIMEOUT_SEC, settings.timeoutSec)
            .putBoolean(KEY_WIFI_ONLY, settings.wifiOnly)
            .putBoolean(KEY_SEND_MATERIAL, settings.sendMaterialByDefault)
            .putBoolean(KEY_ALLOW_HTTP, settings.allowInsecureHttp)
            .putString(KEY_SOURCE, settings.source)
            .apply()
    }

    fun hasApiKey(): Boolean = keyFile.isFile && keyFile.length() > 0L

    /** 加密后原子替换旧密文；空密钥等同于 [clearApiKey]。 */
    fun saveApiKey(apiKey: String) {
        val normalized = apiKey.trim()
        if (normalized.isEmpty()) {
            clearApiKey()
            return
        }
        if (normalized.length > MAX_API_KEY_CHARS) {
            throw AiInvalidSettings("API Key 过长")
        }
        val encrypted = try {
            crypto.encrypt(normalized.toByteArray(Charsets.UTF_8))
        } catch (e: Exception) {
            throw AiKeyStorageException("无法加密保存 API Key，请检查设备安全设置", e)
        }
        writeEncryptedAtomically(encrypted)
    }

    /** 仅在真正发请求/测试连接时读取；不要把返回值放入日志、JSON 或异常文案。 */
    fun loadApiKey(): String? {
        if (!keyFile.isFile || keyFile.length() == 0L) return null
        return try {
            String(crypto.decrypt(keyFile.readBytes()), Charsets.UTF_8)
        } catch (e: Exception) {
            throw AiKeyStorageException(cause = e)
        }
    }

    fun clearApiKey() {
        keyFile.delete()
        tempFile().delete()
    }

    private fun writeEncryptedAtomically(bytes: ByteArray) {
        try {
            keyFile.parentFile?.mkdirs()
            val tmp = tempFile()
            tmp.outputStream().use { out ->
                out.write(bytes)
                out.flush()
                out.fd.sync()
            }
            if (!tmp.renameTo(keyFile)) {
                keyFile.delete()
                if (!tmp.renameTo(keyFile)) error("rename failed")
            }
        } catch (e: Exception) {
            tempFile().delete()
            throw AiKeyStorageException("无法保存 API Key，请检查设备存储空间", e)
        }
    }

    private fun tempFile(): File = File(keyFile.parentFile, "${keyFile.name}.tmp")

    companion object {
        private const val PREFS_NAME = "ai_grading_settings"
        private const val KEY_FILE_NAME = "ai_api_key.enc"
        private const val MAX_API_KEY_CHARS = 8192
        private const val KEY_BASE_URL = "base_url"
        private const val KEY_MODEL = "model"
        private const val KEY_TIMEOUT_SEC = "timeout_sec"
        private const val KEY_WIFI_ONLY = "wifi_only"
        private const val KEY_SEND_MATERIAL = "send_material_by_default"
        private const val KEY_ALLOW_HTTP = "allow_insecure_http"
        private const val KEY_SOURCE = "source"
    }
}
