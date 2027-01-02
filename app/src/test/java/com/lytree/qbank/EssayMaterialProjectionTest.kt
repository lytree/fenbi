package com.lytree.qbank

import com.lytree.qbank.data.cloud.EssayLearningClient
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class EssayMaterialProjectionTest {
    @Test fun exactOrderDuplicateTitlesAndParagraphIdsRemainScopedByMaterial(){
        val raw=JSONArray("""[{"gid":"m2","revision":1,"title":"Same","paragraphs":[{"id":"p1","text":"甲"},{"id":"p2","text":"换\n行"}]},{"gid":"m1","revision":2,"title":"Same","paragraphs":[{"id":"p1","text":"乙"}]}]""")
        val flat="Same\n甲\n换\n行\n\nSame\n乙"
        val materials=EssayLearningClient.verifiedMaterials(raw,flat)
        assertEquals(listOf("material:m2:1","material:m1:2"),materials.map{it.key});assertEquals(flat,materials.joinToString("\n\n"){it.text});assertEquals(listOf("p1","p2"),materials.first().paragraphs.map{it.id})
        assertTrue(EssayLearningClient.verifiedMaterials(raw,"unproven flat").isEmpty());assertTrue(EssayLearningClient.verifiedMaterials(null,flat).isEmpty());raw.getJSONObject(1).put("gid","m2");assertTrue(EssayLearningClient.verifiedMaterials(raw,flat).isEmpty())
    }
}
