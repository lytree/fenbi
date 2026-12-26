package com.lytree.qbank
import com.lytree.qbank.data.cloud.EssayLearningClient
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
class NativeEssayPolicyTest {
    @Test fun requiresAllCapabilityFields(){
        val j=JSONObject().put("schemaVersion",1).put("scope","essay-training-v1")
        for(key in listOf("enabled","serverAuthority","practice","simulation","privatePages","study","grading","recitation","statistics"))j.put(key,true)
        assertTrue(EssayLearningClient.supported(j))
        j.put("privatePages",false);assertFalse(EssayLearningClient.supported(j))
        j.put("privatePages",true).put("schemaVersion",2);assertFalse(EssayLearningClient.supported(j))
    }
    @Test fun strictMonotonicDeadlineAndServerCanReceive(){
        val a=EssayLearningClient.Attempt("record","simulation","active",1,2000,1000,100,true,false,emptyList())
        assertTrue(a.canEdit(1099));assertEquals(1L,a.remaining(1099))
        assertFalse(a.canEdit(1100));assertEquals(0L,a.remaining(1100))
        assertFalse(a.copy(serverCanReceive=false).canEdit(101))
        assertFalse(a.copy(submitted=true).canEdit(101))
        assertTrue(a.copy(mode="practice",deadline=0).canEdit(100000))
    }
    @Test fun sameStartRequestKeepsStableIdentity(){
        val s=EssayLearningClient.Start("paper",2,"id","practice",listOf("q1"))
        assertEquals(s,EssayLearningClient.Start.parse(s.json()))
    }
}
