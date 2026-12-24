package com.lytree.qbank

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.ResponseItem
import com.lytree.qbank.data.model.ResponseSpec
import com.lytree.qbank.ui.ExamActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StructuredAnswerTouchTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val db = QBankDb(ctx)
    private val suffix = System.nanoTime() % 100_000
    private val paperId = 9_987_000_000L + suffix
    private val matchQid = 9_988_000_000L + suffix
    private val orderQid = matchQid + 1
    private val device = UiDevice.getInstance(instrumentation)

    @After
    fun tearDown() {
        UiTestSync.finishMatching { it is ExamActivity && it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
        device.setOrientationNatural(); device.unfreezeRotation()
        val records = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
        }
        records.forEach { db.deleteRecord(it) }
        db.writableDatabase.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
        db.writableDatabase.execSQL("DELETE FROM questions WHERE id IN (?,?)", arrayOf(matchQid.toString(), orderQid.toString()))
        db.close(); QBankDb.closeInstance()
    }

    @Test
    fun match_and_order_complete_modify_clear_and_survive_rotation_by_touch_only() {
        seed()
        var activity = startExam()
        waitForText("配对触屏题")
        clickText("左边甲 的配对选择")
        clickText("右二")
        waitForText("已配：右二")
        clickText("左边甲 的配对选择")
        assertTrue("再次点击应取消原配对", device.findObject(UiSelector().textContains("已配：右二")).waitForExists(2500).not())
        // 取消后重新选择甲，再改配右一。
        clickText("左边甲 的配对选择")
        clickText("右一")
        waitForText("已配：右一")
        clickText("撤销")
        Thread.sleep(400)
        clickText("全部清除")

        device.setOrientationLeft(); device.waitForIdle()
        activity = UiTestSync.awaitActivity(ExamActivity::class.java, "旋转后的配对作答页") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
        waitForText("点此选择，再点右侧答案")
        Thread.sleep(900)
        val matchState = progressState(matchQid)
        assertTrue("清除后不得残留映射：$matchState", matchState == null || matchState.isBlank)

        // 通过题号输入/答题卡跳转到第二题不依赖横向滑动。
        clickView(activity, R.id.btnCard)
        waitForText("答题卡")
        device.findObject(UiSelector().text("2")).click()
        Thread.sleep(800)
        waitForText("排序触屏题")
        clickText("片段乙")
        clickText("片段甲")
        assertTrue(
            "应出现第 2 项甲的上移按钮",
            device.findObject(UiSelector().descriptionContains("上移第 2 项 片段甲")).waitForExists(4000)
        )
        clickText("上移第 2 项 片段甲")
        Thread.sleep(400)
        val ordered = progressState(orderQid)?.payload?.toString().orEmpty()
        assertTrue("上移后顺序应为甲、乙：$ordered", ordered.contains("frag-a") && ordered.indexOf("frag-a") < ordered.indexOf("frag-b"))
        clickText("移除第 1 项 片段甲")
        Thread.sleep(400)
        assertTrue("移除甲后不得残留：${progressState(orderQid)}", progressState(orderQid)?.payload?.toString()?.contains("frag-a") != true)
        UiTestSync.main { activity.finish() }
    }

    private fun seed() {
        val now = System.currentTimeMillis()
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'结构化触屏',?,0,'exam','CHINESE')", arrayOf(paperId, now))
        val matchSpec = ResponseSpec(
            kind = "match", expectedCount = 2,
            lefts = listOf(ResponseItem("l1", "左边甲"), ResponseItem("l2", "左边乙")),
            rights = listOf(ResponseItem("r1", "右一"), ResponseItem("r2", "右二"), ResponseItem("r3", "干扰右三"))
        )
        val orderSpec = ResponseSpec(
            kind = "order", expectedCount = 5,
            fragments = listOf(
                ResponseItem("frag-a", "片段甲"), ResponseItem("frag-b", "片段乙"),
                ResponseItem("frag-c", "片段丙"), ResponseItem("frag-d", "片段丁"),
                ResponseItem("frag-e", "片段戊")
            )
        )
        w.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score,response_json) VALUES(?,'match','配对触屏题','{\"pairs\":[{\"leftId\":\"l1\",\"rightId\":\"r1\"}]}','解析',2,?)",
            arrayOf(matchQid.toString(), matchSpec.toJson().toString())
        )
        w.execSQL(
            "INSERT INTO questions(id,type,stem,answer,analysis,score,response_json) VALUES(?,'order','排序触屏题','[\"frag-a\",\"frag-b\",\"frag-c\",\"frag-d\",\"frag-e\"]','解析',2,?)",
            arrayOf(orderQid.toString(), orderSpec.toJson().toString())
        )
        w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0),(?,?,1)",
            arrayOf(paperId, matchQid, paperId, orderQid))
    }

    private fun startExam(): ExamActivity {
        instrumentation.startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
                .putExtra(ExamActivity.EXTRA_NEW_SESSION, true)
        )
        return UiTestSync.awaitActivity(ExamActivity::class.java, "结构化作答页已获得焦点") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
    }

    /**
     * 新会话按 recordId + questionId 写 draft_answers；旧入口/旧记录才写 exam_progress。
     * 两种存储都读，避免测试把“新草稿路径”误判成丢答案。
     */
    private fun progressState(questionId: Long) =
        db.writableDatabase.rawQuery(
            "SELECT answers FROM exam_progress WHERE paper_id=? AND scope=''",
            arrayOf(paperId.toString())
        ).use { c ->
            if (c.moveToFirst()) {
                return@use com.lytree.qbank.data.model.ProgressAnswerEnvelope.decode(c.getString(0))
                    ?.states?.get(questionId)
            }
            val recordId = db.writableDatabase.rawQuery(
                "SELECT id FROM records WHERE paper_id=? ORDER BY id DESC LIMIT 1",
                arrayOf(paperId.toString())
            ).use { r -> if (r.moveToFirst()) r.getLong(0) else 0L }
            assertTrue("应有会话记录", recordId > 0L)
            db.writableDatabase.rawQuery(
                "SELECT answer_json FROM draft_answers WHERE record_id=? AND question_id=?",
                arrayOf(recordId.toString(), questionId.toString())
            ).use { d ->
                assertTrue("应有草稿进度", d.moveToFirst())
                com.lytree.qbank.data.model.AnswerState.fromEnvelopeJson(d.getString(0), questionId)
            }
        }

    private fun clickText(text: String) {
        val exact = device.findObject(UiSelector().text(text).clickable(true))
        val contains = device.findObject(UiSelector().textContains(text).clickable(true))
        val description = device.findObject(UiSelector().descriptionContains(text).clickable(true))
        val node = when {
            exact.waitForExists(1200) -> exact
            description.exists() -> description
            contains.exists() -> contains
            description.waitForExists(1800) -> description
            contains.waitForExists(500) -> contains
            else -> null
        }
        if (node == null) {
            val texts = ArrayList<String>()
            val root = instrumentation.uiAutomation.rootInActiveWindow
            fun collect(n: android.view.accessibility.AccessibilityNodeInfo) {
                n.text?.toString()?.takeIf { it.isNotBlank() }?.let(texts::add)
                for (i in 0 until n.childCount) n.getChild(i)?.let(::collect)
            }
            if (root != null) collect(root)
            throw AssertionError("找不到可点文本：$text；当前可见文本=$texts")
        }
        node.click()
        instrumentation.waitForIdleSync()
        Thread.sleep(350)
    }

    private fun waitForText(text: String) {
        val found = device.findObject(UiSelector().textContains(text)).waitForExists(UiTestSync.READY_TIMEOUT)
        if (!found) {
            val texts = ArrayList<String>()
            val root = instrumentation.uiAutomation.rootInActiveWindow
            fun collect(n: android.view.accessibility.AccessibilityNodeInfo) {
                n.text?.toString()?.takeIf { it.isNotBlank() }?.let(texts::add)
                for (i in 0 until n.childCount) n.getChild(i)?.let(::collect)
            }
            if (root != null) collect(root)
            throw AssertionError("等待文本超时：$text；当前可见文本=$texts")
        }
    }

    private fun clickView(activity: ExamActivity, id: Int) {
        assertTrue("页面控件实际点击 $id", UiTestSync.main { activity.findViewById<android.view.View>(id)?.performClick() == true })
        instrumentation.waitForIdleSync()
        Thread.sleep(500)
    }
}
