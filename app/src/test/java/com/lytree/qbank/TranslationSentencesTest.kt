package com.lytree.qbank
import android.widget.EditText
import com.lytree.qbank.data.model.*
import com.lytree.qbank.ui.exam.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class TranslationSentencesTest {
    private val ctx=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
    private fun question()=Question(id=1,gid="translation-q",type=QuestionType.SUBJECTIVE,stem="Translate both sentences.",material="First sentence.\nSecond sentence.",answer="Don't infer answers",responseJson="""{"version":1,"kind":"longText","taskKind":"translation","countUnit":"words","translationSentences":[{"id":"s1","text":"First sentence."},{"id":"s2","text":"Second sentence."}]}""")
    @Test fun strictFrameAndRawLegacy(){val q=question();val items=TranslationSentences.source(q)!!;val value="  second row\n【句:s1|2】\n😀  ";val text=TranslationSentences.answer(items,mapOf("s2" to value));assertEquals(text.trim(),text);assertEquals(mapOf("s2" to value),TranslationSentences.draft(items,text));assertEquals("第 1 句：未作答\n第 2 句：$value",TranslationSentences.readable(q,text));assertNull(TranslationSentences.draft(items,"【句:s2】old text"));assertNull(TranslationSentences.draft(items.reversed(),text));assertNull(TranslationSentences.readable(q.copy(material="Changed"),text));assertEquals("",TranslationSentences.answer(items,mapOf("s2" to " ")))
        val spec=ResponseSpec.fromJson(q.responseJson)!!;assertEquals(items.map{it.id},spec.translationSentences.map{it.id});assertEquals(items,TranslationSentences.source(q.copy(responseJson=spec.toJson().toString())))
    }
    @Test fun fieldsRestoreAndLock(){val q=question();val items=TranslationSentences.source(q)!!;var saved="";var locked=false;fun create(initial:String):TranslationSentenceView { return TranslationSentenceView(ctx,items,TranslationSentences.draft(items,initial)!!,LongTextRules.forQuestion(q),false,1f,false,{locked}){saved=it} }
        val view=create("");val second=view.getChildAt(3) as EditText;second.setText("two words");val first=view.getChildAt(1) as EditText;assertEquals("",first.text.toString());assertEquals(mapOf("s2" to "two words"),TranslationSentences.draft(items,saved));val restored=create(saved);assertEquals("two words",(restored.getChildAt(3) as EditText).text.toString());(restored.getChildAt(1) as EditText).setText("one");assertEquals(mapOf("s1" to "one","s2" to "two words"),TranslationSentences.draft(items,saved));locked=true;val before=saved;(restored.getChildAt(3) as EditText).setText("changed");assertEquals(before,saved)}
}
