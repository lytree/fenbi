package com.lytree.qbank
import android.view.ViewGroup
import android.widget.TextView
import com.lytree.qbank.data.model.*
import com.lytree.qbank.engine.*
import com.lytree.qbank.ui.exam.StructuredAnswerView
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class SevenGapDraftTest{
 private val context=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
 private fun q()=Question(id=10,gid="synthetic-b10",type=QuestionType.MATCH,stem="five gaps",material="One [1]\nTwo [2]\nThree [3]\nFour [4]\nFive [5]",answer="g1=r3;g2=r4;g3=r2;g4=r5;g5=r1",responseJson=ResponseSpec(kind="match",expectedCount=5,lefts=(1..5).map{ResponseItem("g"+it,"Gap "+it)},rights=(1..7).map{ResponseItem("r"+it,"Option "+it)}).toJson().toString())
 private fun all(root:ViewGroup):List<TextView>{val result=mutableListOf<TextView>();fun visit(v:android.view.View){if(v is TextView)result.add(v);if(v is ViewGroup)for(i in 0 until v.childCount)visit(v.getChildAt(i))};visit(root);return result}
 private fun desc(v:ViewGroup,text:String)=all(v).first{it.contentDescription?.toString()==text}
 @Test fun nativeUiKeepsExclusionsSeparateAndShowsOwnership(){
  val question=q();val p=SevenGapProjection.from(question)!!;val v=StructuredAnswerView(context);var answer:Any?=null;var changes=0;var scratch=SevenGapScratch.empty(p)
  v.onCommit={a,_->answer=a;changes++};v.onGapScratch={scratch=it};v.bind(question,null,"",false,scratch)
  assertTrue(desc(v,"阅读材料").text.toString().contains("One [1]"));desc(v,"排除 r7").performClick();assertEquals(0,changes);assertEquals(setOf("r7"),scratch.excluded["g1"]);assertFalse(desc(v,"选择 r7").isEnabled)
  desc(v,"选择第 2 空").performClick();assertTrue(desc(v,"阅读材料").text.toString().contains("Two [2]"));assertTrue(desc(v,"选择 r7").isEnabled);desc(v,"选择 r3").performClick();assertEquals(mapOf("g2" to "r3"),answer)
  desc(v,"选择第 1 空").performClick();assertTrue(all(v).any{it.text.toString()=="已用于 第 2 空"});assertTrue(desc(v,"恢复 r7").isEnabled);desc(v,"解除 第 2 空 的 r3").performClick();assertEquals(emptyMap<String,String>(),answer)
  desc(v,"选择 r3").performClick();assertEquals(mapOf("g1" to "r3"),answer);all(v).first{it.text.toString()=="全文"}.performClick();assertTrue(desc(v,"阅读材料").text.toString().contains("Five [5]"))
  v.bind(question,AnswerState.match(10,mapOf("g1" to "r3")),"g1=r3",false,scratch);assertTrue(desc(v,"恢复 r7").isEnabled)
 }
 @Test fun localStoreNeverReusesAnotherSessionQuestionOrFingerprint(){
  val question=q();val p=SevenGapProjection.from(question)!!;val store=SevenGapScratchStore(context,"session-fixture-1",113)
  val value=SevenGapScratch.empty(p).copy(gap="g3",excluded=mapOf("g1" to setOf("r7")))
  store.save(question,p,value);assertEquals(value.verified(p),store.load(question,p))
  assertNull(SevenGapScratchStore(context,"session-fixture-2",113).load(question,p));assertNull(SevenGapScratchStore(context,"session-fixture-1",114).load(question,p));assertNull(store.load(question.copy(gid="different"),p))
  val other=SevenGapProjection.from(question.copy(stem="changed"))!!;assertNull(store.load(question,other));store.clear();assertNull(store.load(question,p))
  assertNull(SevenGapProjection.from(question.copy(material="One [1]")))
 }
}
