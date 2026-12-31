package com.lytree.qbank

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.LayoutInflater
import android.view.View
import android.widget.LinearLayout
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.AnswerResult
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.databinding.ActivityExamBinding
import com.lytree.qbank.databinding.ItemOptionBinding
import com.lytree.qbank.databinding.ItemGroupPagerPageBinding
import com.lytree.qbank.databinding.ItemQuestionPageBinding
import com.lytree.qbank.engine.Policy
import com.lytree.qbank.ui.exam.QuestionCardBinder
import com.lytree.qbank.ui.exam.configurePracticeInk
import com.lytree.qbank.ui.exam.renderPracticeHeader
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class PracticeLayoutTest {
    private val context = RuntimeEnvironment.getApplication().apply { setTheme(R.style.Theme_QBank) }
    private val inflater = LayoutInflater.from(context)

    @Test @Config(qualifiers = "land")
    fun headerAndInkActions() {
        val b = ActivityExamBinding.inflate(inflater)
        fun visible(row: LinearLayout) = (0 until row.childCount).map { row.getChildAt(it) }
            .filter { it.visibility == View.VISIBLE }
        b.renderPracticeHeader(true, false, false, false)
        assertEquals(listOf(b.btnSubmitTop, b.btnCard, b.btnMore), visible(b.topActions))
        assertEquals(View.GONE, b.examInfo.visibility)
        b.renderPracticeHeader(false, true, false, false)
        assertEquals(listOf(b.btnMarkTop, b.btnFavoriteTop, b.btnExamInk, b.btnCard, b.btnMore), visible(b.topActions))
        assertEquals(View.VISIBLE, b.examInfo.visibility)
        b.renderPracticeHeader(false, false, false, false)
        assertEquals(listOf(b.btnCard, b.btnMore), visible(b.topActions))
        b.configurePracticeInk()
        with(b.inkBar) {
            assertEquals(listOf(btnInkClose, btnInkPen, btnInkEraser, btnInkUndo, btnInkRedo, btnInkClear),
                visible(inkBarContent))
        }
    }

    private fun card(list: Boolean, reviewAnswer: String? = null, wideSplitReview: Boolean = false, existing: ItemQuestionPageBinding? = null): ItemQuestionPageBinding {
        val b = existing ?: ItemQuestionPageBinding.inflate(inflater, LinearLayout(context), false)
        val question = Question(id = 42, stem = "选择", answer = "A",
            options = listOf(Option("A", "甲"), Option("B", "乙")))
        val review = reviewAnswer != null
        QuestionCardBinder.bind(
            b = b, position = 0, q = question,
            answers = mutableMapOf(42L to reviewAnswer.orEmpty()), marked = emptySet(), favorites = emptySet(),
            revealAnswers = review, policy = Policy.DEFAULT, fontScale = 1f,
            readOnly = review, notes = if (review) emptyMap() else null,
            showInk = true, showMarkFavorite = true,
            savedResult = reviewAnswer?.let {
                AnswerResult(question = question, userAnswer = it, correct = it == "A",
                    earned = if (it == "A") 1.0 else 0.0, full = 1.0, partial = false)
            },
            practiceList = list, practice = true, showQuestionMark = list, showQuestionPen = list,
            wideSplitReview = wideSplitReview,
            cb = QuestionCardBinder.Callbacks(onMarkToggle = {}, onFavoriteToggle = {},
                onInkClicked = {}, onNoteClicked = {}, onAnswerChanged = {})
        )
        return b
    }

    @Test @Config(qualifiers = "sw720dp-land")
    fun splitReviewResultAndNoteUseWiderSymmetricBoundsAndResetWhenRebound() {
        val width = 680
        fun measure(b: ItemQuestionPageBinding) {
            b.root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
            b.root.layout(0, 0, b.root.measuredWidth, b.root.measuredHeight)
        }
        val b = card(false, "B")
        measure(b)
        val ordinary = b.answerBlock.root.width
        val options = b.optionsBox.width
        val noteOrdinary = b.noteCard.width
        card(false, "B", wideSplitReview = true, existing = b)
        measure(b)
        val rail = context.resources.getDimensionPixelSize(R.dimen.fb_tree_rail_w)
        val result = b.answerBlock.root
        assertEquals(0, result.left)
        assertEquals(width - 2 * rail, result.width)
        assertTrue(result.width > ordinary)
        assertEquals(result.width, b.noteCard.width)
        assertEquals(result.left, b.noteCard.left)
        assertEquals(options, b.optionsBox.width)
        assertEquals(b.answerBlock.summary.correctGroup.top, b.answerBlock.summary.mineGroup.top)
        assertEquals(View.VISIBLE, b.answerBlock.summary.mineGroup.visibility)
        card(false, "B", existing = b)
        measure(b)
        assertEquals(ordinary, result.width)
        assertEquals(noteOrdinary, b.noteCard.width)
        assertEquals(options, b.optionsBox.width)
    }

    @Test @Config(qualifiers = "land")
    fun reviewKeepsQuestionActionsAndOnlyShowsMineForMistakes() {
        for (list in listOf(true, false)) {
            val correct = card(list, "A")
            val wrong = card(list, "B")
            assertEquals(View.GONE, correct.answerBlock.summary.mineGroup.visibility)
            assertEquals(View.VISIBLE, wrong.answerBlock.summary.mineGroup.visibility)
            assertEquals("B", wrong.answerBlock.summary.tvMineValue.text.toString())
            for (row in listOf(correct, wrong)) {
                assertEquals(View.VISIBLE, row.tvIndex.visibility)
                assertEquals(View.VISIBLE, row.btnScratch.visibility)
                assertEquals(View.VISIBLE, row.btnFavorite.visibility)
                assertEquals(View.GONE, row.btnMark.visibility)
                assertFalse(row.optionsBox.getChildAt(0).isClickable)
            }
        }
    }

    @Test @Config(qualifiers = "land")
    fun landscapeListAndSinglePage() {
        val list = card(true)
        assertTrue(list.root.background is GradientDrawable)
        assertEquals(View.GONE, list.vDivider.visibility)
        assertEquals(View.VISIBLE, list.btnScratch.visibility)
        val single = card(false)
        assertEquals(View.GONE, single.tvIndex.visibility)
        assertEquals(View.VISIBLE, list.tvIndex.visibility)
        assertFalse(single.root.background is GradientDrawable)
        assertEquals(View.GONE, single.btnMark.visibility)
        assertEquals(View.GONE, single.btnScratch.visibility)
        assertEquals(View.GONE, single.btnFavorite.visibility)
        assertEquals(View.VISIBLE, list.btnFavorite.visibility)
    }

    @Test @Config(qualifiers = "sw600dp-land")
    fun materialAboveQuestionAndOptionsHaveInsets() {
        val group = ItemGroupPagerPageBinding.inflate(inflater)
        val width = 1200
        val height = 800
        group.root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        group.root.layout(0, 0, width, height)
        assertTrue(group.materialScroll.bottom <= group.groupHandle.top)
        assertTrue(group.groupHandle.bottom <= group.questionPane.top)
        assertTrue(group.materialHeader.bottom <= group.materialScroll.top)
        val card = card(false)
        val margins = card.optionsBox.layoutParams as android.view.ViewGroup.MarginLayoutParams
        assertEquals(context.resources.getDimensionPixelSize(R.dimen.fb_tree_option_pad_start), margins.marginStart)
        assertEquals(context.resources.getDimensionPixelSize(R.dimen.fb_content_padding_h), margins.marginEnd)
        assertEquals(context.resources.getDimensionPixelSize(R.dimen.fb_space_12), margins.bottomMargin)
    }
    @Test @Config(qualifiers = "port")
    fun phoneSharedMaterialRemainsAboveAllChildQuestions() {
        verifySharedMaterialPager(tablet = false, readOnly = false)
        verifySharedMaterialPager(tablet = false, readOnly = true)
    }

    @Test @Config(qualifiers = "sw600dp-land")
    fun tabletSharedMaterialRemainsAboveEachChildQuestion() {
        verifySharedMaterialPager(tablet = true, readOnly = false)
        verifySharedMaterialPager(tablet = true, readOnly = true)
    }

    private fun verifySharedMaterialPager(tablet: Boolean, readOnly: Boolean) {
        val questions = (1L..3L).map { id ->
            Question(id = id, stem = "Question $id", material = "Shared material",
                answer = "A", options = listOf(Option("A", "Alpha"), Option("B", "Beta")))
        } + Question(id = 4, stem = "Independent question")
        val prefs = context.getSharedPreferences("exam_prefs", 0)
        prefs.edit().putFloat("group_split_ratio", 0.35f).commit()
        val adapter = com.lytree.qbank.ui.exam.QuestionPagerAdapter(
            questions = questions, answers = mutableMapOf(), marked = mutableSetOf(),
            favorites = mutableSetOf(), policyProvider = { Policy.DEFAULT },
            fixedMaterial = !tablet, tabletSplit = tablet, readOnly = readOnly,
            onMarkToggle = {}, onFavoriteToggle = {}, onNoteClicked = {}, onAnswerChanged = {}
        )
        assertEquals(if (tablet) 4 else 2, adapter.itemCount)
        assertEquals(if (tablet) 2 else 0, adapter.pageOfQuestion(2))
        assertEquals(if (tablet) 3 else 1, adapter.pageOfQuestion(3))
        val parent = androidx.recyclerview.widget.RecyclerView(context).apply {
            layoutManager = androidx.recyclerview.widget.LinearLayoutManager(context)
        }
        val positions = if (tablet) 0..2 else 0..0
        for (position in positions) {
            val holder = adapter.onCreateViewHolder(parent, adapter.getItemViewType(position))
                as com.lytree.qbank.ui.exam.QuestionPagerAdapter.GroupVH
            adapter.onBindViewHolder(holder, position)
            val b = holder.page
            val width = if (tablet) 1200 else 420
            val height = if (tablet) 800 else 900
            b.root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
            b.root.layout(0, 0, width, height)
            assertEquals(0, b.materialHeader.top)
            assertTrue(b.materialHeader.bottom <= b.materialScroll.top)
            assertTrue(b.materialScroll.height > 0)
            assertTrue(b.materialScroll.bottom <= b.groupHandle.top)
            assertTrue(b.groupHandle.bottom <= b.questionPane.top)
            assertEquals(height, b.questionPane.bottom)
            assertEquals(if (tablet) 0.35f else 0.51f,
                (b.groupGuideline.layoutParams as androidx.constraintlayout.widget.ConstraintLayout.LayoutParams).guidePercent, 0.001f)
            assertEquals(if (tablet) 1 else 3, b.cardContainer.childCount)
            assertTrue(b.materialContent.childCount > 0)
            for (index in 0 until b.cardContainer.childCount) {
                val card = ItemQuestionPageBinding.bind(b.cardContainer.getChildAt(index))
                assertEquals(View.GONE, card.materialBox.visibility)
                assertEquals(0, card.materialContent.childCount)
            }
        }
        val independent = adapter.onCreateViewHolder(parent, adapter.getItemViewType(adapter.pageOfQuestion(3)))
        assertTrue(independent is com.lytree.qbank.ui.exam.QuestionPagerAdapter.QuestionVH)
        prefs.edit().remove("group_split_ratio").commit()
    }
    @Test @Config(qualifiers = "port")
    fun portraitSelectionResetsPreviousRow() {
        val header = ActivityExamBinding.inflate(inflater)
        header.renderPracticeHeader(true, false, false, false)
        assertEquals(View.VISIBLE, header.examInfo.visibility)
        assertEquals(View.GONE, header.tvExamTitle.visibility)
        assertEquals(View.VISIBLE, header.btnSubmitTop.visibility)
        val b = card(true)
        assertEquals(View.VISIBLE, b.vDivider.visibility)
        val first = b.optionsBox.getChildAt(0).tag as ItemOptionBinding
        val second = b.optionsBox.getChildAt(1).tag as ItemOptionBinding
        val neutral = first.tvKey.currentTextColor
        val originalFlags = first.tvText.paintFlags
        first.root.performClick()
        assertEquals(context.getColor(R.color.fb_circle_on), first.tvKey.currentTextColor)
        assertEquals(context.getColor(R.color.fb_circle_fill), (first.tvKey.background as GradientDrawable).color?.defaultColor)
        assertEquals(context.getColor(R.color.fb_option_text), first.tvText.currentTextColor)
        assertEquals(originalFlags, first.tvText.paintFlags)
        second.root.performClick()
        assertEquals(neutral, first.tvKey.currentTextColor)
        assertEquals(Color.TRANSPARENT, (first.tvKey.background as GradientDrawable).color?.defaultColor)
        assertEquals(context.getColor(R.color.fb_option_text), first.tvText.currentTextColor)
        assertEquals(context.getColor(R.color.fb_circle_on), second.tvKey.currentTextColor)
        assertEquals(context.getColor(R.color.fb_circle_fill), (second.tvKey.background as GradientDrawable).color?.defaultColor)
        assertEquals(originalFlags, second.tvText.paintFlags)
    }

    @Test @Config(qualifiers = "sw600dp-land")
    fun flatOptionSurfaceRetainsAllSemanticStates() {
        val b=card(true)
        val first=b.optionsBox.getChildAt(0).tag as ItemOptionBinding
        val second=b.optionsBox.getChildAt(1).tag as ItemOptionBinding
        fun surface(item: ItemOptionBinding) {
            val bg=item.root.background as android.graphics.drawable.RippleDrawable
            assertEquals(2,bg.numberOfLayers)
            assertEquals(Color.TRANSPARENT,(bg.getDrawable(0) as GradientDrawable).color?.defaultColor)
        }
        fun badge(item: ItemOptionBinding, fill: Int, on: Int) {
            assertEquals(context.getColor(fill),(item.tvKey.background as GradientDrawable).color?.defaultColor)
            assertEquals(context.getColor(on),item.tvKey.currentTextColor)
        }
        surface(first);surface(second)
        first.root.performClick()
        surface(first);assertTrue(first.root.isSelected)
        badge(first,R.color.fb_circle_fill,R.color.fb_circle_on)
        assertEquals("已选",androidx.core.view.ViewCompat.getStateDescription(first.root))
        second.root.performClick()
        assertFalse(first.root.isSelected);assertTrue(second.root.isSelected)
        surface(first);assertEquals(context.getColor(R.color.fb_circle_text),first.tvKey.currentTextColor)
        assertEquals(Color.TRANSPARENT,(first.tvKey.background as GradientDrawable).color?.defaultColor)
        surface(second);badge(second,R.color.fb_circle_fill,R.color.fb_circle_on)
        val review=card(true,"B")
        val correct=review.optionsBox.getChildAt(0).tag as ItemOptionBinding
        val wrong=review.optionsBox.getChildAt(1).tag as ItemOptionBinding
        surface(correct);surface(wrong)
        badge(correct,R.color.fb_option_badge_correct,R.color.fb_option_badge_on_result)
        badge(wrong,R.color.fb_option_badge_wrong,R.color.fb_option_badge_on_result)
        assertEquals(correct.tvText.currentTextColor,wrong.tvText.currentTextColor)
        assertEquals("正确答案",androidx.core.view.ViewCompat.getStateDescription(correct.root))
        assertEquals("已选，错误答案",androidx.core.view.ViewCompat.getStateDescription(wrong.root))
        assertFalse(correct.root.isClickable)
        QuestionCardBinder.applyOptionState(second, selected = true, crossed = false, night = true, reveal = QuestionCardBinder.Reveal.NONE)
        surface(second)
        badge(second,R.color.fb_night_primary,R.color.fb_night_text_on_primary)
        QuestionCardBinder.applyOptionState(second, selected = false, crossed = false, night = true, reveal = QuestionCardBinder.Reveal.RIGHT)
        surface(second)
        badge(second,R.color.fb_night_option_badge_correct,R.color.fb_option_badge_on_result)
        QuestionCardBinder.applyOptionState(second, selected = true, crossed = false, night = true, reveal = QuestionCardBinder.Reveal.WRONG)
        surface(second)
        badge(second,R.color.fb_night_option_badge_wrong,R.color.fb_option_badge_on_result)
        QuestionCardBinder.applyOptionState(first, false, true, true)
        surface(first)
        assertEquals("已排除",androidx.core.view.ViewCompat.getStateDescription(first.root))
        assertEquals(View.VISIBLE,first.ivCross.visibility)
    }
    @Test
    fun multiChoiceBadgeIsSquareInAllStatesAndSingleResetsToCircle() {
        val item = ItemOptionBinding.inflate(inflater, LinearLayout(context), false)
        for (night in listOf(false, true)) {
            for (reveal in QuestionCardBinder.Reveal.entries) {
                QuestionCardBinder.applyOptionState(item, selected = true, crossed = false, night = night, reveal = reveal, multiChoice = true)
                val shape = item.tvKey.background as GradientDrawable
                assertEquals(GradientDrawable.RECTANGLE, shape.shape)
                assertTrue(shape.cornerRadius > 0f)
                QuestionCardBinder.applyOptionState(item, selected = false, crossed = false, night = night, reveal = reveal)
                assertEquals(GradientDrawable.OVAL, (item.tvKey.background as GradientDrawable).shape)
            }
            QuestionCardBinder.applyOptionState(item, selected = false, crossed = true, night = night, multiChoice = true)
            assertEquals(GradientDrawable.RECTANGLE, (item.tvKey.background as GradientDrawable).shape)
        }
    }

    @Test
    fun judgeGlyphsKeepOriginalAnswerKeyAfterSelection() {
        val b = ItemQuestionPageBinding.inflate(inflater, LinearLayout(context), false)
        val q = Question(id=425, type=com.lytree.qbank.data.model.QuestionType.TRUE_FALSE, stem="判断", answer="A",
            options=listOf(Option("A","正确"),Option("B","错误")))
        val answers = mutableMapOf<Long,String>()
        QuestionCardBinder.bind(b=b, position=0, q=q, answers=answers, marked=emptySet(), favorites=emptySet(),
            revealAnswers=false, policy=Policy.DEFAULT, fontScale=1f, practice=true,
            cb=QuestionCardBinder.Callbacks(onMarkToggle={},onFavoriteToggle={},onInkClicked={},onNoteClicked={},onAnswerChanged={}))
        val first=b.optionsBox.getChildAt(0).tag as ItemOptionBinding
        val second=b.optionsBox.getChildAt(1).tag as ItemOptionBinding
        assertEquals("✓",first.tvKey.text.toString()); assertEquals("×",second.tvKey.text.toString())
        first.root.performClick(); assertEquals("A",answers[425L]); assertTrue(first.root.isSelected)
        second.root.performClick(); assertEquals("B",answers[425L]); assertTrue(second.root.isSelected); assertFalse(first.root.isSelected)
        val review=ItemQuestionPageBinding.inflate(inflater, LinearLayout(context), false)
        QuestionCardBinder.bind(b=review,position=0,q=q,answers=answers,marked=emptySet(),favorites=emptySet(),
            revealAnswers=true,policy=Policy.DEFAULT,fontScale=1f,readOnly=true,practice=true,
            cb=QuestionCardBinder.Callbacks(onMarkToggle={},onFavoriteToggle={},onInkClicked={},onNoteClicked={},onAnswerChanged={}))
        assertEquals("✓",review.answerBlock.summary.tvCorrectValue.text.toString())
        assertEquals("×",review.answerBlock.summary.tvMineValue.text.toString())
        assertEquals("B",answers[425L])
    }

}
