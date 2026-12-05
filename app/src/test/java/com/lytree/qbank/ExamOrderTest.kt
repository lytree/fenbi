package com.lytree.qbank

import com.lytree.qbank.data.model.Question
import com.lytree.qbank.engine.ExamOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import kotlin.random.Random

@RunWith(RobolectricTestRunner::class)
class ExamOrderTest {
    private fun q(id: Long, subject: String = "言语", material: String = "") = Question(
        id = id, type = com.lytree.qbank.data.model.QuestionType.SINGLE,
        stem = "q$id", answer = "A", subject = subject, material = material
    )

    @Test
    fun random_keeps_material_groups_and_restores_exact_ids() {
        val source = listOf(
            q(1, "言语"), q(2, "言语"),
            q(3, "资料", "材料A"), q(4, "资料", "材料A"),
            q(5, "资料", "材料A"), q(6, "资料", "材料B"), q(7, "资料", "材料B")
        )
        val ordered = ExamOrder.groupedRandom(source, Random(20261205))
        assertEquals(source.map { it.id }.toSet(), ordered.map { it.id }.toSet())
        val a = ordered.filter { it.material == "材料A" }.map { it.id }
        val b = ordered.filter { it.material == "材料B" }.map { it.id }
        assertEquals(listOf(3L, 4L, 5L), a)
        assertEquals(listOf(6L, 7L), b)
        assertEquals(listOf(3L, 4L, 5L), ordered.filter { it.material == "材料A" }.map { it.id })

        val encoded = ExamOrder.encode(ordered)
        val restored = ExamOrder.restore(source, encoded)
        assertEquals(ordered.map { it.id }, restored?.map { it.id })
    }

    @Test
    fun preference_round_trip_is_scoped_and_cleared() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        val source = listOf(q(1), q(2), q(3))
        val order = source.reversed()
        ExamOrder.save(context, 55, "模块A", order)
        assertEquals(listOf(3L, 2L, 1L), ExamOrder.load(context, 55, "模块A", source)?.map { it.id })
        assertNull(ExamOrder.load(context, 55, "", source))
        assertNull(ExamOrder.load(context, 56, "模块A", source))
        ExamOrder.clear(context, 55, "模块A")
        assertNull(ExamOrder.load(context, 55, "模块A", source))
    }

    @Test
    fun stale_or_tampered_order_is_rejected() {
        val source = listOf(q(1), q(2), q(3))
        assertNull(ExamOrder.restore(source, "1,2"))
        assertNull(ExamOrder.restore(source, "1,2,2"))
        assertNull(ExamOrder.restore(source, "1,2,99"))
        assertNull(ExamOrder.restore(source, "bad"))
        assertNotNull(ExamOrder.restore(source, "3,1,2"))
    }

    @Test
    fun position_is_bound_to_paper_scope_record_and_valid_question_set() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        ExamOrder.savePosition(context, 10, "s:m1", 100, 303)
        assertEquals(303L, ExamOrder.restorePosition(context, 10, "s:m1", 100, setOf(303L, 304L)))
        assertNull(ExamOrder.restorePosition(context, 11, "s:m1", 100, setOf(303)))
        assertNull(ExamOrder.restorePosition(context, 10, "", 100, setOf(303)))
        assertNull(ExamOrder.restorePosition(context, 10, "s:m1", 101, setOf(303)))
        assertNull(ExamOrder.restorePosition(context, 10, "s:m1", 100, setOf(999)))

        ExamOrder.savePosition(context, 10, "s:m1", 101, 304)
        assertEquals(303L, ExamOrder.restorePosition(context, 10, "s:m1", 100, setOf(303L)))
        ExamOrder.clearPosition(context, 10, "s:m1", 100)
        assertNull(ExamOrder.restorePosition(context, 10, "s:m1", 100, setOf(303)))
        assertEquals(304L, ExamOrder.restorePosition(context, 10, "s:m1", 101, setOf(304L)))
    }
}
