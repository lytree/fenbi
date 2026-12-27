package com.lytree.qbank

import com.lytree.qbank.data.cloud.EssayStudyToolsClient as S
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EssayStudyToolsContractTest {
    private val ref=S.Ref("m1","p1")
    private val doc=S.Document(listOf(S.Selection(ref,"主题","个人笔记")),listOf(S.Node("node_1","标题","内容",listOf(ref))))
    @Test fun typedDocumentRoundTripPreservesAllFields(){
        assertEquals(doc,S.Document.parse(doc.json()))
        assertTrue(doc.valid(setOf(ref)))
        assertFalse(doc.valid(emptySet()))
        assertFalse(doc.copy(selections=doc.selections+doc.selections).valid(setOf(ref)))
        assertFalse(doc.copy(outline=listOf(doc.outline.first().copy(references=listOf(ref,ref)))).valid(setOf(ref)))
    }
    @Test fun studyRequiresExactFrozenParagraphAndVersion(){
        val source=JSONObject().put("schemaVersion",1).put("configRevision",1).put("revision",2).put("document",doc.json())
            .put("materials",JSONArray().put(JSONObject().put("gid","m1").put("revision",1).put("title","材料").put("paragraphs",JSONArray().put(JSONObject().put("id","p1").put("text","合成段落")))))
        val parsed=S.StudyParser.parse(source)
        assertEquals(doc,parsed.document);assertEquals(setOf(ref),parsed.allowed);assertEquals(2,parsed.revision)
        source.put("configRevision",0)
        assertTrue(runCatching{S.StudyParser.parse(source)}.isFailure)
        source.put("configRevision",1).put("document",doc.copy(selections=listOf(S.Selection(S.Ref("other","p1"),"",""))).json())
        assertTrue(runCatching{S.StudyParser.parse(source)}.isFailure)
    }
    private fun card(ch:Char,due:Long)=JSONObject().put("gid",ch.toString().repeat(64)).put("recordGid","r").put("questionGid","q")
        .put("configRevision",1).put("sourceKind","material").put("sourceRevision",1).put("sourceHash","f".repeat(64)).put("kind","phrase")
        .put("excerpt","原文").put("note","笔记").put("queued",true).put("nextReviewAt",due).put("reviewCount",0).put("revision",1)
    private fun entry(c:JSONObject)=JSONObject().put("card",c).put("paperName","合成卷").put("position",0)
    @Test fun dueQueueRejectsFutureDuplicateOrInvalidCursor(){
        val a=card('a',100);val b=card('b',100)
        val j=JSONObject().put("schemaVersion",1).put("serverNow",100).put("totalDue",3).put("hasMore",true)
            .put("entries",JSONArray().put(entry(a)).put(entry(b))).put("next",JSONObject().put("afterDue",100).put("afterGid","b".repeat(64)))
        val page=S.parseDue(j,null);assertEquals(2,page.entries.size);assertEquals("b".repeat(64),page.next?.gid)
        assertTrue(runCatching{S.parseDue(j,S.Cursor(100,"a".repeat(64)))}.isFailure)
        j.put("entries",JSONArray().put(entry(a)).put(entry(a)))
        assertTrue(runCatching{S.parseDue(j,null)}.isFailure)
        j.put("entries",JSONArray().put(entry(card('c',101))))
        assertTrue(runCatching{S.parseDue(j,null)}.isFailure)
    }
}