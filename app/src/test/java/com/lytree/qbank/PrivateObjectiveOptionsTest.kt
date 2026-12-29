package com.lytree.qbank

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.widget.LinearLayout
import com.lytree.qbank.data.ai.PrivateMixedPracticeRules
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.databinding.ItemOptionBinding
import com.lytree.qbank.ui.paper.PrivateObjectiveOptions
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class PrivateObjectiveOptionsTest {
    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
    private fun question(type: QuestionType) = Question(
        type = type, options = listOf(Option("A", "甲"), Option("B", "乙"), Option("C", "丙"))
    )
    private fun rows(parent: LinearLayout) =
        (0 until parent.childCount).map { parent.getChildAt(it).tag as ItemOptionBinding }

    private fun background(item: ItemOptionBinding) =
        ((item.root.background as RippleDrawable).getDrawable(0) as GradientDrawable).color!!.defaultColor

    @Test fun privateSingleRowsShareGeometryAndCircleOnlyState() {
        val parent = LinearLayout(context)
        val q = question(QuestionType.SINGLE)
        var answer = ""
        fun render() = PrivateObjectiveOptions.render(parent, q, answer, true, false) {
            answer = PrivateMixedPracticeRules.next(q,answer,it)
        }
        render()
        var items = rows(parent)
        assertEquals(listOf("A","B","C"),items.map{it.tvKey.tag})
        assertTrue(items.all{background(it)==Color.TRANSPARENT})
        assertTrue(items.all{it.root.minimumHeight >= 48 * context.resources.displayMetrics.density})
        assertEquals(context.resources.getDimensionPixelSize(R.dimen.fb_option_circle),items[0].tvKey.layoutParams.width)
        assertTrue(items[1].root.performClick())
        assertEquals("B",answer)
        render(); items=rows(parent)
        assertTrue(items[1].root.isSelected)
        assertEquals("已选",androidx.core.view.ViewCompat.getStateDescription(items[1].root))
        assertEquals(context.getColor(R.color.fb_primary),(items[1].tvKey.background as GradientDrawable).color!!.defaultColor)
        assertTrue(items.all{background(it)==Color.TRANSPARENT})
        assertEquals(items[0].tvText.currentTextColor,items[1].tvText.currentTextColor)
        items[1].root.performClick(); assertEquals("",answer)
    }

    @Test @Config(qualifiers = "sw600dp-night")
    fun multiAndJudgeKeepFrozenKeysInDarkAndDisabledModes() {
        val parent = LinearLayout(context)
        var answer = "A"
        val q=question(QuestionType.MULTI)
        PrivateObjectiveOptions.render(parent,q,answer,true,true){answer=PrivateMixedPracticeRules.next(q,answer,it)}
        var items=rows(parent)
        assertEquals(GradientDrawable.RECTANGLE,(items[0].tvKey.background as GradientDrawable).shape)
        assertEquals(context.getColor(R.color.fb_night_primary),(items[0].tvKey.background as GradientDrawable).color!!.defaultColor)
        assertTrue(items.all{background(it)==Color.TRANSPARENT})
        items[2].root.performClick();assertEquals("A,C",answer)
        PrivateObjectiveOptions.render(parent,q,answer,false,true){fail("disabled row must not submit")}
        items=rows(parent)
        assertTrue(items.all{!it.root.isEnabled&&!it.root.isClickable})
        assertTrue(items[0].root.isSelected&&items[2].root.isSelected)
        answer=""
        val judge=question(QuestionType.TRUE_FALSE)
        PrivateObjectiveOptions.render(parent,judge,answer,true,true){answer=PrivateMixedPracticeRules.next(judge,answer,it)}
        items=rows(parent)
        assertEquals(listOf("T","F"),items.map{it.tvKey.tag})
        assertEquals(GradientDrawable.OVAL,(items[0].tvKey.background as GradientDrawable).shape)
        items[1].root.performClick();assertEquals("F",answer)
    }
}
