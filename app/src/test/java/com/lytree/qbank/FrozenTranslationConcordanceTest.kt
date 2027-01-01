package com.lytree.qbank

import android.view.LayoutInflater
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.*
import com.lytree.qbank.databinding.ViewFbAnswerBlockBinding
import com.lytree.qbank.ui.exam.AnswerBlock
import com.lytree.qbank.ui.exam.TranslationSentences
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class FrozenTranslationConcordanceTest {
    private val spec="""{"version":1,"kind":"longText","taskKind":"translation","translationSentences":[{"id":"s1","text":"学而时习之"},{"id":"s2","text":"不亦说乎"}]}"""
    private val material="学而时习之\n不亦说乎"
    @Test fun actualFrozenTranslationShowsOnlyOriginalAndRealLearnerFrame() {
        val ctx=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
        QBankDb(ctx).use { helper ->
            val db=helper.writableDatabase
            db.execSQL("INSERT INTO papers(id,name,profile,source_kind) VALUES(1,'文言合成卷','CHINESE','mock')")
            db.execSQL("INSERT INTO questions(id,type,stem,material,answer,score,response_json) VALUES(?,?,?,?,?,?,?)",arrayOf<Any>(21L,"subjective","文言翻译",material,"参考译文不得作为考生译文",2.0,spec))
            val rid=helper.createSession(1,"translation-concordance","exam","paper",items=listOf(SessionItemSpec(21)))
            val q=helper.sessionQuestions(rid).single();val source=TranslationSentences.source(q)!!
            val answer=TranslationSentences.answer(source,mapOf("s2" to "不是很愉快吗\n  原样保留  "))
            helper.finalizeSession(rid,ExamRecord(paperId=1,name="文言合成",startedAt=1000,submittedAt=2000,status="done"),listOf(AnswerResult(q,answer,0.0,2.0,false,false,pendingReview=true)))
            db.execSQL("UPDATE questions SET material=? WHERE id=21",arrayOf("学而时习之\n已改原文"))
            val r=helper.getRecord(rid)!!.results.single();assertTrue(r.verifiedFrozenQuestion)
            assertEquals(answer,r.userAnswer);assertEquals(0.0,r.earned,0.0);assertTrue(r.pendingReview)
            val binding=ViewFbAnswerBlockBinding.inflate(LayoutInflater.from(ctx))
            AnswerBlock.bind(binding,r.question,r.userAnswer,savedResult=r)
            val visible=binding.summary.tvMineValue.text.toString()
            assertTrue(visible.contains("原文：学而时习之\n译文：未作答"));assertTrue(visible.contains("原文：不亦说乎\n译文：不是很愉快吗\n  原样保留  "))
            assertFalse(visible.contains("参考译文"));assertFalse(visible.contains("已改原文"))
            val fallback=helper.getRecord(rid,false)!!.results.single();assertFalse(fallback.verifiedFrozenQuestion)
            AnswerBlock.bind(binding,fallback.question,fallback.userAnswer,savedResult=fallback)
            assertFalse(binding.summary.tvMineValue.text.toString().contains("原文：不亦说乎"))
            assertNull(TranslationSentences.concordance(fallback.question,answer));assertNull(TranslationSentences.concordance(q,"普通旧译文"))
            val old=helper.getRecord(rid)!!.results.single();assertEquals(answer,old.userAnswer);assertEquals(0.0,old.earned,0.0)
        }
    }
}