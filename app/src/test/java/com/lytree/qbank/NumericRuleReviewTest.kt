package com.lytree.qbank

import android.view.LayoutInflater
import android.view.View
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.*
import com.lytree.qbank.databinding.ViewFbAnswerBlockBinding
import com.lytree.qbank.ui.exam.AnswerBlock
import com.lytree.qbank.ui.exam.NumericRuleReview
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class NumericRuleReviewTest {
    private val spec="""{"kind":"number","number":{"toleranceAbs":0.1,"toleranceRel":0.02,"toleranceMode":"abs_and_rel","unit":"cm","unitRequired":true,"unitAliases":{"厘米":"cm"}}}"""
    private fun q(raw:String=spec)=Question(id=21,type=QuestionType.FILL,answer="12 cm",responseJson=raw)

    @Test fun onlyExplicitFrozenValidFields() {
        val text=NumericRuleReview.describe(q(),true)!!
        assertTrue(text.contains("绝对容差 0.1"));assertTrue(text.contains("相对容差（比例） 0.02"))
        assertTrue(text.contains("绝对与相对容差均满足"));assertTrue(text.contains("单位必填"));assertTrue(text.contains("厘米=cm"))
        assertNull(NumericRuleReview.describe(q(),false))
        assertNull(NumericRuleReview.describe(q().copy(type=QuestionType.SUBJECTIVE),true))
        assertTrue(NumericRuleReview.describe(q("""{"kind":"number","unit":"cm","unitRequired":false}"""),true)!!.contains("单位可省略"))
        val only=NumericRuleReview.describe(q("""{"kind":"number","number":{"toleranceAbs":0}}"""),true)!!
        assertTrue(only.contains("绝对容差 0"));assertFalse(only.contains("容差模式"));assertFalse(only.contains("单位"))
        for(raw in listOf("""{"kind":"number"}""","""{"kind":"number","number":{"toleranceRel":"0.1"}}""",
            """{"kind":"number","number":{"unitRequired":true}}""","""{"kind":"number","number":{"toleranceMode":"unknown"}}""",
            """{"kind":"number","number":{"unitAliases":{"cm":3}}}""","""{"kind":"number","number":{},"unit":"cm"}"""))
            assertNull(NumericRuleReview.describe(q(raw),true))
    }

    @Test fun actualFrozenRecordAndAnswerBlockNeverUseCurrentFallbackOrRegrade() {
        val ctx=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
        QBankDb(ctx).use { helper ->
            val db=helper.writableDatabase
            db.execSQL("INSERT INTO papers(id,name,profile,source_kind) VALUES(1,'数值合成卷','MATH','mock')")
            db.execSQL("INSERT INTO questions(id,type,stem,answer,score,response_json) VALUES(?,?,?,?,?,?)",arrayOf<Any>(21L,"fill","合成数值题","12 cm",2.0,spec))
            val rid=helper.createSession(1,"numeric-frozen-test","exam","paper",items=listOf(SessionItemSpec(21)))
            val original=helper.sessionQuestions(rid).single()
            assertNull(helper.getRecord(rid)?.results?.firstOrNull())
            val result=AnswerResult(original,"11.98 cm",0.0,2.0,false,false)
            helper.finalizeSession(rid,ExamRecord(paperId=1,name="数值合成",startedAt=1000,submittedAt=2000,status="done"),listOf(result))
            val changed="""{"kind":"number","number":{"toleranceAbs":0.9,"unit":"kg","unitRequired":false}}"""
            db.execSQL("UPDATE questions SET response_json=? WHERE id=21",arrayOf(changed))
            val frozen=helper.getRecord(rid)!!.results.single()
            assertTrue(frozen.verifiedFrozenQuestion);assertEquals(spec,frozen.question.responseJson)
            assertEquals(0.0,frozen.earned,0.0);assertFalse(frozen.correct);assertEquals("11.98 cm",frozen.userAnswer)
            val binding=ViewFbAnswerBlockBinding.inflate(LayoutInflater.from(ctx))
            AnswerBlock.bind(binding,frozen.question,frozen.userAnswer,savedResult=frozen)
            assertEquals(View.VISIBLE,binding.tvNumericReview.visibility)
            assertTrue(binding.tvNumericReview.text.contains("绝对容差 0.1"));assertFalse(binding.tvNumericReview.text.contains("0.9"))
            val fallback=helper.getRecord(rid,false)!!.results.single()
            assertFalse(fallback.verifiedFrozenQuestion);assertEquals(changed,fallback.question.responseJson)
            AnswerBlock.bind(binding,fallback.question,fallback.userAnswer,savedResult=fallback)
            assertEquals(View.GONE,binding.tvNumericReview.visibility);assertEquals("",binding.tvNumericReview.text.toString())
            db.execSQL("UPDATE records SET source_key='private-paper' WHERE id=?",arrayOf(rid))
            assertFalse(helper.getRecord(rid)!!.results.single().verifiedFrozenQuestion)
            db.execSQL("UPDATE records SET source_key='',server_rev=1 WHERE id=?",arrayOf(rid))
            val ambiguous=helper.getRecord(rid)!!.results.single()
            assertFalse(ambiguous.verifiedFrozenQuestion);assertEquals(0.0,ambiguous.earned,0.0)
            assertEquals("11.98 cm",ambiguous.userAnswer)
        }
    }
}