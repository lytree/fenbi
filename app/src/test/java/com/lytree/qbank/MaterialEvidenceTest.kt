package com.lytree.qbank

import com.lytree.qbank.ui.exam.MaterialEvidence
import org.json.JSONObject
import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Test

class MaterialEvidenceTest {
    private val material="第一段。\n重复🙂。\n最后重复🙂。"
    private fun spec(start:Int,end:Int):JSONObject{
        val hash=MessageDigest.getInstance("SHA-256").digest(material.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 255)}
        return JSONObject().put("materialEvidence",JSONObject().put("version",1).put("state","linked")
            .put("materialSha256",hash).put("start",start).put("end",end).put("quote",material.substring(start,end)))
    }
    @Test fun verifiesExactSnapshotAndRejectsChangedSource(){
        val start=material.lastIndexOf("重复")
        val grading=spec(start,material.length).toString()
        assertEquals("重复🙂。",MaterialEvidence.verified(grading,material)?.quote)
        assertEquals(start,MaterialEvidence.verified(grading,material)?.start)
        assertNull(MaterialEvidence.verified(grading,material+"新"))
        assertNull(MaterialEvidence.verified("""{"materialEvidence":{"version":1,"state":"pending"}}""",material))
        assertNull(MaterialEvidence.verified(spec(material.indexOf("🙂")+1,material.length).toString(), material))
    }
    @Test fun verifiesIndependentV2WithoutPendingOrStale(){
        val first=spec(0,4).getJSONObject("materialEvidence").apply{remove("version");put("id","a")}
        val last=spec(material.lastIndexOf("重复"),material.length).getJSONObject("materialEvidence").apply{remove("version");put("id","b")}
        val pending=JSONObject().put("id","p").put("state","pending")
        val refs=org.json.JSONArray().put(first).put(pending).put(last)
        val root=JSONObject().put("materialEvidence",JSONObject().put("version",2).put("refs",refs))
        assertEquals(listOf("第一段。","重复🙂。"),MaterialEvidence.verifiedAll(root.toString(),material).map{it.quote})
        assertTrue(MaterialEvidence.verifiedAll(root.toString(),material+"改").isEmpty())
        refs.put(first)
        assertTrue(MaterialEvidence.verifiedAll(root.toString(),material).isEmpty())
    }
}
