package com.lytree.qbank.ui.review

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class VisualMeshContractTest {
    private val rawMesh="""{"vertices":[[0,0,0],[2,0,0],[0,1,0],[0,0,1]],"triangles":[[0,1,2],[0,2,3]]}"""
    private val hash=VisualCubeContract.sha(rawMesh)
    private val binding=VisualCubeContract.Binding("record","q",0,30,"a".repeat(64))
    private fun scene()=JSONObject().put("schemaVersion",1).put("kind","static-mesh").put("sceneId","m").put("questionGid","q").put("questionRev",3).put("sceneRev",2)
        .put("assetHashes",JSONArray()).put("meshJson",rawMesh).put("meshHash",hash).put("humanReview",JSONObject().put("meshHash",hash).put("reviewedAt",10).put("note","checked"))
    private fun response(raw:String=scene().toString())=JSONObject().put("schemaVersion",1).put("kind","static-mesh").put("recordGid","record").put("questionGid","q")
        .put("position",0).put("questionRev",3).put("questionFingerprint",binding.fingerprint).put("sceneRevision",2).put("recordSubmittedAt",30)
        .put("snapshotFrozenAt",15).put("snapshotSchemaVersion",1).put("publishedAt",20).put("snapshotHash",VisualCubeContract.sha(raw)).put("sceneJson",raw).put("answerEditable",false)
    @Test fun exactHistoryAndHumanReviewOnly(){
        val r=response();assertNotNull(VisualMeshContract.response(r.toString(),binding))
        for((key,value) in listOf("recordGid" to "other","snapshotHash" to "f".repeat(64),"questionFingerprint" to "b".repeat(64),"snapshotFrozenAt" to 31,"publishedAt" to 31,"answerEditable" to true))
            assertNull(VisualMeshContract.response(response().put(key,value).toString(),binding))
        val unreviewed=scene().put("humanReview",JSONObject.NULL)
        assertNull(VisualMeshContract.response(response(unreviewed.toString()).toString(),binding))
        val late=scene();late.getJSONObject("humanReview").put("reviewedAt",21)
        assertNull(VisualMeshContract.response(response(late.toString()).toString(),binding))
        val external=scene().put("assetHashes",JSONArray().put("external"))
        assertNull(VisualMeshContract.response(response(external.toString()).toString(),binding))
        assertFalse(VisualMeshContract.capable("""{"enabled":true,"schemaVersion":1,"kinds":["cube-net"]}"""))
        assertTrue(VisualMeshContract.capable("""{"enabled":true,"schemaVersion":1,"kinds":["cube-net","static-mesh"]}"""))
        assertFalse(VisualMeshContract.capable("""{"enabled":false,"schemaVersion":1,"kinds":["static-mesh"]}"""))
    }
    @Test fun immutableFixedProjectionAndStrictMesh(){
        val m=VisualMeshContract.parseMesh(rawMesh)!!
        val f=VisualMeshContract.project(m,VisualMeshContract.View.FRONT,25.0,-25.0)
        assertEquals(f,VisualMeshContract.project(m,VisualMeshContract.View.FRONT,80.0,40.0))
        assertNotEquals(f,VisualMeshContract.project(m,VisualMeshContract.View.TOP,25.0,-25.0))
        assertNotEquals(f,VisualMeshContract.project(m,VisualMeshContract.View.SIDE,25.0,-25.0))
        assertNotEquals(VisualMeshContract.project(m,VisualMeshContract.View.ROTATE,25.0,-25.0),VisualMeshContract.project(m,VisualMeshContract.View.ROTATE,80.0,-25.0))
        assertNull(VisualMeshContract.parseMesh(rawMesh.replace("[0,2,3]","[2,1,0]")))
        assertNull(VisualMeshContract.parseMesh(rawMesh.replace("[0,2,3]","[0,5,3]")))
        assertNull(VisualMeshContract.parseMesh(rawMesh.replace("[0,2,3]","[0,0,3]")))
        assertNull(VisualMeshContract.parseMesh(rawMesh.replace("\"triangles\":","\"vertices\":[],\"triangles\":")))
    }
}