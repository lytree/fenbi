package com.lytree.qbank.ui.calculation

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 自定义题型历史：标准 / 幂运算各最多 8 条，相同配置去重、最新在前。
 */
class CustomSpecHistoryStore(context: Context) {

    private val prefs = context.getSharedPreferences("calc_prefs", Context.MODE_PRIVATE)

    fun loadStandard(): List<CustomSpec.Standard> =
        load().filterIsInstance<CustomSpec.Standard>()

    fun loadPower(): List<CustomSpec.Power> =
        load().filterIsInstance<CustomSpec.Power>()

    fun add(spec: CustomSpec) {
        val list = load().filter { it != spec }.toMutableList()
        list.add(0, spec)
        while (list.size > LIMIT) list.removeAt(list.lastIndex)
        val array = JSONArray()
        list.forEach { array.put(write(it)) }
        prefs.edit().putString(KEY, array.toString()).apply()
    }

    private fun load(): List<CustomSpec> {
        val raw = prefs.getString(KEY, null) ?: return emptyList()
        return runCatching {
            val array = JSONArray(raw)
            buildList {
                for (i in 0 until array.length()) {
                    parse(array.optJSONObject(i) ?: continue)?.let { add(it) }
                }
            }
        }.getOrDefault(emptyList())
    }

    private fun write(spec: CustomSpec): JSONObject = when (spec) {
        is CustomSpec.Standard -> JSONObject().apply {
            put("type", "standard")
            put("firstDigits", spec.firstDigits)
            put("operators", JSONArray(spec.operators.map { it.name }))
            put("secondMode", when (val second = spec.second) {
                is SecondOperand.Digits -> "digits"
                is SecondOperand.Fixed -> "fixed"
                is SecondOperand.Range -> "range"
            })
            when (val second = spec.second) {
                is SecondOperand.Digits -> put("secondDigits", second.digits)
                is SecondOperand.Fixed -> put("secondFixed", second.value)
                is SecondOperand.Range -> {
                    put("secondMin", second.min)
                    put("secondMax", second.max)
                }
            }
        }

        is CustomSpec.Power -> JSONObject().apply {
            put("type", "power")
            put("baseDigits", spec.baseDigits)
            spec.baseMin?.let { put("baseMin", it) }
            spec.baseMax?.let { put("baseMax", it) }
            put("modes", JSONArray(spec.modes.map { it.name }))
        }
    }

    private fun parse(json: JSONObject): CustomSpec? = runCatching {
        when (json.optString("type")) {
            "standard" -> {
                val operators = json.optJSONArray("operators")?.let { array ->
                    buildSet {
                        for (i in 0 until array.length()) {
                            runCatching { add(enumValueOf<CustomOperator>(array.getString(i))) }
                        }
                    }
                } ?: setOf(CustomOperator.PLUS)
                val second = when (json.optString("secondMode")) {
                    "fixed" -> SecondOperand.Fixed(json.optInt("secondFixed", 2))
                    "range" -> SecondOperand.Range(
                        json.optInt("secondMin", 10),
                        json.optInt("secondMax", 99)
                    )

                    else -> SecondOperand.Digits(json.optInt("secondDigits", 2))
                }
                CustomSpec.Standard(
                    firstDigits = json.optInt("firstDigits", 2),
                    operators = operators.ifEmpty { setOf(CustomOperator.PLUS) },
                    second = second
                )
            }

            "power" -> {
                val modes = json.optJSONArray("modes")?.let { array ->
                    buildSet {
                        for (i in 0 until array.length()) {
                            runCatching { add(enumValueOf<PowerMode>(array.getString(i))) }
                        }
                    }
                } ?: setOf(PowerMode.SQUARE)
                CustomSpec.Power(
                    baseDigits = json.optInt("baseDigits", 2),
                    baseMin = if (json.has("baseMin")) json.optInt("baseMin") else null,
                    baseMax = if (json.has("baseMax")) json.optInt("baseMax") else null,
                    modes = modes.ifEmpty { setOf(PowerMode.SQUARE) }
                )
            }

            else -> null
        }
    }.getOrNull()

    private companion object {
        const val KEY = "custom_spec_history"
        const val LIMIT = 8
    }
}
