package com.lytree.qbank.data.ai

import java.io.Closeable
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Session-only encrypted staging for future large private ZIP transport.
 * This is not a signature verifier and does not enable any endpoint or alter the v3/v4 16 MiB gate.
 * Only use an app-private directory; the random key and nonce prefix never leave the instance.
 * Fixed authenticated chunks make memory independent of archive size and prevent chunk swapping,
 * truncation and substitution. A full SHA pass precedes every replay.
 */
internal class PrivateArchiveSpool private constructor(
    private val file: File,
    private val key: ByteArray,
    private val noncePrefix: ByteArray,
    val length: Long,
    val sha256: String
) : Closeable {
    companion object {
        const val CHUNK = 64 * 1024
        const val MAX_BYTES = 101L * 1024 * 1024
        private const val TAG = 16
        private val random = SecureRandom()

        /**
         * The caller owns and closes input. No plaintext file is ever created by this class.
         * checkActive must check the owner/session and cancellation when integrated with a client.
         */
        fun stage(input: InputStream, privateDirectory: File, limit: Long, checkActive: () -> Unit = {}): PrivateArchiveSpool {
            require(limit in 22..MAX_BYTES)
            require(privateDirectory.isDirectory)
            val file = File.createTempFile("private-archive-", ".sealed", privateDirectory)
            val key = ByteArray(32).also(random::nextBytes)
            val prefix = ByteArray(8).also(random::nextBytes)
            val plain = ByteArray(CHUNK)
            val hash = MessageDigest.getInstance("SHA-256")
            var length = 0L
            var index = 0
            var success = false
            try {
                FileOutputStream(file).use { out ->
                    while (true) {
                        checkActive()
                        val n = fill(input, plain, checkActive)
                        if (n == 0) break
                        require(n.toLong() <= limit - length) { "私有交换包超过安全暂存上限" }
                        if (index == 0) require(n >= 4 && plain[0] == 80.toByte() &&
                            plain[1] == 75.toByte() && plain[2] == 3.toByte() && plain[3] == 4.toByte()) {
                            "私有交换包不是 ZIP"
                        }
                        hash.update(plain, 0, n)
                        val encrypted = cipher(Cipher.ENCRYPT_MODE, key, prefix, index, n).doFinal(plain, 0, n)
                        require(encrypted.size == n + TAG)
                        out.write(encrypted)
                        plain.fill(0, 0, n)
                        length += n
                        index++
                    }
                }
                checkActive()
                require(length >= 22)
                val result = PrivateArchiveSpool(file, key, prefix, length, hex(hash.digest()))
                success = true
                return result
            } finally {
                plain.fill(0)
                if (!success) {
                    key.fill(0); prefix.fill(0)
                    // Even if an OS error prevents deletion, the orphan is only ciphertext.
                    if (file.exists() && !file.delete()) throw IOException("无法清理加密暂存包")
                }
            }
        }

        private fun fill(input: InputStream, buffer: ByteArray, checkActive: () -> Unit): Int {
            var n = 0
            while (n < buffer.size) {
                checkActive()
                val read = input.read(buffer, n, buffer.size - n)
                if (read < 0) break
                if (read == 0) {
                    val byte = input.read()
                    if (byte < 0) break
                    buffer[n++] = byte.toByte()
                } else n += read
            }
            return n
        }

        private fun cipher(mode: Int, key: ByteArray, prefix: ByteArray, index: Int, size: Int): Cipher {
            val nonce = ByteBuffer.allocate(12).put(prefix).putInt(index).array()
            val aad = ByteBuffer.allocate(12).putInt(1).putInt(index).putInt(size).array()
            return Cipher.getInstance("AES/GCM/NoPadding").apply {
                init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
                updateAAD(aad)
            }
        }
        private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    }

    private var closed = false

    /** Validates the exact original package without emitting any plaintext. */
    @Synchronized fun verify(checkActive: () -> Unit = {}) {
        require(!closed)
        try { scan(null, checkActive) } catch (e: Throwable) {
            runCatching { close() }.exceptionOrNull()?.let(e::addSuppressed)
            throw e
        }
    }

    /**
     * Replay to a caller-owned output. Authenticate a complete pass before sending any bytes,
     * and authenticate every chunk again during the replay. Never auto-retry on an unknown result.
     * A write/network failure destroys the staging instance; the caller must obtain fresh approval.
     */
    @Synchronized fun replayTo(output: OutputStream, checkActive: () -> Unit = {}) {
        require(!closed)
        try {
            scan(null, checkActive)
            scan(output, checkActive)
        } catch (e: Throwable) {
            runCatching { close() }.exceptionOrNull()?.let(e::addSuppressed)
            throw e
        }
    }

    private fun scan(output: OutputStream?, checkActive: () -> Unit) {
        val chunks = (length + CHUNK - 1) / CHUNK
        val encryptedSize = length + chunks * TAG
        require(file.length() == encryptedSize) { "加密暂存包长度变化" }
        val hash = MessageDigest.getInstance("SHA-256")
        val encrypted = ByteArray(CHUNK + TAG)
        var remaining = length
        var index = 0
        try {
            FileInputStream(file).use { input ->
                while (remaining > 0) {
                    checkActive()
                    val size = minOf(remaining, CHUNK.toLong()).toInt()
                    val expected = size + TAG
                    var read = 0
                    while (read < expected) {
                        val n = input.read(encrypted, read, expected - read)
                        require(n > 0) { "加密暂存包已截断" }
                        read += n
                    }
                    val plain = cipher(Cipher.DECRYPT_MODE, key, noncePrefix, index, size).doFinal(encrypted, 0, expected)
                    try {
                        require(plain.size == size)
                        hash.update(plain)
                        checkActive()
                        output?.write(plain)
                    } finally { plain.fill(0) }
                    remaining -= size
                    index++
                }
                require(input.read() == -1) { "加密暂存包含额外数据" }
            }
            checkActive()
            require(hex(hash.digest()) == sha256) { "完整签名包 SHA256 不符" }
        } finally { encrypted.fill(0) }
    }

    /** Discard in-memory key first; deletion is idempotent. No process-restart recovery ticket. */
    @Synchronized override fun close() {
        if (!closed) {
            closed = true
            key.fill(0); noncePrefix.fill(0)
        }
        if (file.exists() && !file.delete()) throw IOException("无法清理加密暂存包")
    }
}
