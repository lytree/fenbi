package com.lytree.qbank

import com.lytree.qbank.data.cloud.CloudSync
import org.json.JSONArray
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

    @Test
    fun catalog_keeps_all_libraries_and_matches_papers_by_set_id() {
        val sets = JSONArray("""[
            {"gid":"a","libraryGid":"first","archived":true},
            {"gid":"b","libraryGid":"second"},
            {"gid":"c","libraryGid":"second"}
        ]""")
        val papers = JSONArray("""[
            {"gid":"p2","setGid":"b"},{"gid":"p1","setGid":"a"},{"gid":"p3","setGid":"b"}
        ]""")
        val catalog = CloudSync.buildCatalog(sets, papers)
        assertEquals(listOf("a", "b", "c"), catalog.map { it.gid })
        assertEquals(listOf("p1"), catalog[0].papers.map { it.gid })
        assertEquals(listOf("p2", "p3"), catalog[1].papers.map { it.gid })
        assertEquals(0, catalog[2].papers.size)
    }

    @Test
    fun reads_set_sort_order_from_catalog() {
        val set = CloudSync.toCatalogSet(
            JSONObject("""{"gid":"set-a","title":"五合一混刷","source":"导入自 x.xlsx","sortOrder":3,"rev":2,"updatedAt":900}"""),
            emptyList(),
        )!!
        assertEquals("set-a", set.gid)
        assertEquals(3, set.sortOrder)
        assertEquals(900L, set.updatedAt)
    }

    @Test
    fun old_server_without_sort_order_falls_back_to_zero() {
        // 老版本服务端不带 sortOrder：默认 0，端上退回「按时间倒序」，和升级前一样
        val set = CloudSync.toCatalogSet(JSONObject("""{"gid":"set-a","title":"旧组"}"""), emptyList())!!
        assertEquals(0, set.sortOrder)
        assertEquals("旧组", set.title)
    }

    @Test
    fun set_without_gid_is_skipped() {
        assertNull(CloudSync.toCatalogSet(JSONObject("""{"title":"无 gid"}"""), emptyList()))
    }
}
