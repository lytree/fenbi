package com.lytree.qbank.data.importer

import com.lytree.qbank.data.model.GradingMode
import com.lytree.qbank.data.model.GradingSpec
import com.lytree.qbank.data.model.PaperProfile
import com.lytree.qbank.data.model.ResponseSpec
import org.json.JSONArray
import org.json.JSONObject

/** 导入/局域网/MCP 共用的可选规格校验；错误必须定位到具体题目。 */
object DisciplineSpecValidator {

    fun normalizeProfile(raw: String): PaperProfile? {
        if (raw.isBlank()) return PaperProfile.GENERAL
        val trimmed = raw.trim()
        val exact = PaperProfile.entries.firstOrNull {
            it.code.equals(trimmed, ignoreCase = true) || it.label == trimmed
        }
        return exact
    }

    fun validateResponse(raw: String): ResponseSpec? {
        if (raw.isBlank()) return null
        val o = JSONObject(raw)
        if (o.optInt("version", 1) != 1) throw IllegalArgumentException("responseSpec.version 仅支持 1")
        val kind = o.optString("kind").ifBlank { o.optString("type") }
        val allowed = setOf(
            "text", "number", "blanks", "longText", "handwriting", "subjective",
            "match", "order", "single", "multi", "judge"
        )
        if (kind !in allowed) throw IllegalArgumentException("responseSpec.kind 非法：$kind")
        if (o.has("taskKind")) {
            val taskRaw = o.optString("taskKind")
            val validTask = com.lytree.qbank.data.model.TaskKind.entries.any {
                it.code == taskRaw || it.label == taskRaw
            }
            if (!validTask) throw IllegalArgumentException("taskKind 非法：$taskRaw")
        }
        if(o.has("translationSentences")&&(o.opt("version")!=1||kind!="longText"||o.optString("taskKind")!="translation"||o.optBoolean("gridPaper")||ResponseSpec.parseTranslationItems(o)==null))throw IllegalArgumentException("translationSentences 无效")
        if (o.has("inputModes")) {
            val modes = o.optJSONArray("inputModes")
                ?: throw IllegalArgumentException("inputModes 必须是数组")
            val allowedModes = setOf("text", "handwriting")
            for (i in 0 until modes.length()) {
                if (modes.optString(i) !in allowedModes) {
                    throw IllegalArgumentException("inputModes 含非法值：${modes.optString(i)}")
                }
            }
        }
        val charCount = o.optString("charCount", ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION)
        if (charCount !in setOf(
                ResponseSpec.CHAR_COUNT_INCLUDING_PUNCTUATION,
                ResponseSpec.CHAR_COUNT_EXCLUDING_PUNCTUATION
            )
        ) {
            throw IllegalArgumentException("charCount 非法：$charCount")
        }
        if (o.has("hardMax") && o.opt("hardMax") !is Boolean) {
            throw IllegalArgumentException("hardMax 必须是布尔值")
        }
        if (o.has("countUnit")) {
            val unit = o.optString("countUnit")
            if (unit != ResponseSpec.COUNT_UNIT_CHARS && unit != ResponseSpec.COUNT_UNIT_WORDS) {
                throw IllegalArgumentException("countUnit 非法：$unit")
            }
        }
        if (o.has("gridPaper") && o.opt("gridPaper") !is Boolean) {
            throw IllegalArgumentException("gridPaper 必须是布尔值")
        }
        if(o.has("poemInline")&&com.lytree.qbank.data.model.PoemInlineSpec.parse(o)==null)throw IllegalArgumentException("poemInline 无效")
        if(o.has("clozeChoices")&&com.lytree.qbank.data.model.ClozeChoiceSpec.parse(o)==null)throw IllegalArgumentException("clozeChoices 无效")
        if (o.has("cloze") && o.opt("cloze") !is Boolean) {
            throw IllegalArgumentException("cloze 必须是布尔值")
        }
        if (o.has("gridCols")) {
            val cols = o.opt("gridCols")
            if (cols !is Int || cols < ResponseSpec.GRID_COLS_MIN || cols > ResponseSpec.GRID_COLS_MAX) {
                throw IllegalArgumentException("gridCols 必须是 10–40 的整数")
            }
        }
        val minChars = o.optInt("minChars", 0)
        val maxChars = o.optInt("maxChars", 0)
        val recommended = o.optInt("recommendedChars", 0)
        if (minChars < 0 || maxChars < 0 || recommended < 0) {
            throw IllegalArgumentException("字数不能为负数")
        }
        if (maxChars > 0 && minChars > maxChars) {
            throw IllegalArgumentException("minChars 不能大于 maxChars")
        }
        if (maxChars > 0 && recommended > maxChars) {
            throw IllegalArgumentException("recommendedChars 不能大于 maxChars")
        }
        val expected = o.optInt("expectedCount", 0)
        if (expected < 0) throw IllegalArgumentException("expectedCount 不能为负数")
        if (kind == "blanks" && o.has("blankIds")) {
            val ids = expectedFromArray(o.optJSONArray("blankIds"), "blankIds")
            if (expected > 0 && ids != expected) {
                throw IllegalArgumentException("blankIds 数量 $ids 与 expectedCount=$expected 不一致")
            }
        }
        val number = o.optJSONObject("number")
        if (kind == "number") {
            val source = number ?: o
            validateNonNegative(source, "toleranceAbs")
            validateNonNegative(source, "toleranceRel")
            val mode = source.optString("toleranceMode", "abs_or_rel")
            if (mode !in setOf("abs", "rel", "abs_or_rel", "abs_and_rel")) {
                throw IllegalArgumentException("toleranceMode 非法：$mode")
            }
        }
        val parsed = ResponseSpec.fromJson(o.toString())
            ?: throw IllegalArgumentException("responseSpec 无法解析")
        validateResponseItems(kind, o, parsed)
        return parsed
    }

