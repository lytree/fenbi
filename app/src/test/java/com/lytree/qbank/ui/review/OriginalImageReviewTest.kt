package com.lytree.qbank.ui.review
import com.lytree.qbank.data.model.ExamRecord
import org.junit.Assert.*
import org.junit.Test
class OriginalImageReviewTest {
    @Test fun onlyFrozenAndSubmitted() {
        val r=ExamRecord(status="done",submittedAt=1,hasQuestionSnapshot=true,contentFingerprint="a".repeat(64))
        assertTrue(OriginalImageReview.allowed(r))
        assertFalse(OriginalImageReview.allowed(r.copy(status="ongoing")))
        assertFalse(OriginalImageReview.allowed(r.copy(hasQuestionSnapshot=false)))
        assertFalse(OriginalImageReview.allowed(r.copy(submittedAt=0)))
        assertFalse(OriginalImageReview.allowed(r.copy(contentFingerprint="fallback")))
        assertTrue(OriginalImageReview.trusted("/v1/files/23456789-1234-4567-9123-123456789abc"))
        assertTrue(OriginalImageReview.trusted("data:image/png;base64,aGVsbG8="))
        assertFalse(OriginalImageReview.trusted("https://external.test/v1/files/23456789-1234-4567-9123-123456789abc"))
        assertFalse(OriginalImageReview.trusted("/sdcard/private.png"))
        assertFalse(OriginalImageReview.trusted("data:image/svg+xml;base64,aGVsbG8="))
    }
    @Test fun cropRotationMirrorAndHistory() {
        val p=OriginalImageReview.Point(.3f,.6f)
        for(t in 0..3)for(x in listOf(true,false))for(y in listOf(true,false)){
            val s=OriginalImageReview.State(crop=OriginalImageReview.Crop(.2f,.3f,.6f,.6f),turns=t,flipX=x,flipY=y)
            val q=OriginalImageReview.unproject(OriginalImageReview.project(p,s),s)
            assertEquals(p.x,q.x,.00001f);assertEquals(p.y,q.y,.00001f)
            val c=OriginalImageReview.crop(OriginalImageReview.Point(.1f,.1f),OriginalImageReview.Point(.9f,.9f),s)!!
            assertEquals(.48f,c.w,.00001f);assertEquals(.48f,c.h,.00001f)
            assertNull(OriginalImageReview.crop(p,p,s))
        }
        val h=OriginalImageReview.History()
        h.change(h.state.copy(turns=1));h.change(h.state.copy(overlay=2))
        h.undo();assertEquals(-1,h.state.overlay);h.redo();assertEquals(2,h.state.overlay)
        h.undo();h.change(OriginalImageReview.State());assertFalse(h.canRedo)
        assertEquals(OriginalImageReview.State(),OriginalImageReview.History().state)
    }
}
