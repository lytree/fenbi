package com.lytree.qbank

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ImplementedFeatureResourceDefaultsTest {
    @Test fun ordinaryNativeEntriesAreOpenButCrossCenterTransferStillOff() {
        val resources = RuntimeEnvironment.getApplication().resources
        assertTrue(resources.getBoolean(R.bool.essay_native_learning_enabled))
        assertTrue(resources.getBoolean(R.bool.essay_native_private_pages_enabled))
        assertTrue(resources.getBoolean(R.bool.essay_native_study_tools_enabled))
        assertTrue(resources.getBoolean(R.bool.private_mixed_practice_native_enabled))
        assertFalse(resources.getBoolean(R.bool.private_mixed_transfer_native_enabled))
        assertFalse(resources.getBoolean(R.bool.private_subjective_transfer_native_enabled))
    }
}
