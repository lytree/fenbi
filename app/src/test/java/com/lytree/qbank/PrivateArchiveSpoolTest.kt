package com.lytree.qbank

import com.lytree.qbank.data.ai.PrivateArchiveSpool
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.CancellationException
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class PrivateArchiveSpoolTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var cache: File
    private lateinit var source: File
    private val size = 18L * 1024 * 1024
    @Before fun prepare() {
        cache = tmp.newFolder("encrypted")
        source = File(tmp.root, "synthetic.zip")
        val chunk = ByteArray(64 * 1024) { (it % 251).toByte() }
        ZipOutputStream(source.outputStream()).use { zip ->
            val crc = CRC32().apply { repeat(288) { update(chunk) } }
            zip.putNextEntry(ZipEntry("synthetic.bin").apply {
                method = ZipEntry.STORED; size = this@PrivateArchiveSpoolTest.size
                compressedSize = size; this.crc = crc.value
            })
            repeat(288) { zip.write(chunk) }
            zip.closeEntry()
        }
    }
    private fun hash(file: File): String {
        val d = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) { val n = input.read(buffer); if (n < 0) break; d.update(buffer,0,n) }
        }
        return hex(d.digest())
    }
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun staged(limit: Long = PrivateArchiveSpool.MAX_BYTES) =
        source.inputStream().use { PrivateArchiveSpool.stage(it, cache, limit) }

    private class DigestSink : OutputStream() {
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0L
        var largest = 0
        override fun write(b: Int) { digest.update(b.toByte()); count++ }
        override fun write(b: ByteArray, off: Int, len: Int) {
            digest.update(b,off,len); count += len; largest = maxOf(largest,len)
        }
    }

    @Test fun largeStoredZipReplayExactAndEncryptedOnDisk() {
        val a = staged()
        try {
            assertTrue(a.length > 16L*1024*1024)
            assertEquals(source.length(),a.length)
            assertEquals(hash(source),a.sha256)
            val file = cache.listFiles()!!.single()
            assertEquals(a.length + ((a.length+PrivateArchiveSpool.CHUNK-1)/PrivateArchiveSpool.CHUNK)*16,file.length())
            assertFalse(file.inputStream().use { it.readNBytes(4) }.contentEquals(byteArrayOf(80,75,3,4)))
            a.verify()
            repeat(2) {
                val sink = DigestSink(); a.replayTo(sink)
                assertEquals(a.length,sink.count); assertEquals(a.sha256,hex(sink.digest.digest()))
                assertTrue(sink.largest <= PrivateArchiveSpool.CHUNK)
            }
        } finally { a.close() }
        assertTrue(cache.listFiles()!!.isEmpty())
        assertTrue(runCatching { a.verify() }.isFailure)
    }

    @Test fun tamperedTailFailsBeforeAnyPlaintextAndDestroysKey() {
        val a = staged()
        val file = cache.listFiles()!!.single()
        RandomAccessFile(file,"rw").use { f ->
            f.seek(f.length()-1); val previous = f.read(); f.seek(f.length()-1); f.write(previous xor 1)
        }
        val sink = DigestSink()
        assertTrue(runCatching { a.replayTo(sink) }.isFailure)
        assertEquals(0L,sink.count)
        assertTrue(cache.listFiles()!!.isEmpty())
        assertTrue(runCatching { a.verify() }.isFailure)
    }

    @Test fun swappedChunksAndTruncatedArchiveNeverReplay() {
        val a=staged()
        val file=cache.listFiles()!!.single()
        val first=ByteArray(PrivateArchiveSpool.CHUNK+16)
        val second=ByteArray(first.size)
        RandomAccessFile(file,"rw").use { f->
            f.readFully(first);f.readFully(second);f.seek(0);f.write(second);f.write(first)
        }
        val sink=DigestSink()
        assertTrue(runCatching{a.replayTo(sink)}.isFailure);assertEquals(0L,sink.count)
        assertTrue(cache.listFiles()!!.isEmpty())
        val b=staged()
        RandomAccessFile(cache.listFiles()!!.single(),"rw").use{it.setLength(it.length()-1)}
        assertTrue(runCatching{b.verify()}.isFailure)
        assertTrue(cache.listFiles()!!.isEmpty())
    }
    @Test fun cancellationLimitAndNonZipLeaveNoCiphertext() {
        assertTrue(runCatching { staged(16L*1024*1024) }.isFailure)
        assertTrue(cache.listFiles()!!.isEmpty())
        var checks=0
        assertTrue(runCatching {
            source.inputStream().use { PrivateArchiveSpool.stage(it,cache,PrivateArchiveSpool.MAX_BYTES) {
                if (++checks > 10) throw CancellationException()
            } }
        }.exceptionOrNull() is CancellationException)
        assertTrue(cache.listFiles()!!.isEmpty())
        assertTrue(runCatching { PrivateArchiveSpool.stage(ByteArrayInputStream(ByteArray(100)),cache,100) }.isFailure)
        assertTrue(cache.listFiles()!!.isEmpty())
    }

    @Test fun replayOutputFailureOrCancellationInvalidatesSpool() {
        val a=staged()
        val sink=object:OutputStream(){override fun write(b:Int){error("synthetic lost response")}
            override fun write(b:ByteArray,off:Int,len:Int){error("synthetic lost response")}}
        assertTrue(runCatching { a.replayTo(sink) }.isFailure)
        assertTrue(cache.listFiles()!!.isEmpty())
        val b=staged()
        assertTrue(runCatching { b.verify { throw CancellationException() } }.exceptionOrNull() is CancellationException)
        assertTrue(cache.listFiles()!!.isEmpty())
    }
}
