package com.lytree.qbank

import com.lytree.qbank.engine.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException

class StudyExportControllerTest {
    private val owner="synthetic-center/account-a"
    private val jobId="64b782e3-169b-4382-9d87-01fa16af54e5"
    private val now=1798301101000L
    private class Storage:StudyExportDraftStorage {
        val rows=linkedMapOf<Pair<String,String>,String>()
        var fail=false
        override fun load(owner:String,draftId:String)=rows[owner to draftId]
        override fun save(owner:String,draftId:String,draftJson:String):Boolean {
            if(fail)return false
            rows[owner to draftId]=draftJson;return true
        }
    }
    private fun capability(fold:Boolean=false)=JSONObject("""{"studyFeatures":{"studyExports":true}}""").apply{
        if(fold)getJSONObject("studyFeatures").put("studyExportTemplates",JSONObject()
            .put("redo-paper","study-redo-v1").put("review-book","study-redo-v1").put("fold-memorization","study-fold-v1"))
    }
    private fun ref(record:String="web-record-a",position:Int=0,current:Boolean=false)=StudyHistoricalRef(
        record,3,position,"repeated-question",if(current)8 else 7,"a".repeat(64),current)
    private fun candidate(r:StudyHistoricalRef=ref())=StudyExportCandidate(r.key,"第${r.position+1}题",r)
    private fun job(status:String="ready",template:StudyExportTemplate=StudyExportTemplate.REDO)=StudyExportJob(jobId,
        template.code,template.version!!,status,now-100,now+100000,if(status=="ready")3 else null,null,false)
    private fun preflight(body:String,ready:Boolean=true)=JSONObject(body).let {
        StudyExportPreflight(ready,if(ready)emptyList()else listOf(StudyExportIssue(0,"REVISION_CHANGED")),it.getJSONArray("refs").length(),
            it.getString("template"),it.getString("templateVersion"))
    }
    private open inner class Fake:StudyExportTransport {
        var capability=capability()
        var preflights=0;var submits=0;var reads=0;var cancels=0;var pdfs=0;var pages=0
        var body:String?=null;var key:String?=null
        var response=job("queued")
        var lost=false;var rejected=false
        override suspend fun capabilities()=capability
        override suspend fun preflight(body:String):StudyExportPreflight {preflights++;return preflight(body,true)}
        override suspend fun submit(body:String,idempotencyKey:String):StudyExportJob {
            submits++
            this.body=body;key=idempotencyKey
            if(lost)throw IOException("response lost")
            if(rejected)throw StudyExportFailure("PRECHECK_FAILED",422,listOf(StudyExportIssue(0,"REVISION_CHANGED")))
            return response
        }
        override suspend fun status(jobId:String):StudyExportJob{reads++;assertEquals(this@StudyExportControllerTest.jobId,jobId);return response}
        override suspend fun cancel(jobId:String):StudyExportJob{cancels++;assertEquals(this@StudyExportControllerTest.jobId,jobId);return job("cancelled")}
        override suspend fun pdf(jobId:String):File{pdfs++;assertEquals(this@StudyExportControllerTest.jobId,jobId);return File("synthetic.pdf")}
        override suspend fun pageSvg(jobId:String,page:Int):ByteArray {pages++;assertEquals(this@StudyExportControllerTest.jobId,jobId);return byteArrayOf(page.toByte())}
    }
    private fun make(storage:Storage,fake:StudyExportTransport,candidates:List<StudyExportCandidate>,
                     current:()->String?={owner})=StudyExportController(owner,"fixture",candidates,storage,fake,current,{"stable-key"},{now})
    private fun assertCode(code:String,block:()->Unit){
        try{block();fail("Expected failure $code")}catch(e:StudyExportFailure){assertEquals(code,e.code)}
    }

    @Test fun explicitFallbackAndOrderedPositionRefsAreRequired()=runBlocking{
        val fallback=ref(position=1,current=true)
        val missing=StudyExportCandidate(fallback.key,"缺快照",null,fallback)
        val a=candidate();val b=candidate(ref(record="web-record-b"))
        val fake=Fake();val c=make(Storage(),fake,listOf(a,missing,b))
        c.toggle(b.key);c.toggle(missing.key);c.toggle(a.key)
        val blocked=c.runPreflight()
        assertFalse(blocked.ready);assertEquals("SNAPSHOT_UNAVAILABLE",blocked.issues.single().code)
        assertEquals(0,fake.preflights)
        c.allowCurrent(missing.key,true)
        assertTrue(c.runPreflight().ready);c.submit()
        val body=JSONObject(fake.body!!)
        val refs=body.getJSONArray("refs")
        assertEquals("web-record-b",refs.getJSONObject(0).getString("recordGid"))
        assertEquals(1,refs.getJSONObject(1).getInt("position"))
        assertTrue(refs.getJSONObject(1).getBoolean("useCurrentIfMissing"))
        assertFalse(refs.getJSONObject(2).getBoolean("useCurrentIfMissing"))
        assertFalse(body.getJSONObject("options").getBoolean("includePersonalNotes"))
    }

    @Test fun oldServerKeepsOfflineSelectionAndDoesNotCreateJob()=runBlocking{
        val fake=Fake().apply{capability=JSONObject()}
        val storage=Storage();val a=candidate()
        val c=make(storage,fake,listOf(a));c.toggle(a.key)
        try{c.runPreflight();fail("Feature gate expected")}catch(e:StudyExportFailure){assertEquals("FEATURE_DISABLED",e.code)}
        val restored=make(storage,fake,listOf(a))
        assertEquals(listOf(a.key),restored.draft().selected)
        assertEquals(0,fake.preflights);assertEquals(0,fake.submits)
    }

