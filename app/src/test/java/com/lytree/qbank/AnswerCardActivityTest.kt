package com.lytree.qbank

import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.view.View
import androidx.recyclerview.widget.GridLayoutManager
import org.robolectric.annotation.Config
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import com.lytree.qbank.ui.AnswerCardActivity
import com.lytree.qbank.ui.CardAdapter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class AnswerCardActivityTest {
    private fun open(intent: Intent) =
        Robolectric.buildActivity(AnswerCardActivity::class.java, intent).setup().get()

    @Test
    fun questionNumbersAreCircularInBothCardModes() {
        val list = open(Intent().putExtra(AnswerCardActivity.EXTRA_COUNT, 2)).findViewById<RecyclerView>(R.id.list)
        for (summary in listOf(false, true)) {
            val adapter = CardAdapter(summary)
            adapter.submit(listOf(0, 1), listOf(R.string.card_blank, R.string.card_done),
                null, emptySet(), emptySet(), emptyList(), 0)
            for (i in 0 until adapter.itemCount) {
                if (adapter.isGroup(i)) continue
                val holder = adapter.createViewHolder(list, adapter.getItemViewType(i)) as CardAdapter.NumVH
                adapter.bindViewHolder(holder, i)
                val number = holder.binding.tvNum
                assertEquals(number.layoutParams.height, number.layoutParams.width)
                assertEquals(GradientDrawable.OVAL, (number.background as GradientDrawable).shape)
            }
        }
    }

    @Test
    fun wrongSubsetDisplaysOriginalNumbersAndReturnsLocalIndex() {
        val activity = open(Intent().apply {
            putExtra(AnswerCardActivity.EXTRA_COUNT, 2)
            putExtra(AnswerCardActivity.EXTRA_NUMBERS, intArrayOf(2, 7))
            putExtra(AnswerCardActivity.EXTRA_WRONG, intArrayOf(0, 1))
            putExtra(AnswerCardActivity.EXTRA_CURRENT, 1)
        })
        val list = activity.findViewById<RecyclerView>(R.id.list)
        val adapter = list.adapter as CardAdapter
        val holder = adapter.createViewHolder(list, 1) as CardAdapter.NumVH
        adapter.bindViewHolder(holder, 2)
        assertEquals("8", holder.binding.tvNum.text.toString())
        assertEquals(View.GONE, activity.findViewById<TextView>(R.id.btnSubmit).visibility)
        holder.itemView.performClick()
        val result = shadowOf(activity).resultIntent
        assertEquals(1, result.getIntExtra(AnswerCardActivity.EXTRA_JUMP, -1))
        assertFalse(result.hasExtra(AnswerCardActivity.EXTRA_SUBMIT))
    }

    @Test
    fun fullReviewKeepsAllQuestionsWithoutRenumbering() {
        val activity = open(Intent().apply {
            putExtra(AnswerCardActivity.EXTRA_COUNT, 4)
            putExtra(AnswerCardActivity.EXTRA_NUMBERS, intArrayOf(0, 1, 2, 3))
            putExtra(AnswerCardActivity.EXTRA_ANSWERED, intArrayOf(0, 2))
            putExtra(AnswerCardActivity.EXTRA_WRONG, intArrayOf(2))
            putExtra(AnswerCardActivity.EXTRA_PENDING, intArrayOf(3))
            putExtra(AnswerCardActivity.EXTRA_NIGHT, true)
        })
        val list = activity.findViewById<RecyclerView>(R.id.list)
        val adapter = list.adapter as CardAdapter
        assertEquals(5, adapter.itemCount)
        val holder = adapter.createViewHolder(list, 1) as CardAdapter.NumVH
        adapter.bindViewHolder(holder, 3)
        assertEquals("3", holder.binding.tvNum.text.toString())
        holder.itemView.performClick()
        assertEquals(2, shadowOf(activity).resultIntent.getIntExtra(AnswerCardActivity.EXTRA_JUMP, -1))
    }

    @Test
    @Config(qualifiers = "w450dp-h800dp-port-xhdpi")
    fun portraitUsesSevenColumnsAndSubmitReturnsResult() {
        val activity = open(Intent().putExtra(AnswerCardActivity.EXTRA_COUNT, 64))
        val grid = activity.findViewById<RecyclerView>(R.id.list).layoutManager as GridLayoutManager
        assertEquals(7, grid.spanCount)
        activity.findViewById<View>(R.id.btnSubmit).performClick()
        assertEquals(true, shadowOf(activity).resultIntent.getBooleanExtra(AnswerCardActivity.EXTRA_SUBMIT, false))
    }
}
