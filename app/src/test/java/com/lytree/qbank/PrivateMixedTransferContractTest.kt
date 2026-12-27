package com.lytree.qbank

import com.lytree.qbank.data.ai.PrivateMixedTransferClient as C
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream

@RunWith(RobolectricTestRunner::class)
class PrivateMixedTransferContractTest {
    private val hash="a".repeat(64)
    private fun cap()=JSONObject().apply{
        put("enabled",true);put("schemaVersion",4);put("archiveType","fenbi-private-mixed-record-transfer");put("maxQuestions",10);put("maxArchiveBytes",100*1024*1024)
        listOf("requiresPinnedSourceKey","requiresExplicitAccountMapping","requiresExactExistingPaper","requiresCompletePages","ordinaryUntimedMixedOnly","requiresServerGradeEvidence","createsNewCompleteRecordOnly","previewTicketRequired").forEach{put(it,true)}
        listOf("ordinaryUntimedSubjectiveOnly","supportsManagedEssay","supportsMedia","supportsRubric","supportsAiSuggestion").forEach{put(it,false)}
        put("supportsAndroidAuthoritativeSource",true)
        put("supportedQuestionTypes",JSONArray(listOf("subjective","single","multi","judge","truefalse")))
    }
    private fun preview()=JSONObject().apply{
        put("packageSha256",hash);put("commitmentFingerprint","b".repeat(64));put("signingKeyFingerprint","c".repeat(64))
        put("recordGid","source-record");put("paperGid","paper");put("sourceCenterId","source");put("sourceAccountId","sa")
        put("targetCenterId","target");put("targetAccountId","ta")
        put("questionCount",2);put("pageCount",1);put("pendingReviewCount",1)
        put("score",2);put("fullScore",22);put("totalBytes",385);put("alreadyImported",false)
        put("previewToken","ticket");put("previewExpiresAt",10000)
        put("questions",JSONArray().put(JSONObject().put("questionGid","q1").put("questionType","subjective").put("pageCount",1))
            .put(JSONObject().put("questionGid","q2").put("questionType","single").put("pageCount",0)))
        put("pages",JSONArray().put(JSONObject().put("questionGid","q1").put("order",1).put("contentType","image/png")
            .put("byteLength",385).put("sha256","d".repeat(64)).put("receivedAt",42)))
    }
    private fun reject(j:JSONObject){assertTrue(runCatching{C.preview(j,"ta",hash,100)}.isFailure)}
    @Test fun gatesExactAndMemoryBounded(){
        assertEquals(C.LOCAL_LIMIT,C.capability(cap())!!.limit);assertTrue(C.capability(cap())!!.nativeSource)
        assertFalse(C.capability(cap().put("supportsAndroidAuthoritativeSource",false))!!.nativeSource)
        assertNull(C.capability(cap().put("enabled",false)));assertNull(C.capability(cap().put("schemaVersion",3)))
        assertNull(C.capability(cap().put("requiresExplicitAccountMapping","true")));assertNull(C.capability(cap().put("supportsMedia",true)))
    }
    @Test fun validReceiptPreservesAllEvidence(){
        val p=C.preview(preview(),"ta",hash,100)
        val receipt=preview().put("alreadyImported",true).put("previewToken","").put("previewExpiresAt",0)
        assertTrue(p.sameCommitment(C.preview(receipt,"ta",hash,100,false)))
        assertFalse(p.sameCommitment(C.preview(receipt.put("score",3),"ta",hash,100,false)))
        assertFalse(p.sameCommitment(C.preview(receipt.put("score",2).put("sourceCenterId","changed"),"ta",hash,100,false)))
    }
    @Test fun rejectWrongAccountHashesExpiredTicketsAndMissingPages(){
        reject(preview().put("targetAccountId","other"));reject(preview().put("packageSha256","f".repeat(64)))
        reject(preview().put("previewExpiresAt",100));reject(preview().put("previewToken",""))
        reject(preview().put("pageCount",2));reject(preview().put("totalBytes",386))
        reject(preview().apply{getJSONArray("pages").getJSONObject(0).put("sha256","bad")})
        reject(preview().apply{getJSONArray("pages").getJSONObject(0).put("order",2)})
        reject(preview().apply{getJSONArray("questions").getJSONObject(1).put("questionGid","q1")})
        reject(preview().apply{getJSONArray("questions").getJSONObject(0).put("questionType","single")})
        reject(preview().apply{getJSONArray("questions").getJSONObject(1).put("pageCount",1)})
        reject(preview().put("score",23))
    }
    @Test fun subjectiveV3CapabilityAndReceiptCannotBeConfusedWithV4(){
        val v3=cap().put("schemaVersion",3).put("archiveType","fenbi-private-record-transfer")
            .put("ordinaryUntimedMixedOnly",false).put("ordinaryUntimedSubjectiveOnly",true)
            .put("requiresServerGradeEvidence",false).put("supportedQuestionTypes",JSONArray(listOf("subjective")))
        assertNotNull(C.capability(v3,false));assertNull(C.capability(v3));assertNull(C.capability(cap(),false))
        assertNull(C.capability(v3.put("supportsRubric",true),false))
        fun one()=preview().apply{remove("questions");put("questionCount",1);put("score",0);put("fullScore",20)}
        val p=C.preview(one(),"ta",hash,100,mixed=false)
        assertEquals(listOf(C.Question("q1","subjective",1)),p.questions)
        assertTrue(p.sameCommitment(C.preview(one().put("alreadyImported",true),"ta",hash,100,false,false)))
        assertTrue(runCatching{C.preview(one(),"ta",hash,100)}.isFailure)
        assertTrue(runCatching{C.preview(preview(),"ta",hash,100,mixed=false)}.isFailure)
        assertTrue(runCatching{C.preview(one().put("questionCount",2),"ta",hash,100,mixed=false)}.isFailure)
        assertTrue(runCatching{C.preview(one().apply{getJSONArray("pages").getJSONObject(0).put("order",2)},"ta",hash,100,mixed=false)}.isFailure)
        assertTrue(runCatching{C.preview(one().put("targetAccountId","other"),"ta",hash,100,mixed=false)}.isFailure)
        assertTrue(runCatching{C.preview(one().put("previewExpiresAt",100),"ta",hash,100,mixed=false)}.isFailure)
    }
    @Test fun boundedReadsDoNotAcceptOversizeOrFakeZip(){
        assertArrayEquals(byteArrayOf(1,2,3),C.bounded(ByteArrayInputStream(byteArrayOf(1,2,3)),3))
        assertTrue(runCatching{C.bounded(ByteArrayInputStream(byteArrayOf(1,2,3)),2)}.isFailure)
        assertTrue(C.validZip(byteArrayOf(80,75,3,4,0)));assertFalse(C.validZip(byteArrayOf(80,75,5,6)))
        assertFalse(C.identity(" x"));assertFalse(C.identity("a\nb"))
    }
}