    @Test fun lostReceiptReopensSameBodyAndIdempotencyKeyWithoutSecondPreflight()=runBlocking{
        val fake=Fake().apply{lost=true}
        val storage=Storage();val a=candidate()
        val c=make(storage,fake,listOf(a));c.toggle(a.key);c.runPreflight()
        try{c.submit();fail("Lost receipt expected")}catch(_:IOException){}
        val body=fake.body;val key=fake.key
        assertTrue(c.draft().locked);assertNull(c.draft().jobId)
        val restored=make(storage,fake,listOf(a))
        fake.lost=false
        assertEquals(jobId,restored.submit().jobId)
        assertEquals(body,fake.body);assertEquals(key,fake.key)
        assertEquals(1,fake.preflights);assertEquals(2,fake.submits)
        val reopened=make(storage,fake,listOf(a));assertEquals(jobId,reopened.draft().jobId)
        assertEquals(jobId,reopened.refresh().jobId)
        assertEquals(1,fake.reads)
    }

    @Test fun authOwnerChangeBeforeAcknowledgementRetainsOriginalPending()=runBlocking{
        var active:String?=owner
        val fake=object:Fake(){
            override suspend fun submit(body:String,idempotencyKey:String):StudyExportJob {
                val result=super.submit(body,idempotencyKey);active="other";return result
            }
        }
        val a=candidate();val storage=Storage();val c=make(storage,fake,listOf(a)){active}
        c.toggle(a.key);c.runPreflight()
        try{c.submit();fail("Owner switch expected")}catch(_:CancellationException){}
        assertTrue(c.draft().locked);assertNull(c.draft().jobId)
        assertNull(storage.load("other","fixture"))
    }

    @Test fun selectionChangeInvalidatesPreflightAndStorageFailurePreventsNetworkSubmit()=runBlocking{
        val fake=Fake();val storage=Storage();val a=candidate();val b=candidate(ref(position=1))
        val c=make(storage,fake,listOf(a,b));c.toggle(a.key);c.runPreflight();c.toggle(b.key)
        try{c.submit();fail("New preflight required")}catch(e:StudyExportFailure){assertEquals("PRECHECK_REQUIRED",e.code)}
        c.runPreflight();storage.fail=true
        try{c.submit();fail("Durable pending write required")}catch(e:StudyExportFailure){assertEquals("LOCAL_DRAFT_SAVE_FAILED",e.code)}
        assertEquals(0,fake.submits)
    }

    @Test fun definitivePrecheckRaceUnlocksSelectionAndDoesNotOverwriteOtherJob()=runBlocking{
        val fake=Fake().apply{rejected=true};val a=candidate();val c=make(Storage(),fake,listOf(a))
        c.toggle(a.key);c.runPreflight()
        try{c.submit();fail("Reselection required")}catch(e:StudyExportFailure){assertEquals("PRECHECK_FAILED",e.code)}
        assertFalse(c.draft().locked);assertFalse(c.preflight!!.ready)
        c.toggle(a.key);assertTrue(c.draft().selected.isEmpty())
    }

    @Test fun readyArtifactsCheckStatusEveryReadPageBoundsAndExplicitCancel()=runBlocking{
        val fake=Fake();val storage=Storage();val a=candidate();val c=make(storage,fake,listOf(a))
        c.toggle(a.key);c.runPreflight();c.submit()
        assertEquals(0,fake.cancels)
        // A returning view resumes original job; no duplicate submit or implicit cancel.
        val restored=make(storage,fake,listOf(a))
        fake.response=job("ready")
        restored.refresh()
        assertEquals(File("synthetic.pdf"),restored.downloadPdf())
        assertArrayEquals(byteArrayOf(2),restored.pageSvg(2))
        try{restored.pageSvg(0);fail("page must start at 1")}catch(e:StudyExportFailure){assertEquals("EXPORT_NOT_READY",e.code)}
        assertEquals(1,fake.pdfs);assertEquals(1,fake.pages);assertTrue(fake.reads>=4)
        fake.response=job("queued")
        assertEquals("cancelled",restored.cancel().status);assertEquals(1,fake.cancels)
        restored.resetTerminal();assertFalse(restored.draft().locked)
    }

    @Test fun foldNeedsExplicitVersionAndOnlySendsCurrentGroupStableReferences()=runBlocking {
        val r=StudyFoldRef("workspace","12345678-1234-4234-9234-000000000001",3,"b".repeat(64),"word-a")
        val w=StudyExportCandidate(r.key,"合成词面",null,word=r)
        val fake=Fake();val c=make(Storage(),fake,listOf(w))
        c.checkCapability()
        assertFalse(c.templateAvailable(StudyExportTemplate.FOLD));assertCode("TEMPLATE_NOT_READY"){c.select(StudyExportTemplate.FOLD)}
        fake.capability=JSONObject("""{"studyFeatures":{"studyExports":true,"studyExportTemplates":["redo-paper","review-book","fold-memorization"]}}""");c.checkCapability()
        assertTrue(c.templateAvailable(StudyExportTemplate.FOLD));c.select(StudyExportTemplate.FOLD);c.toggle(w.key)
        c.runPreflight();fake.response=job("queued",StudyExportTemplate.FOLD);c.submit()
        val body=JSONObject(fake.body!!)
        assertEquals("study-fold-v1",body.getString("templateVersion"))
        assertEquals(setOf("source","groupGid","contentRev","contentHash","wordId"),
            body.getJSONArray("refs").getJSONObject(0).keys().asSequence().toSet())
        assertFalse(fake.body!!.contains("合成词面"))
    }
}
