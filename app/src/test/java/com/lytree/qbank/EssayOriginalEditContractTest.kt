package com.lytree.qbank

import com.lytree.qbank.data.ai.EssayPageEditPlan as Plan
import com.lytree.qbank.data.ai.PrivateAnswerPagesClient as Pages
import com.lytree.qbank.data.cloud.CloudSync
import org.junit.Assert.*
import org.junit.Test

class EssayOriginalEditContractTest{
    private val session=CloudSync.Session("http://127.0.0.1:51924","qa","synthetic",Long.MAX_VALUE,"owner")
    private val one=Pages.Page("page-a",1,"a".repeat(64),"image/png",17)
    private val three=Pages.Page("page-c",3,"b".repeat(64),"image/jpeg",25)
    private fun manifest(rev:Int=7,expected:Int=3,pages:List<Pages.Page> = listOf(one,three),
                         missing:List<Int> =(1..expected).filter{slot->pages.none{it.order==slot}},
                         frozenAt:Long=0,frozenRev:Int=0,s:CloudSync.Session=session)=
        Pages.Manifest(rev,expected,missing,frozenAt,frozenRev,pages,s,"/v1/records/r/questions/q/private-pages")
    @Test fun movingIntoHolePreservesAllPageEvidenceAndNewMissingSlot(){
        val p=Plan.move(manifest(),three,2,40)
        assertEquals(listOf(one,three.copy(order=2)),p.pages);assertEquals(listOf(3),p.missing);assertEquals(8,p.revision)
        assertTrue(p.matches(manifest(rev=8,pages=p.pages)))
        assertFalse(p.matches(manifest(rev=9,pages=p.pages)))
        assertFalse(p.matches(manifest(rev=8,pages=listOf(one,three.copy(order=2,sha256="c".repeat(64))))))
        assertFalse(p.matches(manifest(rev=8,pages=p.pages,missing=listOf(2))))
        assertFalse(p.matches(manifest(rev=8,pages=p.pages,frozenAt=1,frozenRev=1)))
    }
    @Test fun occupiedSlotSwapsWithoutChangingEvidence(){
        val p=Plan.move(manifest(),one,3,40)
        assertEquals(listOf(three.copy(order=1),one.copy(order=3)),p.pages)
        assertEquals(listOf(2),p.missing)
    }
    @Test fun removalLeavesGapUntilExplicitCompaction(){
        val p=Plan.remove(manifest(),one)
        assertEquals(3,p.expected);assertEquals(listOf(1,2),p.missing);assertEquals(listOf(three),p.pages)
        val after=manifest(rev=8,pages=p.pages)
        val compact=Plan.compact(after,1,40)
        assertEquals(1,compact.expected);assertEquals(listOf(three.copy(order=1)),compact.pages);assertTrue(compact.missing.isEmpty())
        assertEquals(9,compact.revision)
    }
    @Test fun rejectsInvalidPartialDuplicateNoOpAndFrozenEdits(){
        assertFalse(Plan.valid(manifest(missing=listOf(1))))
        assertFalse(Plan.valid(manifest(pages=listOf(one,one))))
        assertTrue(runCatching{Plan.order(manifest(),listOf(one.id to 1),3,40)}.isFailure)
        assertTrue(runCatching{Plan.order(manifest(),listOf(one.id to 1,three.id to 1),3,40)}.isFailure)
        assertTrue(runCatching{Plan.order(manifest(),listOf(one.id to 1,three.id to 3),3,40)}.isFailure)
        assertTrue(runCatching{Plan.compact(manifest(),1,40)}.isFailure)
        assertTrue(runCatching{Plan.remove(manifest(frozenAt=1,frozenRev=2),one)}.isFailure)
        assertTrue(runCatching{Plan.remove(manifest(frozenAt=0,frozenRev=2),one)}.isFailure)
    }
    @Test fun staleManifestCheckIncludesOwnerPathAndWholeEvidence(){
        assertTrue(Plan.same(manifest(),manifest()))
        assertFalse(Plan.same(manifest(),manifest(rev=8)))
        assertFalse(Plan.same(manifest(),manifest(s=session.copy(accountId="other"))))
        assertFalse(Plan.same(manifest(),manifest(pages=listOf(one.copy(bytes=18),three))))
    }
}
