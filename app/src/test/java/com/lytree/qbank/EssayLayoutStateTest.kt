package com.lytree.qbank

import com.lytree.qbank.ui.essay.*
import org.junit.Assert.*
import org.junit.Test

class EssayLayoutStateTest {
    @Test fun questionDefaultsAndDividerBounds() {
        for(kind in listOf("summary","analysis","countermeasure","application"))assertEquals(EssayLayoutMode.SPLIT,EssayLayoutState.initial(kind,390))
        assertEquals(EssayLayoutMode.ANSWER,EssayLayoutState.initial("essay",390))
        assertEquals(EssayLayoutMode.SPLIT,EssayLayoutState.initial("essay",600))
        assertEquals(42,EssayLayoutPosition().ratio);assertEquals(25,EssayLayoutState.ratio(-1));assertEquals(70,EssayLayoutState.ratio(100))
        assertEquals(0,EssayLayoutState.cursor(-1,5));assertEquals(5,EssayLayoutState.cursor(9,5))
    }
}