package com.lytree.qbank

import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.SyncEngine
import com.lytree.qbank.data.db.PaperImport
import com.lytree.qbank.data.db.PrivateQuestionEvidence
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.SessionItemSpec
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
class PrivateQuestionEvidenceTest {
    private val ctx=RuntimeEnvironment.getApplication()
    private val session=CloudSync.Session("http://synthetic.invalid","a","synthetic",Long.MAX_VALUE,"owner")
    private val owner=PrivateQuestionEvidence.Owner.of(session)!!
    private fun raw(rev:Int=7,stem:String="合成题干")=JSONObject()
        .put("gid","qa-q").put("paperGid","qa-p").put("rev",rev).put("disabled",false)
        .put("type","subjective").put("stem",stem).put("material","材料").put("options",JSONArray())
        .put("score",20).put("answer","参考").put("analysis","").put("knowledge","").put("subject","申论")
        .put("keywords","").put("optionLayout","").put("responseJson",JSONObject.NULL).put("gradingJson",JSONObject.NULL)
    private fun install(db:QBankDb,q:JSONObject,evidence:Boolean=true):Long {
        val p=PaperImport("合成卷","",0,listOf(CloudSync.toQuestion(q)),gid="qa-p",setGid="qa-set",
            rev=91,contentRev=92,completeDownload=true)
        return db.installPaperPackage(p,privateEvidence=if(evidence)listOf(PrivateQuestionEvidence.capture(owner,"qa-p",q)!!)else emptyList())
    }
    private fun start(db:QBankDb,pid:Long,who:PrivateQuestionEvidence.Owner?=owner):Long {
        val p=db.getPaper(pid)!!
        val selection=JSONObject().put("privatePaper",true).put("questionGids",JSONArray(p.questions.map{it.gid}))
        who?.let{selection.put("privateSnapshotVersion",2)}
        return db.ensureDraftRecord(pid,"practice",1L,scope="private-paper",clientSessionId=UUID.randomUUID().toString(),
            sessionMode="practice",sourceType="paper",preset="paper_practice",
            settingsJson="""{"timingEnabled":false}""",selectionJson=selection.toString(),
            items=p.questions.map{SessionItemSpec(it.id,pid,"paper")},originalQuestions=p.questions,privateEvidenceOwner=who)
    }
    private fun receipt(f:PrivateQuestionEvidence.Frozen,rev:Int=f.download.revision,hash:String="a".repeat(64))=JSONObject()
        .put("privateSnapshotVersion",2).put("sourceQuestionRev",rev).put("recordGid",f.record)
        .put("questionGid",f.download.question).put("sourcePaperGid",f.download.paper).put("sourceScopeKey","private-paper")
        .put("position",f.position).put("contentFingerprint",hash)

