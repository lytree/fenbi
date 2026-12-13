package com.lytree.qbank

import android.content.Intent
import android.widget.LinearLayout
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
        assertEquals("继续解析", activity.findViewById<TextView>(R.id.btnSubmit).text)
        activity.findViewById<TextView>(R.id.btnNextBlank).performClick()
        val result = shadowOf(activity).resultIntent
        assertEquals(0, result.getIntExtra(AnswerCardActivity.EXTRA_JUMP, -1))
        assertFalse(result.hasExtra(AnswerCardActivity.EXTRA_SUBMIT))
    }

    @Test
    fun fullReviewFiltersWrongWithoutRenumbering() {
        val activity = open(Intent().apply {
            putExtra(AnswerCardActivity.EXTRA_COUNT, 4)
            putExtra(AnswerCardActivity.EXTRA_NUMBERS, intArrayOf(0, 1, 2, 3))
            putExtra(AnswerCardActivity.EXTRA_ANSWERED, intArrayOf(0, 2))
            putExtra(AnswerCardActivity.EXTRA_WRONG, intArrayOf(2))
            putExtra(AnswerCardActivity.EXTRA_PENDING, intArrayOf(3))
            putExtra(AnswerCardActivity.EXTRA_NIGHT, true)
        })
        activity.findViewById<LinearLayout>(R.id.filters).findViewWithTag<TextView>(R.string.card_wrong).performClick()
        val list = activity.findViewById<RecyclerView>(R.id.list)
        val adapter = list.adapter as CardAdapter
        assertEquals(2, adapter.itemCount)
        val holder = adapter.createViewHolder(list, 1) as CardAdapter.NumVH
        adapter.bindViewHolder(holder, 1)
        assertEquals("3", holder.binding.tvNum.text.toString())
        holder.itemView.performClick()
        assertEquals(2, shadowOf(activity).resultIntent.getIntExtra(AnswerCardActivity.EXTRA_JUMP, -1))
    }
}
