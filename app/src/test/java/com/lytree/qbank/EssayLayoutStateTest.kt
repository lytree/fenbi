package com.lytree.qbank

import com.lytree.qbank.ui.essay.*
import org.junit.Assert.*
import org.junit.Test

class EssayLayoutStateTest {
    @Test fun materialPositionsRemainIndependentAndLegacyScrollIsCompatible(){
        val a=EssayLayoutState.rememberMaterial(EssayLayoutPosition(selectionStart=2,selectionEnd=4),"material:m2:1",87)
        val b=EssayLayoutState.rememberMaterial(a.copy(materialKey="material:m1:2"),"material:m1:2",133)
        assertEquals(87,EssayLayoutState.materialPosition(b,"material:m2:1"));assertEquals(133,EssayLayoutState.materialPosition(b,"material:m1:2"));assertEquals(0,EssayLayoutState.materialPosition(b,"material:m3:1"));assertEquals(2,b.selectionStart);assertEquals(4,b.selectionEnd);assertEquals(80,EssayLayoutState.materialPosition(EssayLayoutPosition(materialY=80),"legacy"))
    }
    @Test fun questionDefaultsAndDividerBounds() {
        for(kind in listOf("summary","analysis","countermeasure","application"))assertEquals(EssayLayoutMode.SPLIT,EssayLayoutState.initial(kind,390))
        assertEquals(EssayLayoutMode.ANSWER,EssayLayoutState.initial("essay",390))
        assertEquals(EssayLayoutMode.SPLIT,EssayLayoutState.initial("essay",600))
        assertEquals(42,EssayLayoutPosition().ratio);assertEquals(25,EssayLayoutState.ratio(-1));assertEquals(70,EssayLayoutState.ratio(100))
        assertEquals(0,EssayLayoutState.cursor(-1,5));assertEquals(5,EssayLayoutState.cursor(9,5))
    }
}