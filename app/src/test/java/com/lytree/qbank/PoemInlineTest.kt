package com.lytree.qbank

import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import com.lytree.qbank.data.model.*
import com.lytree.qbank.ui.exam.PoemInlineView
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class PoemInlineTest {
    private val stem="[1]，明月松间照。\n[2]，但闻人语响。"
    private val ids=listOf("p1","p2")
    private fun q():Question{
        val hash=PoemInlineSpec.fingerprint(stem,ids)
        val spec=JSONObject("""{"version":1,"kind":"blanks","expectedCount":2,"blankIds":["p1","p2"],"poemInline":{"version":1,"source":"stem","fingerprint":"$hash"}}""")
        return Question(type=QuestionType.FILL,stem=stem,responseJson=spec.toString(),answer="清泉石上流||空山不见人")
    }
    @Test fun exactFrozenMaskedProjectionAndModelRoundtrip(){
        val question=q();val projection=PoemInlineSpec.project(question)!!
        assertEquals(listOf("","，明月松间照。\n","，但闻人语响。"),projection.chunks)
        assertNull(PoemInlineSpec.project(question.copy(stem=stem+"改")))
        assertNull(PoemInlineSpec.project(question.copy(material="shared")))
        assertNotNull(PoemInlineSpec.project(question.copy(responseJson=ResponseSpec.fromJson(question.responseJson)!!.toJson().toString())))
        assertNull(PoemInlineSpec.project(question.copy(responseJson="")))
    }
    @Test fun nativeEditableFieldsWrapAndKeepSecondOnly(){
        val c=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
        val changes=mutableListOf<List<String>>()
        val view=PoemInlineView(c,PoemInlineSpec.project(q())!!,listOf("","空山不见人"),false,1f,{false}){changes+=it}
        fun fields(v:View):List<EditText> = when(v){is EditText->listOf(v);is ViewGroup->(0 until v.childCount).flatMap{fields(v.getChildAt(it))};else->emptyList()}
        val inputs=fields(view);assertEquals(2,inputs.size);assertEquals("空山不见人",inputs[1].text.toString())
        view.measure(View.MeasureSpec.makeMeasureSpec(320,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED))
        view.layout(0,0,320,view.measuredHeight)
        assertTrue(inputs.all{it.right<=320&&it.width>0})
        inputs[0].setText("清泉石上流");assertEquals(listOf("清泉石上流","空山不见人"),changes.last())
    }
}
