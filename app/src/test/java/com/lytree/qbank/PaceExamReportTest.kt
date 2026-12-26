package com.lytree.qbank

import com.lytree.qbank.engine.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class PaceExamReportTest {
    private fun fixture(): JSONObject {
        val root = System.getProperty("qbank.workspaceRoot") ?: error("qbank.workspaceRoot is required")
        return JSONObject(File(root, "tools/contracts/study-pace-report-vectors.json").readText())
    }
    private fun parseParent(value: JSONObject?) = value?.let { parent ->
        val answers = parent.getJSONArray("answers")
        PaceReportParent(parent.getString("recordGid"), parent.optBoolean("deleted"), List(answers.length()) { i ->
            val a = answers.getJSONObject(i)
            PaceLatestAnswer(a.getInt("position"), a.getString("questionGid"),
                if (a.isNull("answered")) null else a.getBoolean("answered"),
                if (a.isNull("correct")) null else a.getBoolean("correct"),
                a.optBoolean("partial"), a.optBoolean("pending"), a.optBoolean("pendingReview"),
                if (a.isNull("rev")) null else a.getInt("rev"))
        })
    }

    @Test fun sharedReportVectorsMatchAndFrozenTimingIsNeverMutated() {
        val fixture = fixture()
        val result = fixture.getJSONObject("result")
        val original = result.toString()
        val cases = fixture.getJSONArray("cases")
        repeat(cases.length()) { i ->
            val c = cases.getJSONObject(i)
            val parent = parseParent(c.optJSONObject("parent"))
            val report = PaceExamReportRules.build(result, parent)
            val expected = c.optJSONObject("expected")
            if (expected == null) {
                assertNull(c.getString("id"), report)
            } else {
                assertNotNull(c.getString("id"), report)
                assertTrue(c.getString("id") + "\nexpected: " + expected + "\nactual: " + report!!.toJson(),
                    report.toJson().similar(expected))
            }
            assertEquals(original, result.toString())
        }
    }

    @Test fun tombstoneOrAbsentParentHidesReport() {
        val f = fixture()
        val parent = parseParent(f.getJSONArray("cases").getJSONObject(0).getJSONObject("parent"))
        assertNull(PaceExamReportRules.build(JSONObject().put("schemaVersion", 1).put("deletedAt", 1798301101000L), parent))
        assertNull(PaceExamReportRules.build(f.getJSONObject("result"), null))
    }

    @Test fun mismatchedTimingIdentityRejected() {
        val f = fixture()
        val invalid = f.getJSONObject("result")
        val parent = parseParent(f.getJSONArray("cases").getJSONObject(0).getJSONObject("parent"))
        invalid.getJSONArray("itemTimes").getJSONObject(1).put("questionGid", "altered")
        try {
            PaceExamReportRules.build(invalid, parent)
            fail("Should reject mismatched timing mapping")
        } catch (_: IllegalArgumentException) {}
    }
}
