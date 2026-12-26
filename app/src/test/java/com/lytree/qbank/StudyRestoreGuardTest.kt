package com.lytree.qbank

import com.lytree.qbank.data.cloud.StudyRestoreGuard
import org.json.JSONObject
import org.junit.Test
import org.junit.Assert.*

class StudyRestoreGuardTest {
    private fun cap(generation:String,head:String)=JSONObject().put("studyFeatures",JSONObject()
        .put("restoreGeneration",generation).put("entityHeads",JSONObject().put("calc_session",head)))
    @Test fun firstGenerationAndLegacyCompatibility(){
        val a=StudyRestoreGuard.assess(null,false,cap("a","3"),mapOf("calc_session" to 3L))
        assertEquals("a",a.generation);assertFalse(a.blocked)
        assertTrue(StudyRestoreGuard.assess("a",false,JSONObject(),mapOf("calc_session" to 3L)).blocked)
        assertFalse(StudyRestoreGuard.assess(null,false,JSONObject(),mapOf("calc_session" to 3L)).blocked)
    }
    @Test fun rollbackAndRestorationRemainPaused(){
        val map=mapOf("calc_session" to 4L)
        assertTrue(StudyRestoreGuard.assess("a",false,cap("a","3"),map).blocked)
        assertTrue(StudyRestoreGuard.assess("a",false,cap("b","55"),map).blocked)
        val sticky=StudyRestoreGuard.assess("a",true,cap("a","55"),map)
        assertEquals("a",sticky.generation);assertTrue(sticky.blocked)
    }
}