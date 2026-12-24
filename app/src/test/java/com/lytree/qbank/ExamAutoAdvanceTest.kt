package com.lytree.qbank

import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.ExamAutoAdvance
import org.junit.Assert.*
import org.junit.Test

class ExamAutoAdvanceTest {
    private fun target(type: QuestionType = QuestionType.SINGLE, previous: String? = null,
                       answer: String = "A", position: Int = 0, count: Int = 4,
                       enabled: Boolean = true, split: Boolean = false, blocked: Boolean = false) =
        ExamAutoAdvance.target(type, previous, answer, position, count, enabled, split, blocked)

    @Test fun singleAndJudgmentAdvanceEvenIfAnswerIsIncorrect() {
        assertEquals(1, target())
        assertEquals(3, target(type = QuestionType.TRUE_FALSE, answer = "B", position = 2))
        assertEquals(1, target(previous = "B", answer = "A"))
    }

    @Test fun splitNeverAdvancesEvenWithinSameMaterialGroup() {
        assertNull(target(split = true))
        assertNull(target(type = QuestionType.TRUE_FALSE, split = true))
    }

    @Test fun incompleteOrEditableAnswersDoNotAdvance() {
        for (type in QuestionType.entries - setOf(QuestionType.SINGLE, QuestionType.TRUE_FALSE)) {
            assertNull(type.name, target(type = type))
        }
        assertNull(target(answer = ""))
        assertNull(target(previous = "A"))
    }

    @Test fun optionOffReadOnlyAndLastQuestionDoNotAdvance() {
        assertNull(target(enabled = false))
        assertNull(target(blocked = true))
        assertNull(target(position = 3))
        assertNull(target(position = -1))
        assertNull(target(count = 0))
    }
}
