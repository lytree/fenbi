package com.lytree.qbank.engine

import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.data.model.Question
import org.json.JSONObject
import java.security.MessageDigest

object LessonScripts {
    const val MAX_BYTES = 100 * 1024
    const val MAX_CHARS = 20_000
    const val MAX_STEPS = 100
    private val STEP_ID = Regex("^[A-Za-z0-9_.-]{1,64}$")
    private val SHA256 = Regex("^[a-f0-9]{64}$")

    fun contentFingerprint(q: Question): String {
        val canonical = buildString {
            append("type=").append(q.type.name).append('\n')
            append("stem=").append(q.stem).append('\n')
            append("material=").append(q.material).append('\n')
            q.options.forEach { append("option=").append(it.key).append(':').append(it.text).append('\n') }
            append("answer=").append(q.answer).append('\n')
            append("analysis=").append(q.analysis).append('\n')
            append("keywords=").append(q.keywords).append('\n')
            append("response=").append(q.responseJson).append('\n')
            append("grading=").append(q.gradingJson).append('\n')
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun defaultOutline(q: Question, now: Long = System.currentTimeMillis()): LessonScript {
        val steps = mutableListOf<LessonStep>()
        steps += LessonStep(
            stepId = "stem", type = LessonStepType.STEM, title = "题目",
            showMaterial = q.material.isNotBlank()
        )
        q.options.forEach { option ->
            if (option.text.isNotBlank()) {
                steps += LessonStep(
                    stepId = "option_${option.key}",
                    type = LessonStepType.OPTION,
                    title = "选项 ${option.key}",
                    optionKey = option.key
                )
            }
        }
        if (q.answer.isNotBlank()) {
            steps += LessonStep("answer", LessonStepType.ANSWER, "答案", showAnswer = true)
        }
        if (q.analysis.isNotBlank()) {
            steps += LessonStep("analysis", LessonStepType.ANALYSIS, "解析", showAnswer = true)
        }
        if (q.keywords.isNotBlank()) {
            steps += LessonStep(
                "keypoint", LessonStepType.KEY_POINT, "考点与关键词",
                isKeyPoint = true
            )
        }
        return LessonScript(
            questionId = q.id,
            contentVersion = contentFingerprint(q),
            steps = steps,
            updatedAt = now
        )
    }

    /** 校验原始 JSON；非法 type 不会被静默当成 FREE。 */
    fun validate(raw: String, question: Question? = null): List<String> {
        val errors = mutableListOf<String>()
        if (raw.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
            errors += "讲解脚本不能超过 100KB"
        }
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return errors + "讲解脚本不是合法 JSON 对象"
        val allowedRoot = setOf("version", "questionId", "contentVersion", "updatedAt", "steps")
        json.keys().asSequence().filterNot { it in allowedRoot }.forEach { errors += "未知脚本字段：$it" }
        if (json.optInt("version", -1) != 1) errors += "version 必须为 1"
        val qid = json.optLong("questionId", 0L)
        if (qid <= 0) errors += "questionId 必须为正整数"
        if (question != null && qid != question.id) errors += "questionId 与当前题目不一致"
        val fingerprint = json.optString("contentVersion")
        if (!SHA256.matches(fingerprint)) errors += "contentVersion 必须为 64 位小写 SHA-256"
        val array = json.optJSONArray("steps")
        if (array == null) {
            errors += "steps 必须是数组"
            return errors
        }
        if (array.length() !in 1..MAX_STEPS) errors += "步骤数必须为 1–$MAX_STEPS"
        val ids = HashSet<String>()
        val validOptions = question?.options?.map { it.key }?.toSet().orEmpty()
        var chars = 0
        for (i in 0 until array.length()) {
            val at = "第 ${i + 1} 步"
            val step = array.optJSONObject(i)
            if (step == null) {
                errors += "$at 必须是对象"
                continue
            }
            val id = step.optString("stepId")
            if (!STEP_ID.matches(id)) errors += "$at stepId 只能包含字母、数字、_ . -，最长 64"
            if (!ids.add(id)) errors += "$at stepId 重复：$id"
            val type = step.optString("type")
            if (LessonStepType.entries.none { it.name == type }) errors += "$at type 非法：$type"
            val allowedStep = setOf(
                "stepId", "type", "title", "text", "optionKey", "showAnswer",
                "showMaterial", "isKeyPoint", "hidden", "script"
            )
            step.keys().asSequence().filterNot { it in allowedStep }.forEach { field ->
                errors += "$at 包含未知字段：$field"
            }
            listOf("title", "text", "script", "optionKey").forEach { field ->
                if (step.has(field) && step.opt(field) !is String) errors += "$at $field 必须是字符串"
            }
            listOf("showAnswer", "showMaterial", "isKeyPoint", "hidden").forEach { field ->
                if (step.has(field) && step.opt(field) !is Boolean) errors += "$at $field 必须是布尔值"
            }
            val optionKey = step.optString("optionKey")
            if (optionKey.isNotBlank() && question != null && validOptions.isNotEmpty() && optionKey !in validOptions) {
                errors += "$at 引用了不存在的选项 $optionKey"
            }
            chars += step.optString("title").length + step.optString("text").length + step.optString("script").length
        }
        if (chars > MAX_CHARS) errors += "标题、正文与讲稿合计不能超过 20000 字"
        return errors
    }

    fun validate(script: LessonScript, question: Question? = null): List<String> =
        validate(script.toJsonString(), question)

    /** 题目更新后找出失效选项引用；旧脚本仍可播放，不自动删除。 */
    fun invalidOptionReferences(script: LessonScript, q: Question): List<String> {
        val valid = q.options.map { it.key }.toSet()
        return script.steps.filter { it.optionKey.isNotBlank() && it.optionKey !in valid }
            .map { it.stepId }
    }
}
