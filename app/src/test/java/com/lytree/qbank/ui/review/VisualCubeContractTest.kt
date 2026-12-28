package com.lytree.qbank.ui.review

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class VisualCubeContractTest {
    private fun fixture():JSONObject {
        var dir=File(System.getProperty("user.dir"))
        while(!File(dir,"tools/contracts/visual-cube-net-vectors.json").isFile)dir=dir.parentFile?:error("fixture unavailable")
        return JSONObject(File(dir,"tools/contracts/visual-cube-net-vectors.json").readText())
    }
    private fun scene()=fixture().getJSONObject("scene").toString()
    @Test fun sharedGeometryAndDirection() {
        val fixture=fixture();val s=VisualCubeContract.parse(scene())!!
        val closed=VisualCubeContract.fold(s,1.0)
        fun equal(v:VisualCubeContract.V,n:org.json.JSONArray,scale:Double=1.0) {
            listOf(v.x,v.y,v.z).forEachIndexed{i,x->assertEquals(n.getDouble(i),x*scale,1e-7)}
        }
        for(i in closed.indices){
            val f=closed[i];val expected=fixture.getJSONArray("closed").getJSONObject(i)
            assertEquals(expected.getString("id"),f.id);equal(f.center,expected.getJSONArray("center"),2.0)
            equal(f.normal,expected.getJSONArray("normal"))
            f.vertices.forEachIndexed{j,v->equal(v,expected.getJSONArray("vertices").getJSONArray(j),2.0)}
            val a=f.arrow[4];equal(VisualCubeContract.V((a.x-f.center.x)/.34,(a.y-f.center.y)/.34,(a.z-f.center.z)/.34),expected.getJSONArray("direction"))
        }
        assertEquals(6,closed.size);assertEquals(6,VisualCubeContract.fold(s,0.5).size)
        assertTrue(VisualCubeContract.fold(s,Double.NaN).isEmpty())
        assertEquals(1.0,VisualCubeContract.project(VisualCubeContract.V(0.0,0.0,1.0),90.0,0.0).x,1e-7)
    }
    @Test fun strictSnapshotAndCapability() {
        val b=VisualCubeContract.Binding("record", "synthetic-cube",0,1000,"a".repeat(64))
        val raw=scene();val json=JSONObject().put("schemaVersion",1).put("kind","cube-net").put("recordGid",b.recordGid)
            .put("questionGid",b.questionGid).put("position",0).put("questionRev",1).put("questionFingerprint",b.fingerprint)
            .put("sceneRevision",1).put("recordSubmittedAt",1000).put("snapshotFrozenAt",900).put("snapshotSchemaVersion",1)
            .put("publishedAt",800).put("snapshotHash",VisualCubeContract.sha(raw)).put("sceneJson",raw).put("answerEditable",false)
        assertNotNull(VisualCubeContract.response(json.toString(),b))
        fun bad(key:String,value:Any){assertNull(key,VisualCubeContract.response(JSONObject(json.toString()).put(key,value).toString(),b))}
        bad("recordGid","other");bad("position",1);bad("questionRev",2);bad("questionFingerprint","b".repeat(64))
        bad("recordSubmittedAt",1001);bad("snapshotFrozenAt",1001);bad("publishedAt",1001);bad("answerEditable",true)
        bad("snapshotHash","f".repeat(64));bad("sceneJson",raw+" ");bad("snapshotSchemaVersion",2)
        assertNull(VisualCubeContract.response(json.toString(),b.copy(fingerprint="bad")))
        assertTrue(VisualCubeContract.capable("""{"enabled":true,"schemaVersion":1,"kinds":["cube-net"]}"""))
        assertFalse(VisualCubeContract.capable("""{"enabled":false,"schemaVersion":1,"kinds":["cube-net"]}"""))
        assertFalse(VisualCubeContract.capable("""{"enabled":false,"enabled":true,"schemaVersion":1,"kinds":["cube-net"]}"""))
    }
    @Test fun rejectsScriptsUnknownAssetsInvalidNetAndDuplicateFields() {
        assertNull(VisualCubeContract.parse(JSONObject(scene()).put("script","evil").toString()))
        assertNull(VisualCubeContract.parse(JSONObject(scene()).put("assetHashes",org.json.JSONArray().put("external")).toString()))
        assertNull(VisualCubeContract.parse(scene().replaceFirst("{","{\"kind\":\"cube-net\",")))
        val broken=JSONObject(scene());broken.getJSONArray("faces").getJSONObject(1).put("parent","unknown")
        assertNull(VisualCubeContract.parse(broken.toString()))
        val repeat=JSONObject(scene());repeat.getJSONArray("faces").getJSONObject(1).put("x",0).put("y",0)
        assertNull(VisualCubeContract.parse(repeat.toString()))
    }
}