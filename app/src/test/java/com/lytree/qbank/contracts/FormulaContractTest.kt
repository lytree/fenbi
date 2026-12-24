package com.lytree.qbank.contracts

import com.lytree.qbank.data.formula.FormulaAsset
import com.lytree.qbank.data.formula.FormulaKey
import com.lytree.qbank.data.formula.FormulaRequest
import com.lytree.qbank.ui.render.LatexSegment
import com.lytree.qbank.ui.render.LatexSegmenter
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 公式键与定界符对拍（docs/25 §3.1、TR-6.1）。
 *
 * 共享向量 `tools/contracts/formula-vectors.json` 由 Node 生成，
 * 这里逐条用 Kotlin 实现重算：任何一端改了版本、字号、规范化规则或定界符行为都会失败。
 */
class FormulaContractTest {

    private val root = File(requireNotNull(System.getProperty("qbank.workspaceRoot")) {
        "qbank.workspaceRoot must be set by app/build.gradle.kts"
    })

    private val catalog by lazy {
        JSONObject(File(root, "tools/contracts/formula-vectors.json").readText(Charsets.UTF_8))
    }

    @Test
    fun constants_match_shared_catalog() {
        assertEquals(catalog.getInt("schemaVersion"), FormulaKey.SCHEMA_VERSION)
        assertEquals(catalog.getString("renderer"), FormulaKey.RENDERER_NAME)
        assertEquals(catalog.getString("rendererVersion"), FormulaKey.RENDERER_VERSION)
        assertEquals(catalog.getInt("fontSize"), FormulaKey.FONT_SIZE)
        assertEquals(catalog.getInt("padding"), FormulaKey.PADDING)
        assertEquals(catalog.getDouble("strokeWidth"), FormulaKey.STROKE_WIDTH, 1e-9)
    }

