package com.lytree.qbank
import com.lytree.qbank.data.ai.PrivateMixedPracticeRules as R
import com.lytree.qbank.data.ai.PrivatePaperPracticeClient
import com.lytree.qbank.data.model.*
import org.junit.Assert.*
import org.junit.Test

class PrivateMixedPracticeRulesTest{
    private val cap=PrivatePaperPracticeClient.Capability(40,1000,40000,2,setOf("subjective","single","multi","judge","truefalse"))
    private fun q(type:QuestionType)=Question(gid=type.code,score=2.0,type=type,options=listOf(Option("A","甲"),Option("B","乙"),Option("C","丙")))
    @Test fun mixedRequiresExactSupportedCapabilityAndLocalGate(){
        val mixed=listOf(q(QuestionType.SUBJECTIVE),q(QuestionType.SINGLE),q(QuestionType.MULTI),q(QuestionType.TRUE_FALSE))
        assertTrue(R.supports(mixed,cap,true));assertFalse(R.supports(mixed,cap,false))
        assertFalse(R.supports(mixed,cap.copy(snapshotVersion=0),true))
        assertFalse(R.supports(mixed,cap.copy(snapshotTypes=setOf("subjective")),true))
        assertFalse(R.supports(mixed+q(QuestionType.FILL),cap,true))
        assertFalse(R.supports(mixed.drop(1),cap,true))
        assertTrue(R.supports(mixed.take(1),cap.copy(snapshotVersion=0),false))
    }
    @Test fun selectionsFollowFrozenOptionOrderAndCanClear(){
        val multi=q(QuestionType.MULTI)
        assertEquals("A,C",R.next(multi,"C","A"));assertEquals("A",R.next(multi,"A,C","C"))
        assertFalse(R.answerValid(multi,"C,A"));assertFalse(R.answerValid(multi,"A,A"));assertFalse(R.answerValid(multi,"Z"))
        assertEquals("",R.next(q(QuestionType.SINGLE),"B","B"));assertFalse(R.answerValid(q(QuestionType.SINGLE),"A,B"))
        assertEquals("T",R.next(q(QuestionType.TRUE_FALSE),"F","T"))
        assertFalse(R.answerValid(q(QuestionType.TRUE_FALSE),"A"))
    }
}