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
}
