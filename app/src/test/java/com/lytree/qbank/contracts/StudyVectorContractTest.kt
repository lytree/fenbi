package com.lytree.qbank.contracts

import com.lytree.qbank.data.cloud.StudyContract
import com.lytree.qbank.engine.StudyMonotonicTimer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class StudyVectorContractTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))){it.parentFile}
        .first { File(it,"tools/contracts/study-vectors.json").isFile }
    private val catalog = JSONObject(File(root,"tools/contracts/study-vectors.json").readText())
    @Test fun wireExamples() {
        assertTrue(StudyContract.supports(JSONObject().put("studyFeatures",catalog.getJSONObject("capability"))))
        assertFalse(StudyContract.supports(JSONObject()))
        val sessions=catalog.getJSONArray("sessions")
        for(i in 0 until sessions.length()) {
            val vector=sessions.getJSONObject(i)
            assertEquals(vector.getString("id"),vector.getBoolean("valid"),
                StudyContract.isGid(vector.getString("gid")) && StudyContract.validPayload(vector.getJSONObject("payload")))
        }
    }
    @Test fun timeoutAndDateBoundaryVectors() {
        val rules=catalog.getJSONObject("rules")
        val timeout=rules.getJSONArray("timeout")
        for(i in 0 until timeout.length()) {
            val v=timeout.getJSONObject(i)
            val over=!v.isNull("durationMs") && !v.isNull("targetMs") && v.getLong("targetMs")>0 && v.getLong("durationMs")>v.getLong("targetMs")
            assertEquals(v.getBoolean("over"),over)
        }
        val days=rules.getJSONArray("day")
        for(i in 0 until days.length()) {
            val v=days.getJSONObject(i)
            val format=SimpleDateFormat("yyyy-MM-dd",Locale.ROOT).apply {timeZone=TimeZone.getTimeZone(v.getString("zoneId"))}
            assertEquals(v.getString("day"),format.format(Date(v.getLong("finishedAt"))))
        }
    }
    @Test fun monotonicPrototypePreservesSubsecondSegmentsAndPause() {
        val v=catalog.getJSONObject("rules").getJSONArray("pace").getJSONObject(0)
        var now=0L
        val timer=StudyMonotonicTimer { now }
        val segments=v.getJSONArray("segments")
        for(i in 0 until segments.length()) {
            val seg=segments.getJSONObject(i)
            timer.switchTo(seg.getString("module"))
            now += seg.getLong("durationMs")
        }
        timer.switchTo(null)
        now += 500000
        val actual=timer.snapshot()
        val expected=v.getJSONObject("expected")
        assertEquals(expected.getLong("A"),actual["A"])
        assertEquals(expected.getLong("B"),actual["B"])
        assertEquals(expected.getLong("activeMs"),actual.values.sum())
    }
    @Test fun wordSnapshotRevisionAndErrorPair() {
        val v=catalog.getJSONObject("rules").getJSONArray("contrast").getJSONObject(0)
        val actual=v.getString("answerId")==v.getString("selectedId")
        val expected=v.getJSONObject("expected")
        assertEquals(expected.getBoolean("correct"),actual)
        assertEquals(expected.getString("confusionKey"),v.getString("answerId")+"→"+v.getString("selectedId"))
        assertEquals(expected.getInt("snapshotRev"),v.getInt("contentRev"))
    }
}
