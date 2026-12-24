package com.lytree.qbank.engine

import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class ExamSelectionTest {
    private fun question(id: Long) = Question(
        id = id,
        type = QuestionType.SINGLE,
        stem = "题干 $id",
        answer = "A",
        options = listOf(Option("A", "A"), Option("B", "B")),
    )

    @Test
    fun `unanswered filter excludes answered ids and preserves order`() {
        val source = (1L..5L).map(::question)
        val result = ExamSelection.select(
            source,
            answeredIds = setOf(2L, 4L),
            ExamSelectionOptions(unansweredOnly = true),
        )
        assertEquals(listOf(1L, 3L, 5L), result.map { it.id })
    }

    @Test
    fun `count takes first n after optional shuffle`() {
        val source = (1L..8L).map(::question)
        val result = ExamSelection.select(
            source,
            answeredIds = emptySet(),
            ExamSelectionOptions(randomOrder = true, count = 3),
            Random(7),
        )
        assertEquals(3, result.size)
        assertEquals(3, result.map { it.id }.toSet().size)
    }

    @Test
    fun `zero count means all and empty result is explicit`() {
        val source = (1L..3L).map(::question)
        assertEquals(3, ExamSelection.select(source, emptySet(), ExamSelectionOptions(count = 0)).size)
        val empty = ExamSelection.select(
            source,
            answeredIds = setOf(1L, 2L, 3L),
            ExamSelectionOptions(unansweredOnly = true),
        )
        assertTrue(empty.isEmpty())
    }
}
