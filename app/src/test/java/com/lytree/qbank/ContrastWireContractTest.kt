package com.lytree.qbank

import com.lytree.qbank.data.cloud.ContrastWireContract
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class ContrastWireContractTest {
    private fun fixture():JSONObject {
        val root=System.getProperty("qbank.workspaceRoot")?:error("workspace root required")
        return JSONObject(File(root,"tools/contracts/study-contrast-vectors.json").readText())
    }
    @Test fun sharedContractVectorsMatchServer() {
        val cases=fixture().getJSONArray("cases")
        repeat(cases.length()) { i->
            val row=cases.getJSONObject(i)
            assertEquals(row.getString("id"),row.getBoolean("valid"),ContrastWireContract.valid(row.getJSONObject("payload")))
        }
    }
    @Test fun capabilityNeedsExplicitEntityFilteringAndVersion() {
        fun status()=JSONObject("""{"studyFeatures":{"scope":"study-v1","contrastStudy":true,"entityFilter":true,"entities":["contrast_session"],"entityVersions":{"contrast_session":[1]}}}""")
        assertTrue(ContrastWireContract.supports(status()))
        for(field in listOf("contrastStudy","entityFilter","entities","entityVersions","scope")){
            assertFalse(ContrastWireContract.supports(status().apply{getJSONObject("studyFeatures").remove(field)}))
        }
        assertFalse(ContrastWireContract.supports(status().apply{getJSONObject("studyFeatures").put("contrastStudy","true")}))
    }
}
