package com.lytree.qbank
import com.lytree.qbank.data.cloud.EssayNoticeFields
import org.junit.Assert.*
import org.junit.Test
class EssayNoticeFieldsTest{
    @Test fun exactStructuredFieldsAndLegacyFallback(){
        val f=EssayNoticeFields("A","B","C\nD","E")
        assertEquals("A\nB\nC\nD\nE",f.text)
        assertEquals(f,EssayNoticeFields.verified(f.json(),f.text))
        assertNull(EssayNoticeFields.verified(null,f.text))
        assertNull(EssayNoticeFields.verified(f.json(),"different"))
        assertNull(EssayNoticeFields.verified(f.json().put("extra","bad"),f.text))
        assertNull(EssayNoticeFields.verified(f.json().put("body",123),f.text))
        val different=EssayNoticeFields("A\nB","C","D","E");assertEquals(f.text,different.text);assertNotEquals(f,different)
    }
}
