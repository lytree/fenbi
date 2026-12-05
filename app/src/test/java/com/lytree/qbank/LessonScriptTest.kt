package com.lytree.qbank

import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.data.model.Option
import com.lytree.qbank.data.model.Question
import com.lytree.qbank.data.model.QuestionType
import com.lytree.qbank.engine.LessonScripts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LessonScriptTest {
    private val q = Question(
        id = 7, type = QuestionType.SINGLE, stem = "题干", material = "材料",
        options = listOf(Option("A", "甲"), Option("B", "乙")),
        answer = "A", analysis = "解析", keywords = "主旨"
    )

    @Test
    fun default_outline_has_stable_ids_and_skips_empty_option_or_analysis() {
        val script = LessonScripts.defaultOutline(q)
        assertEquals(listOf("stem", "option_A", "option_B", "answer", "analysis", "keypoint"),
            script.steps.map { it.stepId })
        assertTrue(script.steps.first().showMaterial)
        assertTrue(script.steps.first { it.stepId == "answer" }.showAnswer)
        assertEquals(LessonScripts.contentFingerprint(q), script.contentVersion)

        val empty = q.copy(options = listOf(Option("A", ""), Option("B", "乙")), analysis = "")
        assertEquals(listOf("stem", "option_B", "answer", "keypoint"),
            LessonScripts.defaultOutline(empty).steps.map { it.stepId })
    }

    @Test
    fun fingerprint_covers_content_but_not_updated_at_or_script_text() {
        val first = LessonScripts.contentFingerprint(q)
        assertEquals(first, LessonScripts.contentFingerprint(q.copy()))
        assertNotEquals(first, LessonScripts.contentFingerprint(q.copy(analysis = "另一个解析")))
        assertNotEquals(first, LessonScripts.contentFingerprint(q.copy(responseJson = """{"kind":"single"}""")))
        val script = LessonScripts.defaultOutline(q)
        val edited = script.copy(steps = script.steps.map { it.copy(script = "人工讲稿") }, updatedAt = 123)
        assertEquals(first, edited.contentVersion)
        assertTrue(LessonScripts.validate(edited, q).isEmpty())
    }

    @Test
    fun validation_rejects_bad_type_duplicate_id_wrong_question_and_bad_option() {
        val script = LessonScripts.defaultOutline(q).copy(questionId = 8)
        val raw = script.toJson()
            .put("questionId", 8)
            .toString()
        assertTrue(LessonScripts.validate(raw, q).any { it.contains("不一致") })

        val duplicate = script.copy(steps = listOf(
            LessonStep("same", LessonStepType.STEM),
            LessonStep("same", LessonStepType.FREE)
        ))
        assertTrue(LessonScripts.validate(duplicate, q).any { it.contains("重复") })

        val badOption = script.copy(steps = listOf(LessonStep("x", LessonStepType.OPTION, optionKey = "Z")))
        assertTrue(LessonScripts.validate(badOption, q).any { it.contains("不存在的选项 Z") })

        val badType = script.toJson().apply {
            getJSONArray("steps").getJSONObject(0).put("type", "PPT")
        }.toString()
        assertTrue(LessonScripts.validate(badType, q).any { it.contains("type 非法") })
    }

    @Test
    fun hidden_steps_are_filtered_and_invalid_references_survive_as_warnings() {
        val script = LessonScripts.defaultOutline(q).copy(steps = listOf(
            LessonStep("stem", LessonStepType.STEM),
            LessonStep("old", LessonStepType.OPTION, optionKey = "Z", hidden = true)
        ))
        assertEquals(listOf("stem"), script.visibleSteps().map { it.stepId })
        assertEquals(listOf("old"), LessonScripts.invalidOptionReferences(script, q))
        assertFalse(LessonScripts.validate(script.copy(questionId = q.id), q).isEmpty())
    }

    @Test
    fun unknown_script_and_step_fields_are_rejected() {
        val root = LessonScripts.defaultOutline(q).toJson().put("bookmarks", org.json.JSONArray())
        assertTrue(LessonScripts.validate(root.toString(), q).any { it.contains("未知脚本字段：bookmarks") })
        val raw = LessonScripts.defaultOutline(q).toJson().toString()
        val json = org.json.JSONObject(raw)
        json.getJSONArray("steps").getJSONObject(0).put("currentStep", "answer")
        assertTrue(LessonScripts.validate(json.toString(), q).any { it.contains("未知字段：currentStep") })
    }

    @Test
    fun maximum_100_steps_and_keypoint_filter_remain_consistent() {
        val steps = (0 until 100).map { index ->
            LessonStep(
                "step_$index", LessonStepType.FREE,
                title = if (index % 10 == 0) "重点 $index" else "步骤 $index",
                isKeyPoint = index % 10 == 0
            )
        }
        val script = LessonScripts.defaultOutline(q).copy(steps = steps)
        assertTrue(LessonScripts.validate(script, q).isEmpty())
        assertEquals(10, script.visibleSteps().count { it.isKeyPoint })
        val tooMany = script.copy(steps = steps + LessonStep("extra", LessonStepType.FREE))
        assertTrue(LessonScripts.validate(tooMany, q).any { it.contains("100") })
    }

    @Test
    fun size_limits_are_enforced() {
        val script = LessonScripts.defaultOutline(q).copy(steps = listOf(
            LessonStep("free", LessonStepType.FREE, script = "讲".repeat(20_001))
        ))
        assertTrue(LessonScripts.validate(script, q).any { it.contains("20000") })
    }
}
