package com.lytree.qbank.data.cloud
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Encrypted no-backup local text/start journal. Not a server receipt; never replay automatically. */
internal class EssayLocalJournal(private val context:Context,private val session:CloudSync.Session) {
    data class LocalDraft(val text:String,val attemptRev:Int,val draftRev:Int,val sections:EssayNoticeFields?=null)
    private val owner=session.baseUrl+"\n"+session.accountId
    private val root=File(context.noBackupFilesDir,"essay-text-journal-v1").apply{mkdirs()}
    private val alias="qbank-essay-local-journal-v1"
    companion object{private val gate=Any()}
    private fun check(){val current=CloudSync.savedStudyIdentity(context);require(current?.baseUrl==session.baseUrl&&current.accountId==session.accountId&&!session.accountId.isNullOrBlank()){"账号已切换"}}
    private fun key():SecretKey=synchronized(gate){
        val store=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
        (store.getKey(alias,null)as? SecretKey)?.let{return@synchronized it}
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply{init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())}.generateKey()
    }
    private fun aad(id:String)=(owner+"\n"+id).toByteArray(Charsets.UTF_8)
    private fun file(id:String):AtomicFile{val hash=MessageDigest.getInstance("SHA-256").digest(aad(id)).joinToString(""){"%02x".format(it.toInt()and 255)};return AtomicFile(File(root,hash+".bin"))}
    private fun read(id:String):JSONObject?=synchronized(gate){
        check();val f=file(id);if(!f.baseFile.exists()&&!File(f.baseFile.path+".bak").exists())return@synchronized null
        val raw=f.openRead().use{it.readBytes()};require(raw.size in 30..(2*1024*1024))
        val iv=raw[0].toInt()and 255;require(iv==12)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,raw.copyOfRange(1,1+iv)));updateAAD(aad(id))}
        JSONObject(cipher.doFinal(raw.copyOfRange(1+iv,raw.size)).toString(Charsets.UTF_8))
    }
    private fun write(id:String,j:JSONObject)=synchronized(gate){
        check();val f=file(id);val plain=j.toString().toByteArray(Charsets.UTF_8);require(plain.size<=(if(j.has("sections")) 1900 else 700)*1024)
        val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply{init(Cipher.ENCRYPT_MODE,key());updateAAD(aad(id))}
        var stream:FileOutputStream?=null
        try{stream=f.startWrite();stream.write(cipher.iv.size);stream.write(cipher.iv);stream.write(cipher.doFinal(plain));f.finishWrite(stream)}
        catch(e:Exception){stream?.let(f::failWrite);throw e}
    }
    private fun clear(id:String)=synchronized(gate){check();file(id).delete()}
    private fun ref(record:String,q:String)= "draft:"+record+":"+q
    fun draft(record:String,q:String):LocalDraft?=read(ref(record,q))?.let{LocalDraft(it.getString("text"),it.getInt("attemptRev"),it.getInt("draftRev"),EssayNoticeFields.verified(it.opt("sections"),it.getString("text")))}
    fun save(record:String,q:String,d:LocalDraft){require(d.text.length<=120000&&d.text.toByteArray(Charsets.UTF_8).size<=256*1024&&d.attemptRev>=0&&d.draftRev>=0)
        require(d.sections==null||d.sections.text==d.text)
        val body=JSONObject().put("text",d.text).put("attemptRev",d.attemptRev).put("draftRev",d.draftRev);d.sections?.let{body.put("sections",it.json())};write(ref(record,q),body)}
    fun clearIf(record:String,q:String,d:LocalDraft)=synchronized(gate){if(draft(record,q)==d)clear(ref(record,q))}
    data class StudyDraft(val configRevision:Int,val baseRev:Int,val document:EssayStudyToolsClient.Document)
    private fun studyRef(record:String,q:String)="study:"+record+":"+q
    fun study(record:String,q:String):StudyDraft?=read(studyRef(record,q))?.let{StudyDraft(it.getInt("configRevision"),it.getInt("baseRev"),EssayStudyToolsClient.Document.parse(it.getJSONObject("document")))}
    fun saveStudy(record:String,q:String,d:StudyDraft){require(d.configRevision>0&&d.baseRev>=0)
        write(studyRef(record,q),JSONObject().put("configRevision",d.configRevision).put("baseRev",d.baseRev).put("document",d.document.json()))}
    fun clearStudyIf(record:String,q:String,d:StudyDraft)=synchronized(gate){if(study(record,q)==d)clear(studyRef(record,q))}
    fun mathStart():JSONObject?=read("math-start")
    fun preserveMathStart(j:JSONObject)=synchronized(gate){require(mathStart()?.let{it.toString()==j.toString()}!=false){"先核对上次数学启动"};write("math-start",j)}
    fun clearMathStart(j:JSONObject)=synchronized(gate){if(mathStart()?.toString()==j.toString())clear("math-start")}
    fun pendingStart():EssayLearningClient.Start?=read("start")?.let(EssayLearningClient.Start::parse)
    fun preserveStart(s:EssayLearningClient.Start)=synchronized(gate){require(pendingStart().let{it==null||it==s}){"先核对上次启动请求，不能另建尝试"};write("start",s.json())}
    fun clearStart(s:EssayLearningClient.Start)=synchronized(gate){if(pendingStart()==s)clear("start")}
}
