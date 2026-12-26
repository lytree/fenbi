package com.lytree.qbank.data.ai

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.*
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** App-private, no-backup encrypted original outbox. Never re-encode or upload a transformed image. */
class PrivatePageOutbox(private val context: Context) {
    data class Pending(val id:String,val order:Int,val expected:Int,val baseRev:Int,val mime:String,val hash:String,val bytes:Int)
    internal data class Entry(val page:Pending,val image:ByteArray)
    private val root=File(context.noBackupFilesDir,"paper-original-outbox-v1").apply {mkdirs()}
    private val alias="qbank-private-original-v1"
    private fun key():SecretKey {
        val store=KeyStore.getInstance("AndroidKeyStore").apply {load(null)}
        (store.getKey(alias,null) as? SecretKey)?.let {return it}
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    private fun sha(bytes:ByteArray)=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it.toInt() and 255)}
    private fun folder(owner:String,record:String,question:String)=File(root,sha((owner+"\n"+record+"\n"+question).toByteArray(Charsets.UTF_8))).apply{mkdirs()}
    private fun file(owner:String,record:String,question:String,id:String):File{
        require(id.matches(Regex("page-[0-9a-f-]{36}")))
        return File(folder(owner,record,question),id+".bin")
    }
    private fun aad(owner:String,record:String,question:String,id:String)=(owner+"\n"+record+"\n"+question+"\n"+id).toByteArray(Charsets.UTF_8)
    companion object { const val LIMIT=10*1024*1024 }
    @Synchronized
    fun stage(owner:String,record:String,question:String,uri:Uri,order:Int,expected:Int,baseRev:Int):Pending {
        require(order in 1..40 && expected in order..40 && baseRev>=0)
        val mime=context.contentResolver.getType(uri)?.lowercase()
        require(mime=="image/png" || mime=="image/jpeg"){"仅支持PNG/JPEG原稿"}
        val image=context.contentResolver.openInputStream(uri)?.use{input->
            val result=ByteArrayOutputStream();val buffer=ByteArray(8192)
            while(true){val n=input.read(buffer);if(n<0)break;require(result.size()+n<=LIMIT){"原稿超过10 MiB"};result.write(buffer,0,n)}
            result.toByteArray()
        } ?: error("无法读取原稿")
        require(image.isNotEmpty()){"原稿为空"}
        val options=BitmapFactory.Options().apply{inJustDecodeBounds=true}
        BitmapFactory.decodeByteArray(image,0,image.size,options)
        require(options.outMimeType==mime && options.outWidth in 1..16000 && options.outHeight in 1..16000 &&
            options.outWidth.toLong()*options.outHeight<=64_000_000){"原稿格式或尺寸无效"}
        val id="page-"+UUID.randomUUID().toString()
        val p=Pending(id,order,expected,baseRev,mime,sha(image),image.size)
        val json=JSONObject().put("id",p.id).put("order",p.order).put("expected",p.expected).put("baseRev",p.baseRev)
            .put("mime",p.mime).put("hash",p.hash).put("bytes",p.bytes).toString().toByteArray(Charsets.UTF_8)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.ENCRYPT_MODE,key());updateAAD(aad(owner,record,question,id))}
        val plaintext=ByteArrayOutputStream().apply{DataOutputStream(this).apply{writeInt(json.size);write(json);write(image)}}.toByteArray()
        val encrypted=cipher.doFinal(plaintext)
        val atomic=AtomicFile(file(owner,record,question,id));var output:FileOutputStream?=null
        try {output=atomic.startWrite();output.write(cipher.iv.size);output.write(cipher.iv);output.write(encrypted);atomic.finishWrite(output)}
        catch(e:Exception){output?.let(atomic::failWrite);throw e}
        return p
    }
    @Synchronized internal fun load(owner:String,record:String,question:String,id:String):Entry {
        val f=AtomicFile(file(owner,record,question,id))
        val raw=f.openRead().use{it.readBytes()}
        require(raw.size in 30..(LIMIT+4096))
        val ivSize=raw[0].toInt() and 255;require(ivSize==12)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{
            init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,raw.copyOfRange(1,1+ivSize)));updateAAD(aad(owner,record,question,id))
        }
        val plaintext=cipher.doFinal(raw.copyOfRange(1+ivSize,raw.size))
        val input=DataInputStream(ByteArrayInputStream(plaintext));val jsonSize=input.readInt();require(jsonSize in 1..2048)
        val json=JSONObject(ByteArray(jsonSize).also(input::readFully).toString(Charsets.UTF_8))
        val p=Pending(json.getString("id"),json.getInt("order"),json.getInt("expected"),json.getInt("baseRev"),json.getString("mime"),json.getString("hash"),json.getInt("bytes"))
        require(p.id==id && p.bytes in 1..LIMIT && p.order in 1..40 && p.expected in p.order..40 && p.baseRev>=0 && p.mime in setOf("image/png","image/jpeg"))
        val image=ByteArray(p.bytes).also(input::readFully);require(input.read()==-1 && sha(image)==p.hash){"原稿校验失败"}
        return Entry(p,image)
    }
    @Synchronized fun list(owner:String,record:String,question:String):List<Pending> =
        folder(owner,record,question).listFiles()?.filter{it.name.endsWith(".bin")}
            ?.map{load(owner,record,question,it.name.removeSuffix(".bin")).page}?.sortedBy{it.order}.orEmpty()
    /** Only after verified server receipt or explicit user cancellation (original provider untouched). */
    @Synchronized fun remove(owner:String,record:String,question:String,id:String) {AtomicFile(file(owner,record,question,id)).delete()}
}