    @Test fun v33UpgradeIsAdditiveAndNoHistoricalEvidenceIsInvented() {
        val db=QBankDb(ctx)
        SQLiteDatabase.create(null).use { legacy ->
            legacy.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT)")
            legacy.execSQL("INSERT INTO records VALUES(1,'旧记录')")
            db.onUpgrade(legacy,33,34);db.onUpgrade(legacy,33,34)
            assertEquals(34,QBankDb.DB_VERSION)
            assertEquals("旧记录",legacy.rawQuery("SELECT name FROM records",null).use{it.moveToFirst();it.getString(0)})
            for(table in listOf("private_question_download_evidence","private_session_question_evidence"))
                assertEquals(0,legacy.rawQuery("SELECT count(*) FROM "+table,null).use{it.moveToFirst();it.getInt(0)})
        }
        db.close()
    }
    @Test fun sourceCannotBeGuessedOrReboundAndNewDownloadDoesNotRewriteFrozenHistory() {
        QBankDb(ctx).use { db ->
            assertNull(PrivateQuestionEvidence.capture(owner,"qa-p",raw(0)))
            assertNull(PrivateQuestionEvidence.capture(owner,"other",raw()))
            val pid=install(db,raw(),false)
            assertTrue(runCatching{start(db,pid)}.isFailure)
            assertTrue(db.listRecords().isEmpty())
            // Old server may still use old explicit path. It never gains v2 evidence.
            val old=start(db,pid,null);val oldQ=db.sessionQuestions(old).single().id
            assertNull(db.privateFrozenEvidence(old,oldQ))
            assertFalse(db.recordItemJson(old,oldQ)!!.has("privateSnapshotVersion"))
            install(db,raw())
            assertTrue(runCatching{start(db,pid,owner.copy(account="other"))}.isFailure)
            assertTrue(runCatching{start(db,pid,owner.copy(center="http://else.invalid"))}.isFailure)
            val rid=start(db,pid);val q=db.sessionQuestions(rid).single().id
            val f=db.privateFrozenEvidence(rid,q)!!
            val item=db.recordItemJson(rid,q)!!
            assertEquals(7,item.getInt("sourceQuestionRev"));assertEquals(2,item.getInt("privateSnapshotVersion"))
            assertEquals(PrivateQuestionEvidence.hash(item.getJSONObject("questionSnapshot").toString()),item.getString("contentFingerprint"))
            assertEquals("paper",SyncEngine(db).recordPayload(rid)!!.getString("scope"))
            assertEquals("qa-p:private-paper:qa-q",SyncEngine(db).recordPayload(rid)!!.getString("contentFingerprint"))
            assertFalse(db.acknowledgePrivateEvidence(rid,q,owner,receipt(f,8)))
            assertFalse(db.acknowledgePrivateEvidence(rid,q,owner.copy(identifier="b"),receipt(f)))
            assertTrue(db.acknowledgePrivateEvidence(rid,q,owner,receipt(f)))
            assertFalse(db.acknowledgePrivateEvidence(rid,q,owner,receipt(f,hash="b".repeat(64))))
            assertEquals("a".repeat(64),db.recordItemJson(rid,q)!!.getString("contentFingerprint"))
            install(db,raw(8,"更新题干"))
            assertEquals(7,db.recordItemJson(rid,q)!!.getInt("sourceQuestionRev"))
            assertEquals("合成题干",db.recordItemJson(rid,q)!!.getJSONObject("questionSnapshot").getString("stem"))
            assertNull(db.privateFrozenEvidence(old,oldQ))
            val next=start(db,pid);assertEquals(8,db.privateFrozenEvidence(next,db.sessionQuestions(next).single().id)!!.download.revision)
            db.writableDatabase.execSQL("UPDATE questions SET stem='本机修改' WHERE id=?",arrayOf(q))
            assertTrue(runCatching{start(db,pid)}.isFailure)
            assertTrue(db.deletePaperDownload("qa-p"))
            assertEquals("a".repeat(64),db.recordItemJson(rid,q)!!.getString("contentFingerprint"))
        }
    }
    @Test fun transportLeavesWrongReceiptPendingAndNeverDowngrades()=runBlocking{
        QBankDb(ctx).use { db ->
            val pid=install(db,raw());val rid=start(db,pid);val q=db.sessionQuestions(rid).single().id
            val f=db.privateFrozenEvidence(rid,q)!!
            var calls=0
            val wrongOwner=SyncEngine(db,pushTransport={_,_,_,_->calls++;error("must not send")})
                .sync(session.copy(accountId="wrong"),pushOnly=true)
            assertTrue(wrongOwner.errors.isNotEmpty());assertEquals(0,calls)
            fun transport(ok:Boolean)=SyncEngine(db,pushTransport={_,items,_,_->
                (0 until items.length()).map { i ->
                    val row=items.getJSONObject(i)
                    val data=row.getJSONObject("payload")
                    val value=if(row.getString("entity")=="record_item"){
                        assertEquals(2,data.getInt("privateSnapshotVersion"))
                        receipt(f,if(ok)7 else 99)
                    }else null
                    CloudSync.PushOutcome(i,"applied",rev=1,value=value)
                }
            })
            assertTrue(transport(false).sync(session,pushOnly=true).errors.isNotEmpty())
            assertEquals("",db.privateFrozenEvidence(rid,q)!!.canonical)
            assertTrue(db.pendingRecordSyncCount()>0)
            assertTrue(transport(true).sync(session,pushOnly=true).errors.isEmpty())
            assertEquals("a".repeat(64),db.privateFrozenEvidence(rid,q)!!.canonical)
        }
    }
}