    private fun validateResponseItems(kind: String, raw: JSONObject, spec: ResponseSpec) {
        fun readItems(key: String, prefix: String): List<com.lytree.qbank.data.model.ResponseItem> {
            if (!raw.has(key)) return emptyList()
            val arr = raw.optJSONArray(key) ?: throw IllegalArgumentException("$key 必须是数组")
            val ids = HashSet<String>()
            val items = ArrayList<com.lytree.qbank.data.model.ResponseItem>(arr.length())
            for (i in 0 until arr.length()) {
                val entry = arr.opt(i)
                val id: String
                val text: String
                when (entry) {
                    is JSONObject -> {
                        id = entry.optString("id").trim()
                        text = entry.optString("text", entry.optString("content")).trim()
                    }
                    else -> {
                        id = "$prefix${i + 1}"
                        text = entry?.toString()?.trim().orEmpty()
                    }
                }
                if (id.isEmpty() || text.isEmpty()) throw IllegalArgumentException("$key[$i] 的 id 和 text 不能为空")
                if (!ids.add(id)) throw IllegalArgumentException("$key 存在重复 id：$id")
                items += com.lytree.qbank.data.model.ResponseItem(id, text)
            }
            return items
        }

        if (kind == "match") {
            val lefts = readItems("lefts", "l")
            val rights = readItems("rights", "r")
            if (raw.has("lefts") && lefts.isEmpty()) throw IllegalArgumentException("配对 lefts 不能为空")
            if (raw.has("rights") && rights.isEmpty()) throw IllegalArgumentException("配对 rights 不能为空")
        } else if (kind == "order") {
            val fragments = readItems("fragments", "f")
            if (raw.has("fragments") && fragments.isEmpty()) throw IllegalArgumentException("排序 fragments 不能为空")
            if (spec.expectedCount > 0 && fragments.isNotEmpty() && fragments.size != spec.expectedCount) {
                throw IllegalArgumentException("排序片段数 ${fragments.size} 与 expectedCount=${spec.expectedCount} 不一致")
            }
        }
    }

    /** 标准答案引用的 id 必须在已声明的片段/左右项中；未声明时保留旧文本格式。 */
    fun validateStandardReferences(type: String, answer: String, spec: ResponseSpec?) {
        if (spec == null) return
        if (type == "match" && spec.lefts.isNotEmpty()) {
            val validLeft = spec.lefts.map { it.id }.toSet()
            val validRight = spec.rights.map { it.id }.toSet()
            standardMatchPairs(answer).forEach { (l, r) ->
                if (l !in validLeft) throw IllegalArgumentException("配对答案引用未知 leftId：$l")
                if (r !in validRight) throw IllegalArgumentException("配对答案引用未知 rightId：$r")
            }
        }
        if (type == "order" && spec.fragments.isNotEmpty()) {
            val valid = spec.fragments.map { it.id }.toSet()
            standardOrderIds(answer).forEach { id ->
                if (id !in valid) throw IllegalArgumentException("排序答案引用未知片段 id：$id")
            }
        }
    }

