package com.lytree.qbank
import com.lytree.qbank.data.ai.*
import com.lytree.qbank.data.model.RubricDimension
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class AiPointEvidenceTest {
    private val request=AiGradingRequest("subjective","概括","建立服务站。",5.0,referenceAnswer="服务站",
        rubric=listOf(RubricDimension("p1","服务站",5.0)), requestVersion=2)
    private val json="""{"schemaVersion":2,"suggestedScore":4,"dimensionScores":{"p1":4},"covered":["服务站"],"missing":[],"reason":"补充细节","uncertainty":"low","model":"mock","evidence":[{"id":"p1","score":4,"quote":"建立服务站","reason":"部分命中"}]}"""
    @Test fun validatesAndRoundTripsEvidence() {
        val s=AiSuggestion.fromModelJson(json,request)
        assertEquals(4.0,s.suggestedScore,0.0)
        assertEquals("建立服务站",s.evidence.single().quote)
        assertEquals(0,s.evidence.single().start)
        assertEquals(s.evidence,AiSuggestion.fromStoredJson(s.toJsonString()).evidence)
    }
    @Test fun rejectsInventedEvidence() {
        try { AiSuggestion.fromModelJson(json.replace("建立服务站","虚构内容"),request); fail("应拒绝无原文依据") }
        catch(_:AiInvalidResponse) {}
    }
}