    @Test
    fun all_key_vectors_match_kotlin_keys() {
        val cases = catalog.getJSONArray("cases")
        assertTrue(cases.length() >= 20)
        var checked = 0
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val id = case.getString("id")
            if (!case.has("key")) continue
            checked++
            val tex = case.getString("tex")
            val display = case.getBoolean("display")
            assertEquals("$id light key", case.getString("key"), FormulaKey.of(tex, display))
            assertEquals(
                "$id dark key",
                case.getString("darkKey"),
                FormulaKey.of(tex, display, FormulaKey.THEME_DARK)
            )
            if (case.has("secondKey")) {
                val secondTex = case.getString("secondTex")
                val secondDisplay = case.getBoolean("secondDisplay")
                assertEquals(
                    "$id second key",
                    case.getString("secondKey"),
                    FormulaKey.of(secondTex, secondDisplay)
                )
                assertEquals(
                    "$id second dark key",
                    case.getString("secondDarkKey"),
                    FormulaKey.of(secondTex, secondDisplay, FormulaKey.THEME_DARK)
                )
            }
            if (case.has("normalizedTex")) {
                assertEquals("$id normalized tex", case.getString("normalizedTex"), FormulaKey.normalize(tex))
            }
        }
        assertTrue("向量里应至少有一半带键", checked >= 10)
    }

    @Test
    fun delimiter_vectors_match_android_segmenter() {
        val cases = catalog.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            if (!case.has("formulas")) continue
            val id = case.getString("id")
            val input = case.getString("input")
            val expected = case.getInt("formulas")
            val actual = LatexSegmenter.split(input).count { it is LatexSegment.Math }
            assertEquals("$id formula count", expected, actual)
        }
    }

    @Test
    fun extracted_tex_matches_shared_vectors() {
        val cases = catalog.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            if (!case.has("tex")) continue
            val id = case.getString("id")
            val math = LatexSegmenter.split(case.getString("input"))
                .filterIsInstance<LatexSegment.Math>()
            assertTrue("$id 应至少切出一个公式", math.isNotEmpty())
            assertEquals("$id first tex", case.getString("tex"), math[0].latex)
            assertEquals("$id first display", case.getBoolean("display"), math[0].display)
            if (case.has("secondTex")) {
                assertTrue("$id 应切出第二个公式", math.size >= 2)
                assertEquals("$id second tex", case.getString("secondTex"), math[1].latex)
                assertEquals(
                    "$id second display",
                    case.getBoolean("secondDisplay"),
                    math[1].display
                )
            }
        }
    }

    @Test
    fun canonical_line_order_is_stable() {
        val canonical = FormulaKey.canonical("x^2", display = false, theme = FormulaKey.THEME_LIGHT)
        assertEquals(
            listOf(
                "qbank.formula.v1",
                "renderer=ratex-svg@0.1.16",
                "theme=light",
                "display=false",
                "fontSize=40",
                "padding=0",
                "strokeWidth=1.5",
                "tex=x^2",
            ),
            canonical.split("\n")
        )
    }

    @Test
    fun normalization_does_not_change_tex_semantics() {
        assertEquals("a+b", FormulaKey.normalize("  a+b  "))
        assertEquals("a\nb", FormulaKey.normalize("a\r\nb"))
        assertEquals("a\nb", FormulaKey.normalize("a\rb"))
        assertEquals(FormulaKey.of("a+b", false), FormulaKey.of("\r\n a+b \r\n", false))
    }

    @Test
    fun invalid_theme_is_rejected() {
        var failed = false
        try {
            FormulaKey.of("x", false, "sepia")
        } catch (_: IllegalArgumentException) {
            failed = true
        }
        assertTrue(failed)
    }

    @Test
    fun request_key_matches_formula_key() {
        val request = FormulaRequest("\\frac{1}{2}", display = true, theme = FormulaKey.THEME_DARK)
        assertEquals(FormulaKey.of("\\frac{1}{2}", true, FormulaKey.THEME_DARK), request.key)
    }

    @Test
    fun asset_with_wrong_key_is_rejected() {
        val json = JSONObject()
            .put("key", "0".repeat(64))
            .put("tex", "x^2")
            .put("display", false)
            .put("theme", "light")
            .put("status", "ready")
            .put("widthEm", 1.2)
            .put("heightEm", 0.9)
            .put("depthEm", 0.2)
        assertNull(FormulaAsset.fromJson(json))
    }

    @Test
    fun asset_metadata_is_validated() {
        val key = FormulaKey.of("x^2", false)
        fun asset(width: Double, height: Double, depth: Double, status: String = "ready") = JSONObject()
            .put("key", key)
            .put("tex", "x^2")
            .put("display", false)
            .put("theme", "light")
            .put("status", status)
            .put("widthEm", width)
            .put("heightEm", height)
            .put("depthEm", depth)

        val ok = FormulaAsset.fromJson(asset(1.2, 0.9, 0.2))!!
        assertTrue(ok.usable)
        assertEquals(0.7f, ok.baselineEm, 1e-6f)
        // 负宽、零高、深度大于总高、非 ready 状态都不可用
        assertFalse(FormulaAsset.fromJson(asset(-1.0, 0.9, 0.2))!!.usable)
        assertFalse(FormulaAsset.fromJson(asset(1.2, 0.0, 0.0))!!.usable)
        assertFalse(FormulaAsset.fromJson(asset(1.2, 0.9, 1.5))!!.usable)
        assertFalse(FormulaAsset.fromJson(asset(1.2, 0.9, 0.2, status = "error"))!!.usable)
        // 超大尺寸直接拒绝整条
        assertNull(FormulaAsset.fromJson(asset(99999.0, 0.9, 0.2)))
        // NaN / 无穷大即使绕过 JSON 也必须判为不可用
        assertFalse(
            FormulaAsset(
                key = key,
                tex = "x^2",
                display = false,
                theme = "light",
                status = "ready",
                svgUrl = null,
                widthEm = Float.NaN,
                heightEm = 0.9f,
                depthEm = 0.2f,
            ).usable
        )
        assertFalse(
            FormulaAsset(
                key = key,
                tex = "x^2",
                display = false,
                theme = "light",
                status = "ready",
                svgUrl = null,
                widthEm = 1.2f,
                heightEm = Float.POSITIVE_INFINITY,
                depthEm = 0.2f,
            ).usable
        )
    }

    @Test
    fun key_validator_only_accepts_lowercase_hex() {
        assertTrue(FormulaKey.isValid("a".repeat(64)))
        assertFalse(FormulaKey.isValid("A".repeat(64)))
        assertFalse(FormulaKey.isValid("a".repeat(63)))
        assertFalse(FormulaKey.isValid("../../etc/passwd"))
        assertFalse(FormulaKey.isValid(null))
    }
}
