package com.lytree.qbank.data.ai

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 密钥加密抽象；JVM 测试可替换为内存实现，生产默认使用 Android Keystore。 */
interface KeyStoreCrypto {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(encrypted: ByteArray): ByteArray
}

/**
 * AndroidKeyStore 中的不可导出 AES-256/GCM 密钥。
 * 密文格式：版本字节 0x01 + 12 字节 IV + GCM 密文（含 16 字节 tag）。
 */
class AndroidKeyStoreCrypto(
    private val alias: String = DEFAULT_ALIAS
) : KeyStoreCrypto {

    private fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private fun secretKey(): SecretKey {
        val store = keyStore()
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        require(iv.size == IV_SIZE_BYTES) { "Unexpected GCM IV size" }
        val body = cipher.doFinal(plaintext)
        return ByteArray(1 + iv.size + body.size).also { out ->
            out[0] = FORMAT_VERSION
            iv.copyInto(out, 1)
            body.copyInto(out, 1 + iv.size)
        }
    }

    override fun decrypt(encrypted: ByteArray): ByteArray {
        require(encrypted.size > 1 + IV_SIZE_BYTES + TAG_SIZE_BYTES) { "Invalid encrypted key length" }
        require(encrypted[0] == FORMAT_VERSION) { "Unsupported encrypted key version" }
        val iv = encrypted.copyOfRange(1, 1 + IV_SIZE_BYTES)
        val body = encrypted.copyOfRange(1 + IV_SIZE_BYTES, encrypted.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_SIZE_BITS, iv))
        return cipher.doFinal(body)
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val DEFAULT_ALIAS = "qbank_ai_api_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_SIZE_BYTES = 12
        private const val TAG_SIZE_BYTES = 16
        private const val TAG_SIZE_BITS = 128
        private const val FORMAT_VERSION: Byte = 1
    }
}
