package com.lytree.qbank

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.ai.PrivateArchiveSpool
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** On-device crypto/file-system check using only generated ZIP contents; no network, accounts, or real originals. */
@RunWith(AndroidJUnit4::class)
class PrivateArchiveSpoolInstrumentedTest {
    @Test fun actualLargeArchiveEncryptedReplayAndTamper() {
        val ins=InstrumentationRegistry.getInstrumentation()
        val ctx=ins.targetContext
        assumeTrue(ctx.packageName.endsWith(".bankqa") && InstrumentationRegistry.getArguments().getString("largeArchiveQa")=="true")
        val root=File(ctx.cacheDir,"private-spool-qa-"+UUID.randomUUID())
        assertTrue(root.mkdir())
        val encrypted=File(root,"encrypted")
        val source=File(root,"synthetic.zip")
        var spool:PrivateArchiveSpool?=null
        try{
            assertTrue(encrypted.mkdir())
            val chunk=ByteArray(64*1024){(it%251).toByte()}
            val size=18L*1024*1024
            val checksum=CRC32().apply{repeat(288){update(chunk)}}
            ZipOutputStream(source.outputStream()).use{zip->
                zip.putNextEntry(ZipEntry("synthetic.bin").apply{method=ZipEntry.STORED;this.size=size;compressedSize=size;crc=checksum.value})
                repeat(288){zip.write(chunk)};zip.closeEntry()
            }
            val digest=MessageDigest.getInstance("SHA-256")
            source.inputStream().use{input->while(true){val n=input.read(chunk);if(n<0)break;digest.update(chunk,0,n)}}
            val expected=digest.digest()
            val a=source.inputStream().use{PrivateArchiveSpool.stage(it,encrypted,PrivateArchiveSpool.MAX_BYTES)}
            spool=a
            assertTrue(a.length>16L*1024*1024)
            assertEquals(source.length(),a.length)
            val cipherFile=encrypted.listFiles()!!.single()
            assertTrue(cipherFile.length()>a.length)
            val prefix=ByteArray(4);cipherFile.inputStream().use{assertEquals(4,it.read(prefix))}
            assertFalse(prefix.contentEquals(byteArrayOf(80,75,3,4)))
            val replay=MessageDigest.getInstance("SHA-256")
            var count=0L;var largest=0
            a.replayTo(object:OutputStream(){
                override fun write(b:Int){replay.update(b.toByte());count++}
                override fun write(b:ByteArray,off:Int,len:Int){replay.update(b,off,len);count+=len;largest=maxOf(largest,len)}
            })
            assertArrayEquals(expected,replay.digest());assertEquals(a.length,count);assertTrue(largest<=64*1024)
            RandomAccessFile(cipherFile,"rw").use{f->f.seek(f.length()-1);val before=f.read();f.seek(f.length()-1);f.write(before xor 1)}
            var emitted=0L
            val failed=runCatching{a.replayTo(object:OutputStream(){
                override fun write(b:Int){emitted++}
                override fun write(b:ByteArray,off:Int,len:Int){emitted+=len}
            })}.isFailure
            assertTrue(failed);assertEquals(0L,emitted);assertTrue(encrypted.listFiles()!!.isEmpty())
            android.util.Log.i("FenbiLargeArchiveQA","actual bytes=$count, largestChunk=$largest, tamperedReplayBytes=$emitted")
        }finally{
            spool?.close()
            if(source.exists())assertTrue(source.delete())
            if(encrypted.exists())assertTrue(encrypted.delete())
            assertTrue(root.delete())
        }
    }
}
