package com.lytree.qbank.engine

import com.lytree.qbank.data.model.QuestionType

/** Automatic navigation is a presentation choice, independent of saving/scoring the answer. */
object ExamAutoAdvance {
    fun target(
        type: QuestionType,
        previousAnswer: String?,
        answer: String,
        position: Int,
        questionCount: Int,
        enabled: Boolean,
        split: Boolean,
        blocked: Boolean = false,
    ): Int? {
        // Only single selection (including judgment) has a definite completion gesture.
        // Multiple choice and text/structured responses remain on screen for further editing.
        if (type != QuestionType.SINGLE && type != QuestionType.TRUE_FALSE) return null
        if (!enabled || split || blocked || answer.isBlank() || previousAnswer == answer) return null
        if (position < 0 || position >= questionCount - 1) return null
        return position + 1
    }
}
