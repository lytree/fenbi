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
    /** Durable, encrypted binding for a launched system picker; no model/session token is stored. */
    data class PickerTicket(val id:String,val question:String,val localQuestion:Long,val order:Int,val expected:Int,val baseRev:Int,val pageBytes:Int,val uri:String?=null)
    private val root=File(context.noBackupFilesDir,"paper-original-outbox-v1").apply {mkdirs()}
    private val alias="qbank-private-original-v1"
    private fun key():SecretKey = synchronized(keyLock) {
        val store=KeyStore.getInstance("AndroidKeyStore").apply {load(null)}
        (store.getKey(alias,null) as? SecretKey)?.let {return@synchronized it}
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply {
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
    companion object { const val LIMIT=10*1024*1024; private val keyLock=Any();private val ticketLock=Any() }
    private fun ticketFile(owner:String,record:String)=AtomicFile(File(folder(owner,record,"picker-ticket"),"ticket.bin"))
    private fun encrypt(aad:ByteArray,plain:ByteArray):ByteArray{
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.ENCRYPT_MODE,key());updateAAD(aad)}
        return byteArrayOf(cipher.iv.size.toByte())+cipher.iv+cipher.doFinal(plain)
    }
    private fun decrypt(aad:ByteArray,raw:ByteArray):ByteArray{
        require(raw.size>=30);val n=raw[0].toInt() and 255;require(n==12)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,raw.copyOfRange(1,1+n)));updateAAD(aad)}
        return cipher.doFinal(raw.copyOfRange(1+n,raw.size))
    }
    private fun atomicWrite(file:AtomicFile,raw:ByteArray){var output:FileOutputStream?=null
        try {output=file.startWrite();output.write(raw);file.finishWrite(output)}catch(e:Exception){output?.let(file::failWrite);throw e}}
    @Synchronized fun pickerTicket(owner:String,record:String):PickerTicket? = synchronized(ticketLock) {
        val f=ticketFile(owner,record);if(!f.baseFile.exists()&&!File(f.baseFile.path+".bak").exists())return@synchronized null
        val raw=f.openRead().use{it.readBytes()};require(raw.size in 30..16384)
        val j=JSONObject(decrypt(aad(owner,record,"picker-ticket","v1"),raw).toString(Charsets.UTF_8))
        PickerTicket(j.getString("id"),j.getString("question"),j.getLong("localQuestion"),j.getInt("order"),j.getInt("expected"),j.getInt("baseRev"),j.getInt("pageBytes"),j.optString("uri").takeIf{it.isNotBlank()})
    }
    @Synchronized fun savePickerTicket(owner:String,record:String,t:PickerTicket)=synchronized(ticketLock){
        require(t.id.matches(Regex("page-[0-9a-f-]{36}"))&&t.question.isNotBlank()&&t.localQuestion>0&&t.order in 1..40&&t.expected in t.order..40&&t.baseRev>=0&&t.pageBytes in 1..LIMIT)
        require(t.uri==null||Uri.parse(t.uri).scheme=="content")
        val prior=pickerTicket(owner,record)
        require(prior==null||prior.copy(uri=t.uri)==t && (prior.uri==null||prior.uri==t.uri)){"原稿选择已变化，未覆盖原票据"}
        val j=JSONObject().put("id",t.id).put("question",t.question).put("localQuestion",t.localQuestion).put("order",t.order).put("expected",t.expected).put("baseRev",t.baseRev).put("pageBytes",t.pageBytes).put("uri",t.uri.orEmpty())
        atomicWrite(ticketFile(owner,record),encrypt(aad(owner,record,"picker-ticket","v1"),j.toString().toByteArray(Charsets.UTF_8)))
    }
    @Synchronized fun clearPickerTicket(owner:String,record:String,id:String)=synchronized(ticketLock){if(pickerTicket(owner,record)?.id==id)ticketFile(owner,record).delete()}
    /** Store exact bytes under the ticket id; if staging already completed before a crash, reuse it. */
    @Synchronized fun completePicker(owner:String,record:String,t:PickerTicket):Pending = synchronized(ticketLock) {
        require(pickerTicket(owner,record)==t&&t.uri!=null)
        val f=file(owner,record,t.question,t.id)
        val p=if(f.exists())load(owner,record,t.question,t.id).page else stage(owner,record,t.question,Uri.parse(t.uri),t.order,t.expected,t.baseRev,t.id,t.pageBytes)
        require(p.order==t.order&&p.expected==t.expected&&p.baseRev==t.baseRev)
        clearPickerTicket(owner,record,t.id)
        p
    }
    @Synchronized
    fun stage(owner:String,record:String,question:String,uri:Uri,order:Int,expected:Int,baseRev:Int,id:String="page-"+UUID.randomUUID().toString(),maxBytes:Int=LIMIT):Pending {
        require(order in 1..40 && expected in order..40 && baseRev>=0 && maxBytes in 1..LIMIT)
        val mime=context.contentResolver.getType(uri)?.lowercase()
        require(mime=="image/png" || mime=="image/jpeg"){"仅支持PNG/JPEG原稿"}
        val image=context.contentResolver.openInputStream(uri)?.use{input->
            val result=ByteArrayOutputStream();val buffer=ByteArray(8192)
            while(true){val n=input.read(buffer);if(n<0)break;require(result.size()+n<=maxBytes){"原稿超过10 MiB"};result.write(buffer,0,n)}
            result.toByteArray()
        } ?: error("无法读取原稿")
        require(image.isNotEmpty()){"原稿为空"}
        val options=BitmapFactory.Options().apply{inJustDecodeBounds=true}
        BitmapFactory.decodeByteArray(image,0,image.size,options)
        require(options.outMimeType==mime && options.outWidth in 1..16000 && options.outHeight in 1..16000 &&
            options.outWidth.toLong()*options.outHeight<=64_000_000){"原稿格式或尺寸无效"}
        val p=Pending(id,order,expected,baseRev,mime,sha(image),image.size)
        val json=JSONObject().put("id",p.id).put("order",p.order).put("expected",p.expected).put("baseRev",p.baseRev)
            .put("mime",p.mime).put("hash",p.hash).put("bytes",p.bytes).toString().toByteArray(Charsets.UTF_8)
        val plaintext=ByteArrayOutputStream().apply{DataOutputStream(this).apply{writeInt(json.size);write(json);write(image)}}.toByteArray()
        atomicWrite(AtomicFile(file(owner,record,question,id)),encrypt(aad(owner,record,question,id),plaintext))
        return p
    }
    @Synchronized internal fun load(owner:String,record:String,question:String,id:String):Entry {
        val f=AtomicFile(file(owner,record,question,id))
        val raw=f.openRead().use{it.readBytes()}
        require(raw.size in 30..(LIMIT+4096))
        val plaintext=decrypt(aad(owner,record,question,id),raw)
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
