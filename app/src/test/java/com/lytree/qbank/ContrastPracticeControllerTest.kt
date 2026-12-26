package com.lytree.qbank

import com.lytree.qbank.engine.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class ContrastPracticeControllerTest {
    companion object {
        const val OWNER="center-A/account-1"
        const val GROUP="bf0e3cc4-d0b0-4d0a-8c4b-9106ecfdb17e"
        const val CHOICE_A="c1031aa8-84b4-4269-a0d2-3c56c8f69517"
        const val CHOICE_B="8c99c99f-fa44-425c-8da2-45b7eb65d21d"
        const val SESSION="95d203b8-6793-4077-9c19-8624bc4691e6"

        /** Synthetic catalog signs nothing. Tests verify copying supplied proof and not minting it. */
        fun catalog(source:String="workspace",rev:Long=3,removeB:Boolean=false,proof:Boolean=true):JSONObject {
            val hash="a".repeat(64)
            val members=JSONArray()
            fun member(id:String,word:String,meaning:String) = JSONObject().put("wordId",id).put("sourceItemId","src-$id")
                .put("word",word).put("meaning",meaning).put("comparison","用法对照").put("collocation","搭配")
                .put("example",JSONObject.NULL)
            members.put(member("a","甲词","第一种情况"))
            members.put(if(removeB)member("c","丙词","其他情况") else member("b","乙词","另一种情况"))
            val group=JSONObject().put("groupGid",GROUP).put("contentRev",rev).put("contentHash",hash)
                .put("source",source).put("library","合成词库").put("path",JSONArray(listOf("完整分类","辨析组"))).put("members",members)
            fun question(id:String,correct:String,stem:String):JSONObject {
                val snapshot=JSONObject().put("groupGid",GROUP).put("contentRev",rev).put("contentHash",hash)
                    .put("source","workspace").put("wordId",correct).put("stem",stem).put("correctId",correct)
                    .put("explanation","人工确认说明").put("options",JSONArray(listOf(
                        JSONObject().put("wordId","a").put("text","甲词"),JSONObject().put("wordId","b").put("text","乙词"))))
                return JSONObject().put("choiceId",id).put("snapshot",snapshot).put("confirmationHash","c".repeat(64)).apply {
                    if(proof)put("proof","d".repeat(64))
                }
            }
            val questions=if(removeB)JSONArray() else JSONArray(listOf(question(CHOICE_A,"a","请选择表示第一种情况的词"),
                question(CHOICE_B,"b","请选择表示另一种情况的词")))
            val memberProofs=JSONObject()
            if(proof) {
                memberProofs.put("a","e".repeat(64))
                memberProofs.put(if(removeB)"c" else "b","f".repeat(64))
            }
            return JSONObject().put("source",source).put("contentRev",rev).put("status","ready")
                .put("groups",JSONArray(listOf(JSONObject().put("group",group).put("questions",questions)
                    .put("explicit",true).put("memberProofs",memberProofs)))).put("unmappedCount",0)
        }
        private fun group(source:String="workspace",rev:Long=3,removeB:Boolean=false,proof:Boolean=true)=
            ContrastCatalogCodec.decode(catalog(source,rev,removeB,proof)).groups.single()
        fun controller(group:ContrastGroupSnapshot=group(),elapsed:()->Long={1000L},wall:()->Long={1798301101000L}):ContrastPracticeController {
            var counter=1L
            return ContrastPracticeController(OWNER,group,elapsed,wall,{UUID(7,counter++).toString()},SESSION)
        }
    }

    @Test fun m5PlanFourChoicesAccuracyAndDirectionalMistakesFromFrozenVersion() {
        var now=0L
        val controller=controller(elapsed={now})
        controller.browse()
        controller.beginSelf("a")
        controller.reveal("a")
        controller.browse() // merely revealed, intentionally not counted
        assertEquals(0,controller.summary().planCount)
        assertNull(controller.prepareCompletion(OWNER))
        controller.beginChoice(CHOICE_A); now=1000
        assertTrue(controller.choose(CHOICE_A,"b"))
        assertFalse(controller.choose(CHOICE_A,"b"))
        controller.beginChoice(CHOICE_B);now=2500
        assertTrue(controller.choose(CHOICE_B,"a"))
        controller.beginChoice(CHOICE_A);now=3000
        assertTrue(controller.choose(CHOICE_A,"a"))
        controller.beginSelf("b");now=4000
        assertFalse(controller.assess("b",ContrastAssessment.UNSURE)) // cannot self-assess hidden answer
        controller.reveal("b")
        assertTrue(controller.assess("b",ContrastAssessment.UNSURE))
        assertFalse(controller.assess("b",ContrastAssessment.UNSURE))
        assertEquals(ContrastSessionSummary(4,3,1,1),controller.summary())
        val completion=controller.prepareCompletion(OWNER)!!
        val p=JSONObject(completion.payloadJson)
        assertEquals(3L,p.getLong("contentRev"))
        assertEquals(4,p.getJSONArray("items").length())
        val first=p.getJSONArray("items").getJSONObject(0)
        assertEquals("d".repeat(64),first.getJSONObject("snapshot").getString("proof"))
        assertEquals("c".repeat(64),first.getJSONObject("snapshot").getString("confirmationHash"))
        assertEquals(CHOICE_A,first.getJSONObject("snapshot").getString("choiceId"))
        assertEquals(1000L,first.getLong("durationMs"))
        val self=p.getJSONArray("items").getJSONObject(3)
        assertTrue(self.isNull("correctId"))
        assertTrue(self.isNull("selectedId"))
        assertEquals("unsure",self.getJSONObject("snapshot").getString("value"))
        assertEquals("f".repeat(64),self.getJSONObject("snapshot").getString("proof"))
        assertEquals("乙词",self.getJSONObject("snapshot").getJSONObject("reveal").getString("word"))
        assertEquals(controller.summary(),ContrastPracticeStatistics.summarize(p))

        val sessions=listOf(ContrastStoredSession(OWNER,completion.gid,completion.payloadJson))
        val before=ContrastPracticeStatistics.mistakes(OWNER,listOf(group()),sessions)
        assertEquals(setOf("a" to "b","b" to "a"),before.map { it.correctId to it.selectedId }.toSet())
        assertTrue(before.all { it.occurrences==1 && it.canPractice })
        val after=ContrastPracticeStatistics.mistakes(OWNER,listOf(group(rev=4,removeB=true)),sessions)
        assertTrue(after.all { !it.canPractice && it.contentRev==3L && it.latestSnapshot.getJSONArray("options").length()==2 })
        assertTrue(ContrastPracticeStatistics.mistakes("other-owner",listOf(group()),sessions).isEmpty())
        val tombstone=ContrastStoredSession(OWNER,completion.gid,JSONObject().put("schemaVersion",1).put("deletedAt",1798301201000L).toString())
        assertTrue(ContrastPracticeStatistics.mistakes(OWNER,listOf(group()),sessions+listOf(tombstone)).isEmpty())
    }

    @Test fun noProofOrLegacyChoiceCannotGenerateGuessedTraining() {
        val c=controller(group(proof=false))
        assertTrue(c.groupSnapshot().choices.isEmpty())
        assertNull(c.beginChoice(CHOICE_A))
        assertFalse(c.canAssess("a"))
        c.beginSelf("a");c.reveal("a")
        assertFalse(c.assess("a",ContrastAssessment.KNOWN))
        assertNull(c.prepareCompletion(OWNER))
        val legacy=controller(group(source="legacy"))
        assertTrue(legacy.groupSnapshot().choices.isEmpty())
        assertTrue(legacy.canAssess("a"))
        legacy.beginSelf("a");legacy.reveal("a")
        assertTrue(legacy.assess("a",ContrastAssessment.KNOWN))
        assertEquals(ContrastSessionSummary(1,0,0,1),legacy.summary())
    }

    @Test fun malformedChoiceIsNeverOfferedAndUnavailableSourceDoesNotFallback() {
        val raw=catalog()
        val row=raw.getJSONArray("groups").getJSONObject(0)
        val questions=row.getJSONArray("questions")
        questions.getJSONObject(0).getJSONObject("snapshot").put("stem","答案是甲词")
        questions.getJSONObject(1).getJSONObject("snapshot").getJSONArray("options")
            .getJSONObject(1).put("wordId","a")
        assertTrue(ContrastCatalogCodec.decode(raw).groups.single().choices.isEmpty())
        raw.put("status","unavailable")
        assertTrue(ContrastCatalogCodec.decode(raw).groups.isEmpty())
    }

    @Test fun frozenRetryAndOwnerGuardExactlyOnceSave() {
        var wall=1798301101000L
        val c=controller(wall={wall})
        c.beginChoice(CHOICE_A)
        assertTrue(c.choose(CHOICE_A,"b"))
        assertNull(c.prepareCompletion("changed-account"))
        var writes=0
        var first:ContrastCompletion?=null
        val store=ContrastPracticePersistence {
            writes++
            if(first==null) { first=it;ContrastSaveResult.RETRY }
            else { assertEquals(first,it);ContrastSaveResult.SAVED }
        }
        assertEquals(ContrastSaveResult.RETRY,c.finish(OWNER,store))
        wall+=10000
        assertTrue(c.isFrozen())
        assertNull(c.beginChoice(CHOICE_A))
        assertNull(c.finish("changed-account",store))
        assertEquals(ContrastSaveResult.SAVED,c.finish(OWNER,store))
        assertEquals(ContrastSaveResult.ALREADY_SAVED,c.finish(OWNER,store))
        assertEquals(2,writes)
        assertEquals(1798301101000L,JSONObject(first!!.payloadJson).getLong("finishedAt"))
    }

    @Test fun intentionalSkipAndUnknownTimeNeverInflatePlanOrAccuracy() {
        val c=controller()
        c.beginChoice(CHOICE_A)
        c.markTimingUnknown()
        assertTrue(c.choose(CHOICE_A,null))
        assertEquals(ContrastSessionSummary(0,0,0,0),c.summary())
        val p=JSONObject(c.prepareCompletion(OWNER)!!.payloadJson)
        val item=p.getJSONArray("items").getJSONObject(0)
        assertTrue(item.isNull("durationMs"))
        assertTrue(item.isNull("selectedId"))
        assertEquals(0,ContrastPracticeStatistics.summarize(p).planCount)
    }
    @Test fun sharedM5FixtureMatchesAndroidSummaryAndCopiesIssuedContentProof() {
        val root=System.getProperty("qbank.workspaceRoot")?:error("qbank.workspaceRoot is required")
        val fixture=JSONObject(java.io.File(root,"tools/contracts/study-contrast-vectors.json").readText())
        val group=ContrastCatalogCodec.decode(fixture.getJSONObject("catalog")).groups.single()
        val c=controller(group)
        val a=group.choices[0];val b=group.choices[1];val correct=group.choices[2]
        c.beginChoice(a.choiceId);assertTrue(c.choose(a.choiceId,b.correctId))
        c.beginChoice(b.choiceId);assertTrue(c.choose(b.choiceId,a.correctId))
        c.beginChoice(correct.choiceId);assertTrue(c.choose(correct.choiceId,correct.correctId))
        c.beginSelf(a.correctId);c.reveal(a.correctId);assertTrue(c.assess(a.correctId,ContrastAssessment.UNSURE))
        c.beginSelf(b.correctId);c.reveal(b.correctId);c.browse() // reveal-only
        c.beginChoice(b.choiceId);assertTrue(c.choose(b.choiceId,null))
        val expected=fixture.getJSONObject("scenario").getJSONObject("expectedV3")
        val generated=c.prepareCompletion(OWNER)!!
        val actual=ContrastPracticeStatistics.summarize(JSONObject(generated.payloadJson))
        assertEquals(expected.getInt("completed"),actual.planCount)
        assertEquals(expected.getInt("objectiveAnswered"),actual.choiceAnswered)
        assertEquals(expected.getInt("objectiveCorrect"),actual.choiceCorrect)
        assertEquals(expected.getInt("known")+expected.getInt("unsure"),actual.selfAssessed)
        val encoded=JSONObject(generated.payloadJson).getJSONArray("items")
        val originalChoice=group.choices[0].frozenSnapshot()
        assertTrue(encoded.getJSONObject(0).getJSONObject("snapshot").similar(originalChoice))
        assertEquals(group.memberProofs[a.correctId],encoded.getJSONObject(3).getJSONObject("snapshot").getString("proof"))
        val sessions=fixture.getJSONObject("scenario").getJSONArray("sessions")
        val stored=(0 until sessions.length()).map { i ->
            val row=sessions.getJSONObject(i)
            ContrastStoredSession(OWNER,row.getString("gid"),row.getJSONObject("payload").toString())
        }
        val directions=ContrastPracticeStatistics.mistakes(OWNER,listOf(group),stored)
        val expectedDirections=expected.getJSONArray("directions")
        assertEquals(expectedDirections.length(),directions.size)
        repeat(expectedDirections.length()) { i->
            val e=expectedDirections.getJSONObject(i)
            assertEquals(e.getInt("count"),directions.single { it.correctId==e.getString("correctId")&&it.selectedId==e.getString("selectedId") }.occurrences)
        }
        val historical=fixture.getJSONObject("scenario").getJSONObject("deletedSession")
        val tombstone=ContrastStoredSession(OWNER,historical.getString("gid"),historical.getJSONObject("payload").toString())
        assertTrue(ContrastPracticeStatistics.mistakes(OWNER,listOf(group),stored+listOf(tombstone)).isEmpty())
        assertNull(retryContrastCompletion("other",generated){fail("wrong owner");ContrastSaveResult.SAVED})
        assertEquals(ContrastSaveResult.SAVED,retryContrastCompletion(OWNER,generated){ assertEquals(generated,it);ContrastSaveResult.SAVED })
    }
    @Test fun largeAsciiAndChineseGroupsPreflightAndSplitWithoutLosingItems() {
        for(meaning in listOf("a".repeat(14000),"汉".repeat(5000))){
            val raw=catalog("legacy")
            val wrapper=raw.getJSONArray("groups").getJSONObject(0)
            val members=JSONArray();val proofs=JSONObject()
            repeat(80){n->
                val id="w$n"
                members.put(JSONObject().put("wordId",id).put("sourceItemId","src-$id").put("word","合成词$n")
                    .put("meaning",meaning).put("comparison","").put("collocation","").put("example",JSONObject.NULL))
                proofs.put(id,"f".repeat(64))
            }
            wrapper.getJSONObject("group").put("members",members)
            wrapper.put("memberProofs",proofs).put("questions",JSONArray())
            val group=ContrastCatalogCodec.decode(raw).groups.single()
            val first=ContrastPracticeController(OWNER,group,{1000L},{1798301101000L})
            assertTrue(first.needsSplit());assertTrue(first.estimatedGroupBytes()>1_048_576)
            var index=0
            while(index<80&&first.fitsSelf("w$index")){
                val id="w$index";first.beginSelf(id);first.reveal(id)
                assertTrue(first.assess(id,ContrastAssessment.UNSURE));index++
            }
            assertTrue(index in 1..79)
            val one=first.prepareCompletion(OWNER)!!
            assertTrue(one.payloadJson.toByteArray(Charsets.UTF_8).size<=1_048_576)
            assertEquals(one,first.prepareCompletion(OWNER))
            val second=ContrastPracticeController(OWNER,group,{1000L},{1798301101001L})
            for(i in index until 80){
                val id="w$i";assertTrue(second.fitsSelf(id));second.beginSelf(id);second.reveal(id)
                assertTrue(second.assess(id,ContrastAssessment.UNSURE))
            }
            val two=second.prepareCompletion(OWNER)!!
            assertTrue(two.payloadJson.toByteArray(Charsets.UTF_8).size<=1_048_576)
            assertEquals(80,first.summary().planCount+second.summary().planCount)
            assertNotEquals(one.gid,two.gid)
            assertEquals(JSONObject(one.payloadJson).getString("contentHash"),JSONObject(two.payloadJson).getString("contentHash"))
        }
    }
}
