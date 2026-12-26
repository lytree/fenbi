package com.lytree.qbank

import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.ui.study.PlanState
import com.lytree.qbank.ui.study.PlanCounts
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

class DailyPlanStateTest {
    private val gid=UUID.randomUUID().toString()
    private fun payload(day:String="2026-12-26",name:String="Synthetic")=JSONObject("""{
        "schemaVersion":1,"enabled":true,"zoneId":"Asia/Shanghai","effectiveDay":"$day","examName":"$name",
        "weekdayTargets":{"exam":10,"redo":2,"calc":3,"contrast":4},"weekendTargets":{"exam":10,"redo":2,"calc":3,"contrast":4}
    }""")
    private fun change(seq:Long,rev:Int,day:String="2026-12-26")=CloudSync.Change(seq,"study_plan",gid,"upsert",rev,100,payload(day))
    private fun page(vararg changes:CloudSync.Change)=CloudSync.ChangesPage(changes.toList(),changes.last().seq,false)

    @Test fun capabilityRequiresExplicitEntityVersion() {
        assertFalse(PlanState.supported(JSONObject("""{"studyFeatures":{"scope":"study-v1","schemaVersions":[1],"entities":["calc_session"]}}""")))
        assertFalse(PlanState.supported(JSONObject("""{"studyFeatures":{"scope":"study-v1","entityFilter":true}}""")))
        assertTrue(PlanState.supported(JSONObject("""{"studyFeatures":{"scope":"study-v1","entityFilter":true,"entityVersions":{"study_plan":[1]}}}""")))
    }

    @Test fun lostResponseReopenRetainsSameExactPendingBatch() {
        val state=PlanState(null)
        state.putDraft(null,payload(),true)
        val key=state.pending
        val body=state.batch().toString()
        val reopened=PlanState(state.serialize())
        assertEquals(key,reopened.pending)
        assertEquals(body,reopened.batch().toString())
        assertTrue(runCatching{reopened.putDraft(null,payload(name="different"),true)}.isFailure)
        reopened.acknowledge(CloudSync.PushOutcome(0,"applied",1,3))
        assertNull(reopened.pending)
        assertNull(reopened.latest)
        reopened.applyPage(page(change(3,1)))
        assertEquals(1,reopened.latest!!.getInt("rev"))
    }

    @Test fun pageValidationIsAtomicAndCursorNeverEntersCalcStream() {
        val state=PlanState(null)
        val invalid=change(4,2).copy(entity="calc_session")
        assertTrue(runCatching { state.applyPage(page(change(3,1),invalid)) }.isFailure)
        assertEquals(0,state.versions().size)
        assertEquals(0L,state.cursor)
        state.applyPage(page(change(3,1)))
        val reopened=PlanState(state.serialize())
        reopened.applyPage(page(change(9,2,"2026-12-27")))
        assertEquals(9L,reopened.cursor)
        assertEquals(1,reopened.current(LocalDate.parse("2026-12-26"))!!.getInt("rev"))
        assertEquals(2,reopened.current(LocalDate.parse("2026-12-27"))!!.getInt("rev"))
        assertEquals(2,reopened.latest!!.getInt("rev"))
    }

    @Test fun conflictPreservesLocalDraftOriginalAndRemoteAndCreatesNewKeyOnlyAfterDecision() {
        val state=PlanState(null)
        state.applyPage(page(change(2,1)))
        state.putDraft(state.latest,payload(name="local"),true)
        val oldKey=state.pending
        val body=state.batch().toString()
        val remote=JSONObject().put("gid",gid).put("payload",payload(name="remote"))
        state.acknowledge(CloudSync.PushOutcome(0,"conflict",serverRev=2,serverPayload=remote))
        val reopened=PlanState(state.serialize())
        assertEquals("remote",reopened.remote!!.getJSONObject("payload").getString("examName"))
        assertEquals("local",reopened.draft!!.getJSONObject("payload").getString("examName"))
        assertEquals(body,reopened.batch().toString())
        assertEquals(1,reopened.latest!!.getInt("rev"))
        reopened.putDraft(reopened.remote,reopened.draft!!.getJSONObject("payload"),true)
        assertNotEquals(oldKey,reopened.pending)
        assertEquals(2,reopened.batch().getJSONObject(0).getInt("baseRev"))
        assertEquals(3,reopened.batch().getJSONObject(0).getJSONObject("payload").getJSONObject("weekdayTargets").getInt("calc"))
    }

    @Test fun timezoneCutoverUsesOldZoneUntilExactInstantWithoutReclassifyingHistory() {
        val plan=JSONObject("""{"zoneId":"America/New_York","zoneChanges":[{"from":"Asia/Shanghai","to":"America/New_York","at":1798300800000}]}""")
        val cut=1798300800000L
        assertEquals("Asia/Shanghai",PlanState.zoneAt(plan,cut-1).id)
        assertEquals("America/New_York",PlanState.zoneAt(plan,cut).id)
        assertEquals(Instant.ofEpochMilli(cut-1).atZone(java.time.ZoneId.of("Asia/Shanghai")).toLocalDate(),PlanState.dateAt(plan,cut-1))
        assertEquals(Instant.ofEpochMilli(cut).atZone(java.time.ZoneId.of("America/New_York")).toLocalDate(),PlanState.dateAt(plan,cut))
    }

    @Test fun planCountsUseConfirmedThenLocalAndNeverCountTombstonedOrGradesTwice() {
        fun c(id:String,task:String,n:Int)=PlanCounts.Contribution(id,task,n)
        val remote=listOf(c("a","exam",8),c("b","redo",2))
        val local=listOf(c("a","exam",9),c("c","exam",2))
        assertEquals(PlanCounts.Totals(10,2),PlanCounts.combine(remote,local,emptySet()))
        assertEquals(PlanCounts.Totals(2,2),PlanCounts.combine(remote,local,setOf("a")))
        assertEquals("redo",PlanCounts.task("","record_wrong"))
        assertEquals("exam",PlanCounts.task("paper_practice","record_wrong"))
        assertNull(PlanCounts.estimate(listOf(2,3,4,5),2))
        assertEquals(1,PlanCounts.estimate(listOf(3,10,20,30,40),2))
    }

    @Test fun guestPreviewKeepsExistingPlanAndNeverQueuesCloud() {
        val old=JSONObject().put("pending",UUID.randomUUID().toString())
            .put("plan",JSONObject().put("gid",gid).put("rev",0).put("payload",payload()))
        val state=PlanState(old.toString())
        state.migrateLocalPreview()
        assertNull(state.pending)
        assertEquals(1,state.latest!!.getInt("rev"))
        state.putDraft(state.latest,payload(name="edited"),false)
        assertEquals(2,state.latest!!.getInt("rev"))
        assertNull(state.pending)
    }
}