    fun validateGrading(raw: String, fullScore: Double): GradingSpec? {
        if (raw.isBlank()) return null
        val o = JSONObject(raw)
        if (o.optInt("version", 1) != 1) throw IllegalArgumentException("gradingSpec.version 仅支持 1")
        val mode = GradingMode.entries.firstOrNull {
            it.code == o.optString("mode") || it.name.equals(o.optString("mode"), true)
        } ?: throw IllegalArgumentException("gradingSpec.mode 非法：${o.optString("mode")}")
        if (mode == GradingMode.RUBRIC) {
            val arr = o.optJSONArray("rubric") ?: if (!o.has("rubric") || o.isNull("rubric")) return GradingSpec.fromJson(o.toString()) else throw IllegalArgumentException("rubric 必须是数组")
            if (arr.length() == 0) return GradingSpec.fromJson(o.toString())
            val ids = HashSet<String>()
            var total = 0.0
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: throw IllegalArgumentException("rubric[$i] 必须是对象")
                val id = item.optString("id").trim()
                if (id.isEmpty()) throw IllegalArgumentException("rubric[$i].id 不能为空")
                if (!ids.add(id)) throw IllegalArgumentException("rubric 存在重复 id：$id")
                val max = item.optDouble("maxScore", Double.NaN)
                if (!max.isFinite() || max < 0) throw IllegalArgumentException("rubric[$id].maxScore 非法")
                total += max
            }
            if (fullScore > 0 && kotlin.math.abs(total - fullScore) > 1e-6) {
                throw IllegalArgumentException("量表满分之和 $total 必须等于题目分值 $fullScore")
            }
        }
        return GradingSpec.fromJson(o.toString())
    }

    /** 配对/排序/多空标准答案的结构与声明条目数校验。 */
    fun validateStandardIds(type: String, answer: String, response: ResponseSpec?) {
        if (answer.isBlank()) return
        val expected = response?.expectedCount?.takeIf { it > 0 }
        if (type == "fill" && response?.kind == "blanks") {
            val count = if (answer.contains("||")) {
                answer.split("||").size
            } else {
                answer.split(Regex("\\R|；|;")).filter { it.isNotBlank() }.size
            }
            expected?.let {
                if (count != it) throw IllegalArgumentException("填空答案空数 $count 与 expectedCount=$it 不一致")
            }
            if (response.blankIds.isNotEmpty() && count != response.blankIds.size) {
                throw IllegalArgumentException("填空答案空数 $count 与 blankIds 数量 ${response.blankIds.size} 不一致")
            }
        }
        if (type == "match") {
            val pairs = standardMatchPairs(answer)
            val left = HashSet<String>()
            val right = HashSet<String>()
            pairs.forEachIndexed { i, (l, r) ->
                if (l.isEmpty() || r.isEmpty()) throw IllegalArgumentException("配对第 ${i + 1} 项缺少 leftId/rightId")
                if (!left.add(l)) throw IllegalArgumentException("配对 leftId 重复：$l")
                if (!right.add(r)) throw IllegalArgumentException("配对 rightId 重复：$r")
            }
            expected?.let {
                if (pairs.size != it) throw IllegalArgumentException("配对项数 ${pairs.size} 与 expectedCount=$it 不一致")
            }
        }
        if (type == "order") {
            val ids = standardOrderIds(answer)
            if (ids.any { it.isEmpty() }) throw IllegalArgumentException("排序答案存在空 id")
            if (ids.toSet().size != ids.size) throw IllegalArgumentException("排序答案存在重复 id")
            expected?.let {
                if (ids.size != it) throw IllegalArgumentException("排序项数 ${ids.size} 与 expectedCount=$it 不一致")
            }
        }
    }

    private fun standardMatchPairs(answer: String): List<Pair<String, String>> {
        if (answer.trimStart().startsWith("{")) {
            val o = JSONObject(answer)
            val arr = o.optJSONArray("pairs")
                ?: throw IllegalArgumentException("配对 JSON 必须包含 pairs 数组")
            return (0 until arr.length()).map { i ->
                val p = arr.optJSONObject(i)
                    ?: throw IllegalArgumentException("pairs[$i] 必须是对象")
                Pair(
                    p.optString("leftId", p.optString("left")).trim(),
                    p.optString("rightId", p.optString("right")).trim()
                )
            }
        }
        return answer.split(Regex("\\R|;|；")).filter { it.isNotBlank() }.mapIndexed { i, entry ->
            val parts = entry.split('=', '→', ':', '：')
            if (parts.size < 2 || parts[0].isBlank() || parts[1].isBlank()) {
                throw IllegalArgumentException("配对第 ${i + 1} 项缺少 leftId=rightId")
            }
            parts[0].trim() to parts[1].trim()
        }
    }

    private fun standardOrderIds(answer: String): List<String> =
        if (answer.trimStart().startsWith("[")) {
            val arr = JSONArray(answer)
            (0 until arr.length()).map { arr.optString(it).trim() }
        } else {
            answer.split(Regex("\\||,|，|;|；|\\s+")).map { it.trim() }.filter { it.isNotEmpty() }
        }

    private fun validateNonNegative(o: JSONObject, key: String) {
        if (!o.has(key)) return
        val value = o.optDouble(key, Double.NaN)
        if (!value.isFinite() || value < 0) throw IllegalArgumentException("$key 必须是有限非负数")
    }

    private fun expectedFromArray(arr: JSONArray?, name: String): Int {
        if (arr == null) throw IllegalArgumentException("$name 必须是数组")
        val ids = (0 until arr.length()).map { arr.optString(it) }
        if (ids.any { it.isBlank() } || ids.toSet().size != ids.size) {
            throw IllegalArgumentException("$name 不能含空或重复 id")
        }
        return arr.length()
    }
}
