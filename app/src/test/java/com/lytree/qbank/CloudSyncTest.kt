package com.lytree.qbank

import com.lytree.qbank.data.cloud.CloudSync
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CloudSyncTest {

    @Test
    fun normalizesServerAddress() {
        assertEquals("http://192.168.1.10:8787", CloudSync.normalizeBaseUrl("192.168.1.10:8787"))
        assertEquals("http://example.com", CloudSync.normalizeBaseUrl(" http://example.com/ "))
        assertEquals("https://example.com/api", CloudSync.normalizeBaseUrl("https://example.com/api/"))
        assertEquals("http://host:9000", CloudSync.normalizeBaseUrl("host:9000"))
        assertNull(CloudSync.normalizeBaseUrl(""))
        assertNull(CloudSync.normalizeBaseUrl("   "))
    }

    @Test
    fun parsesSnapshotListWithManifestCounts() {
        val json = JSONObject(
            """
            {"snapshots":[
              {"id":"s1","device":"Pixel","bytes":1024,"createdAt":1000,
               "manifest":{"versionName":"0.0.40","counts":{"papers":2,"questions":30}}},
              {"snapshotId":"s2","bytes":5,"createdAt":2000,"manifest":{}}
            ]}
            """.trimIndent()
        )
        val list = CloudSync.parseSnapshotList(json)
        assertEquals(2, list.size)
        assertEquals("s1", list[0].id)
        assertEquals("Pixel", list[0].device)
        assertEquals("0.0.40", list[0].versionName)
        assertEquals(2, list[0].papers)
        assertEquals(30, list[0].questions)
        assertEquals("s2", list[1].id)
        assertEquals(0, list[1].papers)
    }

    @Test
    fun toleratesMissingSnapshotArray() {
        assertEquals(0, CloudSync.parseSnapshotList(JSONObject("{}")).size)
    }
}
