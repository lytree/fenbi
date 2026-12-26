package com.lytree.qbank

import com.lytree.qbank.data.cloud.*
import com.lytree.qbank.data.db.StudyStore
import com.lytree.qbank.ui.calculation.*
import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.UUID

class CalculationReplayContractTest {
    private fun gid()=UUID.randomUUID().toString()
    private val rootDir=generateSequence(File(System.getProperty("user.dir"))){it.parentFile}.first{File(it,"tools/contracts/study-replay-vectors.json").isFile}
    private fun q(id:String)=BasicQuestion(id,CalculationKind.TWO_DIGIT_ADD_SUB,"37 + 58 =","两位数加减",95.0,0,false,CalcTolerance.Exact,TimeTargets(5.0,4.0,3.0))
    private fun makeRoot(gid:String,at:Long,answers:List<BasicAnswerRecord>)=StudyStore.Row(gid,StudyCalculationCodec.encode(gid,at,CalculationKind.TWO_DIGIT_ADD_SUB,"QA","fast",answers),1,"synced",false)
    @Test fun sharedVectors() {
        val v=JSONObject(File(rootDir,"tools/contracts/study-replay-vectors.json").readText())
        val cases=v.getJSONArray("cases")
        for(i in 0 until cases.length()){
            val c=cases.getJSONObject(i); val arr=c.getJSONArray("items"); val e=c.getJSONObject("expected")
            val s=CalculationReplay.stats((0 until arr.length()).map{arr.getJSONObject(it)})
            assertEquals(c.getString("id"),e.getInt("answered"),s.answered)
            assertEquals(e.getInt("graded"),s.graded);assertEquals(e.getInt("correct"),s.correct)
            assertEquals(e.getInt("timed"),s.timed);assertEquals(e.getInt("over"),s.over)
            assertEquals(e.getJSONArray("replayIndices").let{r->(0 until r.length()).map{r.getInt(it)}},s.indices)
        }
        val states=v.getJSONArray("reviewStates")
        for(i in 0 until states.length()){val e=states.getJSONObject(i);assertEquals(e.getString("expected"),CalculationReplay.reviewState(e))}
    }
    @Test fun multiRootGroupingFrozenReplayAndDeletionRecompute() {
        val a=makeRoot(gid(),1000,listOf(BasicAnswerRecord(q("1"),"95",true,4999),BasicAnswerRecord(q("2"),"95",true,5000),
            BasicAnswerRecord(q("3"),"94",false,5001),BasicAnswerRecord(q("4"),"95",true,5001)))
        val b=makeRoot(gid(),1001,listOf(BasicAnswerRecord(q("5"),"94",false,1000)))
        val roots=CalculationReplay.roots(listOf(a,b))
        assertEquals(3,roots.size)
        val groups=CalculationReplay.groups(roots+roots.first())
        assertEquals(listOf(2,1),groups.map{it.roots.size})
        val group=groups.first()
        val gid=gid()
        val p=StudyCalculationCodec.encodeReplay(gid,2000,group,group.roots.map{BasicAnswerRecord(StudyCalculationCodec.replayQuestion(it),"95",true,4000)})
        assertEquals(a.gid,p.getString("sourceGid"))
        repeat(2){i->
            val original=group.roots[i].rootItem;val replay=p.getJSONArray("items").getJSONObject(i)
            assertEquals(original.getString("itemId"),replay.getString("originItemId"))
            assertNotEquals(original.getString("itemId"),replay.getString("itemId"))
            assertTrue(StudyContract.equivalent(original.getJSONObject("parameters"),replay.getJSONObject("parameters")))
            assertEquals(original.getLong("targetMs"),replay.getLong("targetMs"))
        }
        val r=StudyStore.Row(gid,p,1,"synced",false)
        assertEquals(2,CalculationReplay.roots(listOf(a,b,r)).count{it.state=="met"})
        assertEquals(0,CalculationReplay.roots(listOf(a,b,r.copy(deleted=true))).count{it.state=="met"})
        assertEquals(1,CalculationReplay.roots(listOf(a.copy(deleted=true),b,r)).size)
    }
    @Test fun legacyRequiresFullFrozenParametersAndDateAndStableDuplicateOrdinal() {
        val old=JSONObject("""{"date":"2026-12-26 10:00:00","tixing":"旧速算","tihao":"TWO_DIGIT_ADD_SUB","tishu":1,"duishu":1,"questions":[{"question":"37 + 58 =","correctValue":95,"decimals":0,"percentInput":false,"userAnswer":"95","isCorrect":true,"questionTime":4999}]}""")
        val readOnly=LegacyCalculationImport.scan(JSONArray().put(old).toString(),"installation").single()
        assertEquals(LegacyCalculationImport.Category.READ_ONLY,readOnly.category)
        old.put("finishedAt",1798250400000L)
        old.getJSONArray("questions").getJSONObject(0).put("tolerance",JSONObject().put("kind","exact"))
            .put("targets",JSONObject.NULL).put("targetMs",JSONObject.NULL)
        val entries=LegacyCalculationImport.scan(JSONArray().put(old).put(old).toString(),"installation")
        assertTrue(entries.all{it.category==LegacyCalculationImport.Category.REPLAYABLE})
        assertNotEquals(entries[0].sourceKey,entries[1].sourceKey)
        assertEquals(entries.map{it.gid},LegacyCalculationImport.scan(JSONArray().put(old).put(old).toString(),"installation").map{it.gid})
        assertEquals(1798250400000L,entries.first().payload!!.getLong("finishedAt"))
    }
}
