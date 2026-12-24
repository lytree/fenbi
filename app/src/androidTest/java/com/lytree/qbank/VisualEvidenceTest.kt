package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonScript
import com.lytree.qbank.data.model.LessonStep
import com.lytree.qbank.data.model.LessonStepType
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.LessonPlayerActivity
import org.junit.After
import org.junit.Assume
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 仅在显式 `-e visual 1` 时运行的截图采集；默认跳过，不进入常规仪器套件。
 * 先用 adb wm size/density 切换目标尺寸，再按 profile 运行并 pull Pictures/visual-evidence。
 */
@RunWith(AndroidJUnit4::class)
class VisualEvidenceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val ctx: Context = instrumentation.targetContext
    private val args: Bundle = InstrumentationRegistry.getArguments()
    private val enabled = args.getString("visual") == "1"
    private val profile = args.getString("profile") ?: "XINGCE"
    private val paperId = 9_994_555_001L
    private val qid = 9_994_555_101L
    private val device = UiDevice.getInstance(instrumentation)
    private val screen = args.getString("screen") ?: "phone"

    @After
    fun clean() {
        if (!enabled) return
        val db = QBankDb(ctx)
        runCatching {
            val ids = db.writableDatabase.rawQuery(
                "SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())
            ).use { c -> generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList() }
            ids.forEach { db.deleteRecord(it) }
            val w = db.writableDatabase
            w.execSQL("DELETE FROM exam_progress WHERE paper_id=?", arrayOf(paperId.toString()))
            w.execSQL("DELETE FROM paper_questions WHERE paper_id=?", arrayOf(paperId.toString()))
            w.execSQL("DELETE FROM papers WHERE id=?", arrayOf(paperId.toString()))
            w.execSQL("DELETE FROM lesson_inks WHERE question_id=?", arrayOf(qid.toString()))
            w.execSQL("DELETE FROM lesson_states WHERE question_id=?", arrayOf(qid.toString()))
            w.execSQL("DELETE FROM lesson_scripts WHERE question_id=?", arrayOf(qid.toString()))
            w.execSQL("DELETE FROM questions WHERE id=?", arrayOf(qid.toString()))
        }
        db.close()
        QBankDb.closeInstance()
    }

    @Test
    fun capture_subject_exam_analysis_and_lesson_pages() {
        Assume.assumeTrue("需要显式 -e visual 1", enabled)
        val sample = sample(profile)
        seed(sample)
        val activity = instrumentation.startActivitySync(
            Intent(ctx, ExamActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
        ) as ExamActivity
        waitUntil(12_000) { (field(activity, "recordId") as? Long)?.let { it > 0 } == true }
        Thread.sleep(1200)
        instrumentation.runOnMainSync {
            val options = activity.findViewById<View>(R.id.optionsBox)
            val margins = options.layoutParams as ViewGroup.MarginLayoutParams
            val resources = activity.resources
            assertEquals(resources.getDimensionPixelSize(R.dimen.fb_tree_option_pad_start), margins.marginStart)
            assertEquals(resources.getDimensionPixelSize(R.dimen.fb_content_padding_h), margins.marginEnd)
            assertEquals(resources.getDimensionPixelSize(R.dimen.fb_space_12), margins.bottomMargin)
            val parent = options.parent as View
            assertTrue(options.left >= margins.leftMargin)
            assertTrue(parent.width - options.right >= margins.rightMargin)
            val group = activity.findViewById<View>(R.id.groupRoot)
            if (group?.isShown == true) {
                val question = group.findViewById<View>(R.id.questionPane)
                val divider = group.findViewById<View>(R.id.groupHandle)
                val material = group.findViewById<View>(R.id.materialHeader)
                val materialScroll = group.findViewById<View>(R.id.materialScroll)
                assertTrue(material.bottom <= materialScroll.top)
                assertTrue(materialScroll.bottom <= divider.top)
                assertTrue(divider.bottom <= question.top)
            }
            val favorite = activity.findViewById<View>(R.id.btnFavoriteTop)
            if (favorite.isShown) {
                val previous = favorite.isSelected
                assertFalse(activity.findViewById<View>(R.id.btnFavorite).isShown)
                favorite.performClick()
                assertEquals(!previous, favorite.isSelected)
                favorite.performClick()
                assertEquals(previous, favorite.isSelected)
            }
        }
        screenshot("$screen-${profile.lowercase()}-exam")

        instrumentation.runOnMainSync {
            ExamActivity::class.java.getDeclaredField("reciteMode").apply { isAccessible = true }
                .setBoolean(activity, true)
            ExamActivity::class.java.getDeclaredMethod("refreshCards").apply { isAccessible = true }
                .invoke(activity)
        }
        Thread.sleep(900)
        // 真人上滑直到解析正文进入视野，避免只是把折叠的解析标题拍进去。
        repeat(3) {
            device.swipe(
                device.displayWidth / 2,
                (device.displayHeight * 0.75f).toInt(),
                device.displayWidth / 2,
                (device.displayHeight * 0.3f).toInt(),
                12
            )
            Thread.sleep(300)
        }
        Thread.sleep(500)
        screenshot("$screen-${profile.lowercase()}-analysis")
        activity.finish()
        Thread.sleep(500)

        if (profile == "XINGCE") {
            val lesson = instrumentation.startActivitySync(
                Intent(ctx, LessonPlayerActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(LessonPlayerActivity.EXTRA_QUESTION_ID, qid)
                    .putExtra(LessonPlayerActivity.EXTRA_RECORD_ID, 0L)
                    .putExtra(LessonPlayerActivity.EXTRA_ALLOW_ANSWERS, true)
            ) as LessonPlayerActivity
            Thread.sleep(1200)
            screenshot("$screen-lesson-step")
            if (screen == "tablet") {
                instrumentation.runOnMainSync { lesson.findViewById<View>(R.id.btnLayoutMode).performClick() }
                Thread.sleep(700)
                screenshot("$screen-lesson-original")
                instrumentation.runOnMainSync { lesson.findViewById<View>(R.id.btnLayoutMode).performClick() }
                Thread.sleep(700)
                screenshot("$screen-lesson-script")
            }
            instrumentation.runOnMainSync { lesson.findViewById<View>(R.id.btnContents).performClick() }
            Thread.sleep(900)
            screenshot("$screen-lesson-catalog")
            device.pressBack()
            Thread.sleep(500)
            instrumentation.runOnMainSync { lesson.findViewById<View>(R.id.btnBookmark).performClick() }
            Thread.sleep(500)
            screenshot("$screen-lesson-bookmark")
            lesson.finish()
        }
    }

    private fun seed(sample: Sample) {
        val db = QBankDb(ctx)
        val w = db.writableDatabase
        w.execSQL(
            "INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,?,?,0,'exam',?)",
            arrayOf(paperId, "${sample.title} · 视觉验收", System.currentTimeMillis(), profile)
        )
        w.execSQL(
            """INSERT INTO questions(id,type,stem,material,options,answer,analysis,score,subject,response_json)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            arrayOf(
                qid.toString(), sample.type, sample.stem, sample.material, sample.options,
                sample.answer, sample.analysis, 4, sample.subject, sample.responseJson
            )
        )
        w.execSQL(
            "INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,0)",
            arrayOf(paperId, qid)
        )
        val steps = listOf(
            LessonStep(
                "s1", LessonStepType.CONDITION, "审题：先找限制条件", sample.stem.take(180),
                isKeyPoint = true,
                script = "先圈出年份和“同比增速”；题目问的是 2023 年，注意表格给的是 2023/2024 两列。"
            ),
            LessonStep(
                "s2", LessonStepType.ANALYSIS, "关键关系", sample.analysis,
                isKeyPoint = true,
                script = "把同比增长率与“增速比上年提高的百分点”分开：先求去年增速，再换算成答案。"
            ),
            LessonStep(
                "s3", LessonStepType.ANSWER, "结论与易错点",
                "答案：${sample.answer.take(80)}\n\n检查单位、范围和题目问法，避免把“不正确”看成“正确”。",
                showAnswer = true,
                script = "点出正确项后，再逐个说明错误项为什么错，提醒单位与范围陷阱。"
            ),
            LessonStep(
                "s4", LessonStepType.FREE, "举一反三",
                "把条件中的数字替换后，再独立完成一次；主观题需对照评分要点由本人确认最终分数。",
                script = "最后留一道同类变式，要求学生独立口述步骤，不直接给答案。"
            )
        )
        val question = db.getQuestion(qid)
        db.upsertLessonScript(
            LessonScript(
                questionId = qid,
                contentVersion = question?.let { com.lytree.qbank.engine.LessonScripts.contentFingerprint(it) } ?: "",
                steps = steps,
                updatedAt = System.currentTimeMillis()
            )
        )
        db.close()
        QBankDb.closeInstance()
    }

    private fun screenshot(name: String) {
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "$name.png")
            put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(
                android.provider.MediaStore.Images.Media.RELATIVE_PATH,
                android.os.Environment.DIRECTORY_PICTURES + "/visual-evidence"
            )
        }
        val uri = ctx.contentResolver.insert(
            android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values
        ) ?: return
        ctx.contentResolver.openOutputStream(uri)?.use { out ->
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
    }

    private fun field(activity: ExamActivity, name: String): Any? =
        ExamActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(activity)

    private fun waitUntil(timeout: Long, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeout
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        error("等待超时")
    }

    private data class Sample(
        val title: String,
        val subject: String,
        val type: String,
        val stem: String,
        val material: String,
        val options: String?,
        val answer: String,
        val analysis: String,
        val responseJson: String? = null
    )

    private fun sample(profile: String): Sample = when (profile) {
        "MATH" -> Sample(
            "数学", "数量关系", "single",
            "已知函数 \$f(x)=x^2-4x+3\$，则 \$f(x)\$ 在区间 \$[0,3]\$ 上的最小值为：",
            "",
            """[{"key":"A","text":"${'$'}-1${'$'}"},{"key":"B","text":"${'$'}0${'$'}"},{"key":"C","text":"${'$'}3${'$'}"},{"key":"D","text":"${'$'}4${'$'}"}]""",
            "A",
            "配方得 \$f(x)=(x-2)^2-1\$。对称轴 \$x=2\$ 位于区间内，因此最小值为 \$f(2)=-1\$。注意端点 \$f(0)=3\$、\$f(3)=0\$ 都不是最小值。"
        )
        "SHENLUN" -> Sample(
            "申论", "归纳概括", "subjective",
            "根据给定材料，概括基层政务服务数字化转型中的主要问题，并提出改进建议。要求：全面、准确、有条理，不超过 300 字。",
            "材料一\n\n某街道服务大厅引入自助终端后，窗口数量减少，但老年人不会操作，仍需排队。部分系统数据不能共享，群众需重复提交证明。\n\n材料二\n\n工作人员表示，多个平台分别考核，重复录入增加负担；线上预约与现场取号规则不一致，导致高峰时段拥堵。",
            null,
            "问题：数字鸿沟、数据壁垒、重复录入、预约规则不一致。建议：保留人工窗口、开展助老服务、推进数据共享、统一预约与取号规则、优化考核。",
            "评分要点：覆盖四类问题并给出对应措施；表达有条理；字数符合要求。AI 只能提出建议分，最终分数必须由用户确认。",
            """{"version":1,"kind":"text","inputModes":["text"],"maxChars":300,"minChars":80}"""
        )
        "CHINESE" -> Sample(
            "语文", "古诗文默写", "fill",
            "补写出下列句子中的空缺部分：（1）《劝学》中强调积累重要性的两句是“____，____”。（2）《师说》中说明择师标准的句子是“____，____”。",
            "", null,
            "不积跬步||无以至千里||道之所存||师之所存也",
            "注意“跬”“至”的写法；每空独立判定，错字、漏字该空不得分。",
            """{"version":1,"kind":"blanks","expectedCount":4}"""
        )
        "ENGLISH" -> Sample(
            "英语", "完形填空", "single",
            "Choose the best option: The committee will ____ the proposal after collecting more evidence.",
            "",
            """[{"key":"A","text":"review"},{"key":"B","text":"revise"},{"key":"C","text":"ignore"},{"key":"D","text":"postpone"}]""",
            "A",
            "review 意为“审查、评估”，与收集更多证据后讨论提案的语境相符。"
        )
        else -> Sample(
            "行测", "资料分析", "single",
            "2024 年某省高新技术产业产值同比增长 12.5%，增速比上年提高 2.3 个百分点。问：2023 年该省高新技术产业产值增速约为多少？",
            "| 指标 | 2023 年 | 2024 年 |\n|---|---:|---:|\n| 高新技术产业产值（亿元） | 8200 | 9225 |\n| 同比增速 | 10.2% | 12.5% |",
            """[{"key":"A","text":"8.7%"},{"key":"B","text":"10.2%"},{"key":"C","text":"12.5%"},{"key":"D","text":"14.8%"}]""",
            "B",
            "2024 年增速比上年提高 2.3 个百分点，因此 2023 年增速为 12.5%−2.3%=10.2%。百分点加减直接计算，不要再除以增长率。"
        )
    }
}
