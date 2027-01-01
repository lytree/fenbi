package com.lytree.qbank

import android.app.Activity
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.view.LayoutInflater
import android.view.View
import android.widget.TextView
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.ui.exam.QuestionCardBinder
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowDialog
import java.security.MessageDigest

@RunWith(RobolectricTestRunner::class)
class MaterialEvidenceReviewTest {
    @Test fun onlySnapshotRecordReviewShowsExactMarkAndRebindClearsIt(){
        val controller=Robolectric.buildActivity(Activity::class.java).setup()
        val context=controller.get().apply{setTheme(R.style.Theme_QBank)}
        val b=ItemQuestionPageBinding.inflate(LayoutInflater.from(context))
        val material="首段。重复。\n中段。\n末段。重复。"
        val at=material.lastIndexOf("重复")
        val digest=MessageDigest.getInstance("SHA-256").digest(material.toByteArray(Charsets.UTF_8)).joinToString(""){"%02x".format(it.toInt() and 255)}
        val grading=JSONObject().put("materialEvidence",JSONObject().put("version",1).put("state","linked")
            .put("materialSha256",digest).put("start",at).put("end",at+3).put("quote",material.substring(at,at+3))).toString()
        val q=Question(id=9,type=QuestionType.SUBJECTIVE,stem="阅读",material=material,score=5.0,gradingJson=grading)
        fun bind(question:Question,history:Boolean,snapshot:Boolean,reveal:Boolean=true){
            QuestionCardBinder.bind(b=b,position=0,q=question,answers=mutableMapOf(9L to "回答"),marked=emptySet(),favorites=emptySet(),
                revealAnswers=reveal,policy=Policy.DEFAULT,fontScale=1f,
                cb=QuestionCardBinder.Callbacks(onMarkToggle={},onFavoriteToggle={},onInkClicked={},onNoteClicked={},onAnswerChanged={}),
                readOnly=history,notes=if(history)emptyMap() else null,savedResult=if(history)AnswerResult(question,"回答",0.0,5.0,false,false,pendingReview=true) else null,
                snapshotCompatible=snapshot)
        }
        try {
            bind(q,false,true)
            assertEquals(View.GONE,b.answerBlock.btnMaterialEvidence.visibility)
            bind(q,true,true)
            assertEquals(View.VISIBLE,b.answerBlock.btnMaterialEvidence.visibility)
            assertTrue(b.answerBlock.btnMaterialEvidence.performClick())
            val dialog=ShadowDialog.getLatestDialog()
            val text=dialog.findViewById<TextView>(R.id.tvBody).text as Spanned
            val mark=text.getSpans(0,text.length,BackgroundColorSpan::class.java).single()
            assertEquals(at,text.getSpanStart(mark))
            assertEquals(at+3,text.getSpanEnd(mark))
            dialog.dismiss()
            bind(q.copy(material=material+"改"),true,true)
            assertEquals(View.GONE,b.answerBlock.btnMaterialEvidence.visibility)
            assertFalse(b.answerBlock.btnMaterialEvidence.hasOnClickListeners())
            bind(q,true,false)
            assertEquals(View.GONE,b.answerBlock.btnMaterialEvidence.visibility)
            bind(q,false,true,reveal=false)
            assertEquals(View.GONE,b.answerBlock.root.visibility)
            assertFalse(b.answerBlock.btnMaterialEvidence.hasOnClickListeners())
        } finally{controller.pause().stop().destroy()}
    }
}

