package com.lytree.qbank

import com.lytree.qbank.ui.layout.QuestionSwitchMotion
import org.junit.Assert.*
import org.junit.Test

class QuestionSwitchMotionTest {
    @Test fun directionTracksQuestionOrderRatherThanJumpDistance() {
        assertEquals(1, QuestionSwitchMotion.direction(0, 1))
        assertEquals(1, QuestionSwitchMotion.direction(1, 18))
        assertEquals(-1, QuestionSwitchMotion.direction(18, 1))
        assertEquals(-1, QuestionSwitchMotion.direction(1, 0))
    }

    @Test fun sameQuestionAndInvalidIndicesDoNotAnimate() {
        assertEquals(0, QuestionSwitchMotion.direction(7, 7))
        assertEquals(0, QuestionSwitchMotion.direction(-1, 0))
        assertEquals(0, QuestionSwitchMotion.direction(0, -1))
    }

    @Test fun motionMatchesSharedDurationDistanceAndOpacity() {
        assertEquals(200L, QuestionSwitchMotion.DURATION_MS)
        assertEquals(12f, QuestionSwitchMotion.DISTANCE_DP, 0f)
        assertEquals(.65f, QuestionSwitchMotion.INITIAL_ALPHA, 0f)
    }
}