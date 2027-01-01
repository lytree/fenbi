package com.lytree.qbank

import android.view.ViewGroup
import android.widget.TextView
import com.lytree.qbank.data.model.AnswerState
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.data.model.ResponseItem
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.ui.exam.StructuredAnswerView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class StructuredAnswerViewTest {
    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }

    private fun allText(root: ViewGroup): List<TextView> {
        val out = ArrayList<TextView>()
        fun visit(view: android.view.View) {
            if (view is TextView) out += view
            if (view is ViewGroup) for (i in 0 until view.childCount) visit(view.getChildAt(i))
        }
        visit(root)
        return out
    }

    private fun clickText(root: ViewGroup, text: String) {
        val view = allText(root).first { it.text?.toString() == text }
        assertTrue("$text should be clickable", view.hasOnClickListeners())
        view.performClick()
    }

    private fun clickDescription(root: ViewGroup, description: String) {
        val view = allText(root).first { it.contentDescription?.toString() == description }
        assertTrue("$description should be clickable", view.hasOnClickListeners())
        view.performClick()
    }

    @Test
    fun match_touch_path_assigns_reassigns_clears_and_emits_map() {
        val spec = ResponseSpec(
            kind = "match", expectedCount = 2,
            lefts = listOf(ResponseItem("l1", "左一"), ResponseItem("l2", "左二")),
            rights = listOf(ResponseItem("r1", "右一"), ResponseItem("r2", "右二"))
        )
        val q = Question(id = 31, type = QuestionType.MATCH, stem = "配对", answer = "l1=r1;l2=r2", responseJson = spec.toJson().toString())
        val view = StructuredAnswerView(context)
        var payload: Any? = null
        var summary = ""
        view.onCommit = { p, s -> payload = p; summary = s }
        view.bind(q, null, "", readOnly = false)

        clickText(view, "点此选择，再点右侧答案") // l1
        clickText(view, "右二")
        assertEquals(mapOf("l1" to "r2"), payload)
        assertEquals("l1=r2", summary)

        // 选中左二后可直接把右二从左一改配给左二。
        clickDescription(view, "左二 的配对选择，点此选择，再点右侧答案")
        clickText(view, "右二")
        assertEquals(mapOf("l2" to "r2"), payload)

        clickText(view, "撤销")
        assertEquals(mapOf("l1" to "r2"), payload)
        clickText(view, "全部清除")
        assertEquals(emptyMap<String, String>(), payload)
    }

    @Test
    fun order_touch_path_appends_moves_removes_and_restores_from_state() {
        val spec = ResponseSpec(
            kind = "order", expectedCount = 3,
            fragments = listOf(ResponseItem("f1", "甲"), ResponseItem("f2", "乙"), ResponseItem("f3", "丙"))
        )
        val q = Question(id = 32, type = QuestionType.ORDER, stem = "排序", answer = "f1,f2,f3", responseJson = spec.toJson().toString())
        val view = StructuredAnswerView(context)
        var payload: Any? = null
        view.onCommit = { p, _ -> payload = p }
        view.bind(q, AnswerState.order(32, listOf("f1", "f2")), "f1,f2", readOnly = false)

        clickDescription(view, "上移第 2 项 乙") // f2 上移
        assertEquals(listOf("f2", "f1"), payload)
        clickDescription(view, "移除第 1 项 乙")
        assertEquals(listOf("f1"), payload)
        clickText(view, "撤销")
        assertEquals(listOf("f2", "f1"), payload)

        // 回收/重绑到另一题再回来，不保留旧 View 或旧片段。
        view.bind(q.copy(id = 33, responseJson = spec.copy(expectedCount = 2, fragments = listOf(ResponseItem("x", "另一"), ResponseItem("y", "再一"))).toJson().toString()), null, "", false)
        assertTrue(allText(view).any { it.text?.toString() == "＋ 另一" })
    }

    @Test
    fun default_order_candidates_are_not_answers_until_explicit_selection() {
        val q = Question(id = 35, type = QuestionType.ORDER, stem = "排序", answer = "a,b",
            responseJson = ResponseSpec(kind = "order", fragments = listOf(ResponseItem("a", "A"), ResponseItem("b", "B"))).toJson().toString())
        val view = StructuredAnswerView(context)
        var commits = 0
        var summary = ""
        view.onCommit = { _, s -> commits++; summary = s }
        view.bind(q, null, "", false)
        assertEquals(0, commits)
        val unanswered = com.lytree.qbank.engine.Judge.judge(q, summary)
        assertEquals(0.0, unanswered.earned, 0.0)
        assertEquals(0, com.lytree.qbank.engine.Judge.summarize(listOf(unanswered)).answered)
        clickText(view, "＋ A")
        clickText(view, "＋ B")
        assertEquals(2, commits)
        assertEquals("a,b", summary)
        assertTrue(com.lytree.qbank.engine.Judge.judge(q, summary).correct)
    }

    @Test
    fun read_only_has_no_edit_actions() {
        val q = Question(
            id = 34, type = QuestionType.ORDER, stem = "只读", answer = "a,b",
            responseJson = ResponseSpec(kind = "order", fragments = listOf(ResponseItem("a", "A"), ResponseItem("b", "B"))).toJson().toString()
        )
        val view = StructuredAnswerView(context)
        view.bind(q, AnswerState.order(34, listOf("a", "b")), "a,b", true)
        assertTrue(allText(view).none { it.text?.toString() in setOf("上移", "下移", "移除", "撤销", "全部清除") })
    }

    @Test fun old_order_without_reliable_bank_uses_only_user_text(){
        val q=Question(id=36,type=QuestionType.ORDER,answer="secret2,secret1",stem="Legacy order")
        val view=StructuredAnswerView(context)
        var commits=0;var got:Any?=null
        view.onCommit={p,_->commits++;got=p}
        view.bind(q,null,"",false)
        assertEquals(0,commits)
        assertTrue(allText(view).none{it.text.toString().contains("secret")})
        val field=allText(view).filterIsInstance<android.widget.EditText>().single()
        assertEquals("",field.text.toString());field.setText("my2,my1")
        assertEquals("my2,my1",got)
        view.bind(q,AnswerState.text(36,"my2,my1",AnswerState.KIND_ORDER),"my2,my1",false)
        assertEquals("my2,my1",allText(view).filterIsInstance<android.widget.EditText>().single().text.toString())
        view.bind(q,AnswerState.order(36,listOf("old2","old1")),"old2,old1",true)
        assertTrue(allText(view).none{it is android.widget.EditText||it.text.toString().contains("secret")})
        assertTrue(allText(view).any{it.text.toString()=="old2,old1"})
    }
}
