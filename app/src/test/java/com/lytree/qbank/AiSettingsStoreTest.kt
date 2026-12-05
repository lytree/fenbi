package com.lytree.qbank

import android.content.Context
import com.lytree.qbank.data.ai.AiSettings
import com.lytree.qbank.data.ai.AiSettingsStore
import com.lytree.qbank.data.ai.AiInvalidSettings
import com.lytree.qbank.data.ai.KeyStoreCrypto
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File

@RunWith(RobolectricTestRunner::class)
class AiSettingsStoreTest {
    private val context = RuntimeEnvironment.getApplication()
    private val prefsName = "ai-settings-test-${System.nanoTime()}"
    private val keyFile = File(context.cacheDir, "ai-key-test-${System.nanoTime()}.enc")
    private val crypto = object : KeyStoreCrypto {
        override fun encrypt(plain: ByteArray): ByteArray = plain.reversedArray()
        override fun decrypt(cipher: ByteArray): ByteArray = cipher.reversedArray()
    }
    private val store = AiSettingsStore(
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE), keyFile, crypto
    )

    @After
    fun tearDown() {
        store.clearApiKey()
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun key_is_encrypted_outside_prefs_and_clear_removes_it() {
        store.save(
            AiSettings(
                baseUrl = "https://example.test/v1", model = "m",
                apiKey = "secret-key", timeoutSec = 12, wifiOnly = true
            )
        )
        assertTrue(store.hasApiKey())
        assertEquals("secret-key", store.loadApiKey())
        assertFalse(keyFile.readBytes().toString(Charsets.UTF_8).contains("secret-key"))
        val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        assertFalse(prefs.all.values.any { it.toString().contains("secret-key") })
        assertEquals(12, store.load().timeoutSec)
        assertTrue(store.load().wifiOnly)

        store.clearApiKey()
        assertFalse(store.hasApiKey())
        assertNull(store.loadApiKey())
    }

    @Test
    fun http_requires_explicit_risk_acceptance_and_userinfo_is_rejected() {
        val http = AiSettings(baseUrl = "http://127.0.0.1:8080/v1", model = "m")
        val insecure = runCatching { http.validateForRequest(requireApiKey = false) }.exceptionOrNull()
        assertTrue(insecure is AiInvalidSettings)
        assertTrue(insecure!!.message!!.contains("HTTP"))
        http.copy(allowInsecureHttp = true).validateForRequest(requireApiKey = false)

        val credentials = AiSettings(
            baseUrl = "https://user:pass@example.test/v1", model = "m"
        )
        assertTrue(runCatching { credentials.validateForRequest(requireApiKey = false) }.isFailure)
    }
}
