package com.lytree.qbank
import android.widget.LinearLayout
import android.widget.TextView
import com.lytree.qbank.data.model.*
import com.lytree.qbank.ui.exam.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class ClozeChoiceViewTest {
 private val ctx=RuntimeEnvironment.getApplication().apply{setTheme(R.style.Theme_QBank)}
 private fun q()=Question(id=1,type=QuestionType.FILL,stem="Choose",material="The library [1] at nine. May [2] there.",answer="opens||reads",responseJson="""{"version":1,"kind":"blanks","cloze":true,"expectedCount":2,"blankIds":["b1","b2"],"clozeChoices":[{"blankId":"b1","options":[{"id":"a","text":"opens"},{"id":"b","text":"closes"}]},{"blankId":"b2","options":[{"id":"a","text":"reads"},{"id":"b","text":"runs"}]}]}""")
 @Test fun authoredOnlyAndRoundTrip(){val q=q();val p=ClozePassage.project(q)!!;assertEquals(2,p.rows.size);assertEquals(listOf("The library "," at nine. May "," there."),p.chunks);assertNull(ClozePassage.project(q.copy(material="[2] [1]")));assertNull(ClozePassage.project(q.copy(stem="[1] [2]")));assertNull(ClozePassage.project(q.copy(responseJson="""{"cloze":true,"expectedCount":2}""")));assertFalse(ClozePassage.compatible(p,listOf("old typed","")));val spec=ResponseSpec.fromJson(q.responseJson)!!;assertEquals(p,ClozePassage.project(q.copy(responseJson=spec.toJson().toString())));assertTrue(ClozePassage.isMarked(q.copy(type=QuestionType.SINGLE)));assertFalse(ClozePassage.isMarked(q.copy(responseJson="""{"cloze":"true"}""")))}
 @Test fun independentExplicitSelectionRestoreClearAndLock(){val p=ClozePassage.project(q())!!;var values=listOf("","");var locked=false;fun create():ClozeChoiceView{return ClozeChoiceView(ctx,p,values,false,1f,{locked}){values=it}}
 val v=create();val opts=v.getChildAt(2) as LinearLayout;val nav=v.getChildAt(3) as LinearLayout;(nav.getChildAt(2) as TextView).performClick();opts.getChildAt(1).performClick();assertEquals(listOf("","runs"),values);(nav.getChildAt(0) as TextView).performClick();opts.getChildAt(0).performClick();assertEquals(listOf("opens","runs"),values);val restored=create();assertTrue((restored.getChildAt(0) as TextView).text.contains("runs"));val restoredNav=restored.getChildAt(3) as LinearLayout;(restoredNav.getChildAt(2) as TextView).performClick();(restored.getChildAt(2) as LinearLayout).getChildAt(0).performClick();assertEquals(listOf("opens","reads"),values);(restoredNav.getChildAt(1) as TextView).performClick();assertEquals(listOf("opens",""),values);locked=true;(restored.getChildAt(2) as LinearLayout).getChildAt(1).performClick();assertEquals(listOf("opens",""),values)}
}
