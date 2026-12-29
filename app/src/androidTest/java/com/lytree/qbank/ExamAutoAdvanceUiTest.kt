package com.lytree.qbank

import android.content.Context
import android.content.Intent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import androidx.viewpager2.widget.ViewPager2
import com.lytree.qbank.data.db.DbWrites
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.ui.ExamActivity
import com.lytree.qbank.ui.layout.SplitPaneController
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic local paper only; exercise actual option taps, pager, and split controller. */
@RunWith(AndroidJUnit4::class)
class ExamAutoAdvanceUiTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val paperId = 9_987_820_001L
    private val first = paperId + 100L

    @Test fun completionAdvancesOrdinaryPagerAndListButNeverLeftRightSplit() {
        val db = QBankDb(context)
        val prefs = context.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val previousAuto = prefs.all["auto_next"]
        val previousBrowse = prefs.all["multi_browse"]
        val previousTablet = prefs.all["tablet_split_seen"]
        var activity: ExamActivity? = null
        try {
            prefs.edit().remove("auto_next").putBoolean("multi_browse", false)
                .putBoolean("tablet_split_seen", true).commit()
            seed(db)
            val a = instrumentation.startActivitySync(Intent(context, ExamActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ExamActivity.EXTRA_PAPER_ID, paperId)
                .putExtra(ExamActivity.EXTRA_NEW_SESSION, true)) as ExamActivity
            activity = a
            UiTestSync.awaitActivity(ExamActivity::class.java, "新会话作答窗口已获得焦点") { it.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId }
            UiTestSync.await("新会话记录已建立") { onUi { (field(a, "recordId") as Long) > 0L && a.hasWindowFocus() } }
            val record = field(a, "recordId") as Long
            captureSplitEvidence("reference-answer-single")
            val forwardAuto = watchMotion(a, a, +1)
            click("甲一")
            waitUntil("single moved to judgment question") { field(a, "currentPos") == 1 }
            assertMotion(a, forwardAuto, "auto next enters from right")
            assertDraft(db, record, first, "A")
            click("甲二")
            waitUntil("judgment moved to multiple choice") { field(a, "currentPos") == 2 }
            assertDraft(db, record, first + 1, "A")
            click("甲三")
            Thread.sleep(750)
            assertEquals("multiselect remains editable", 2, field(a, "currentPos"))
            assertDraft(db, record, first + 2, "A")
            assertTrue("pager moved rather than only changing position",
                onUi { a.findViewById<ViewPager2>(R.id.pager).currentItem >= 2 })

            // Test both an intra-material move and crossing from a shared material page
            // to the following independent question in ordinary single-question browsing.
            val forwardJump = watchMotion(a, a, +1)
            onUi { method(a, "jumpTo", 3) }
            assertMotion(a, forwardJump, "manual forward enters from right")
            Thread.sleep(400)
            click("甲四")
            waitUntil("within material group next question") { field(a, "currentPos") == 4 }
            assertDraft(db, record, first + 3, "A")
            click("甲五")
            waitUntil("cross material group to independent question") { field(a, "currentPos") == 5 }
            assertDraft(db, record, first + 4, "A")

            onUi { method(a, "setBrowseMode", true); method(a, "jumpTo", 0) }
            Thread.sleep(500)
            captureSplitEvidence("reference-answer-list")
            click("乙一")
            waitUntil("ordinary list advances") { field(a, "currentPos") == 1 }
            assertDraft(db, record, first, "B")

            onUi { method(a, "jumpTo", 3) }
            Thread.sleep(500)
            val expand = device.findObject(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnMaterialExpand").clickable(true))
            if (expand.waitForExists(3000)) expand.click()
            else {
                // This viewport can collapse the shared group affordance; use its exact controller entry.
                onUi {
                    val qs = field(a, "questions") as List<*>
                    val q = qs[3]!!
                    a.javaClass.getDeclaredMethod("showMaterialPopup", q.javaClass).apply { isAccessible = true }.invoke(a, q)
                }
            }
            waitUntil("left-right split visible") { onUi { a.findViewById<View>(R.id.splitBody).visibility == View.VISIBLE } }
            assertTrue("split contains multiple questions", (field(a, "splitPane") as SplitPaneController).groupSize >= 2)
            captureSplitEvidence("reference-answer-split")
            clickSplitOption(a,"乙四")
            Thread.sleep(800)
            assertEquals("left-right split retains question after selection", 3, field(a, "currentPos"))
            assertDraft(db, record, first + 3, "B")
            assertTrue(onUi { a.findViewById<View>(R.id.splitBody).visibility == View.VISIBLE })
            val controller = field(a, "splitPane") as SplitPaneController
            val left = a.findViewById<View>(R.id.splitMaterialScroll)
            val leftY = onUi { left.scrollY }
            val splitForward = watchMotion(a, controller, +1, left)
            onUi { controller.showQuestion(4) }
            waitUntil("manual navigation in split remains available") { field(a, "currentPos") == 4 }
            assertMotion(a, splitForward, "split right pane enters from right")
            onUi { assertEquals("same-group jump retains material scroll", leftY, left.scrollY) }
            awaitSplitLocated(a,1)
            clickSplitOption(a,"乙五")
            Thread.sleep(800)
            assertEquals("last material item stays on same question", 4, field(a, "currentPos"))
            assertDraft(db, record, first + 4, "B")
            val splitBack = watchMotion(a, controller, -1, left)
            onUi { controller.showQuestion(3) }
            assertMotion(a, splitBack, "split backwards enters from left")
            awaitSplitLocated(a,0)
            // Same-question navigation must not restart the animation.
            val same = watchMotion(a, controller, +1, left)
            onUi { controller.showQuestion(3) }
            Thread.sleep(300)
            stopWatch(a, same)
            assertFalse("same-question split jump must not animate", same.observed.get())
            // The final page must not expose a whole-paper submit/card footer in split mode.
            val split = field(a, "splitPane") as SplitPaneController
            onUi { split.showQuestion(5) }
            awaitSplitLocated(a,0)
            UiTestSync.await("last split question visible") {
                device.findObject(UiSelector().text("甲六")).exists()
            }
            captureSplitEvidence("split-final-no-footer")
            onUi {
                val scroll = split.javaClass.getDeclaredMethod("currentScroll").apply { isAccessible = true }
                    .invoke(split) as androidx.core.widget.NestedScrollView
                val footer = scroll.findViewById<View>(R.id.examEnd)
                assertEquals("no submit/card footer on last split question", View.GONE, footer.visibility)
                val q = (field(a, "questions") as List<*>)[5]!!
                a.javaClass.getDeclaredMethod("startInkFor", q.javaClass).apply { isAccessible = true }.invoke(a,q)
            }
            UiTestSync.await("split ink overlay visible") { onUi { field(a, "inkMode") == true } }
            captureSplitEvidence("split-ink-inset")
            onUi {
                val close = a.findViewById<View>(R.id.btnInkClose)
                val clear = a.findViewById<View>(R.id.btnInkClear)
                val back = a.findViewById<View>(R.id.btnExamBack)
                val density = a.resources.displayMetrics.density
                val closePos = IntArray(2); close.getLocationOnScreen(closePos)
                val clearPos = IntArray(2); clear.getLocationOnScreen(clearPos)
                val overlay = a.findViewById<View>(R.id.inkBar)
                val barPos = IntArray(2); overlay.getLocationOnScreen(barPos)
                assertTrue("edge tools inset from screen edges", closePos[0] > barPos[0] && clearPos[0]+clear.width < barPos[0]+overlay.width)
                assertTrue("48dp hit targets retained", close.width >= (48*density).toInt() && clear.width >= (48*density).toInt())
                assertFalse("underlying back disabled while annotating", back.isEnabled)
                assertTrue("close annotation", close.performClick())
                assertEquals(false, field(a, "inkMode"))
                // Reproduce a rapid second tap directed at the newly revealed back control.
                back.performClick()
                assertTrue("rapid tap must not close split", split.isOpen)
                assertFalse(a.isFinishing)
            }
            // A real touch on the moved close control must also preserve the current split view.
            onUi {
                val q = (field(a, "questions") as List<*>)[5]!!
                a.javaClass.getDeclaredMethod("startInkFor", q.javaClass).apply { isAccessible = true }.invoke(a,q)
            }
            UiTestSync.await("annotation reopened") { onUi { field(a, "inkMode") == true } }
            val closePoint = onUi {
                val close = a.findViewById<View>(R.id.btnInkClose)
                val xy = IntArray(2); close.getLocationOnScreen(xy)
                Pair(xy[0] + close.width/2, xy[1] + close.height/2)
            }
            assertTrue("physical tap on close annotation", device.click(closePoint.first, closePoint.second))
            UiTestSync.await("physical tap closes annotation only") { onUi { field(a, "inkMode") == false && split.isOpen } }
            Thread.sleep(550)
            onUi { assertTrue("deliberate exit still works", a.findViewById<View>(R.id.btnExamBack).performClick()) }
            UiTestSync.await("split closed intentionally") { onUi { !split.isOpen } }
            onUi { method(a, "setBrowseMode", false); method(a, "jumpTo", 5) }
            Thread.sleep(450)
            click("甲六")
            Thread.sleep(800)
            assertEquals("last question does not submit or move", 5, field(a, "currentPos"))
            assertEquals(false, field(a, "submitted"))
            assertDraft(db, record, first + 5, "A")
            // Normal single-question mode submits from its separate answer-card/summary entry.
            // Do not mistake an off-screen, recycled footer for the active question view.
            assertTrue("normal answer card remains available", UiTestSync.visible(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnCard"), "normal answer card").click())
            UiTestSync.visible(UiSelector().resourceId("${UiTestSync.targetPackage}:id/btnSubmit"), "normal answer-card submit button")
            captureSplitEvidence("reference-answer-card")
        } finally {
            activity?.let { UiTestSync.finishMatching { candidate -> candidate is ExamActivity && candidate.intent.getLongExtra(ExamActivity.EXTRA_PAPER_ID, -1L) == paperId } }
            DbWrites.flush()
            val editor = prefs.edit()
            fun restore(key: String, value: Any?) {
                if (value is Boolean) editor.putBoolean(key, value) else editor.remove(key)
            }
            restore("auto_next", previousAuto); restore("multi_browse", previousBrowse)
            restore("tablet_split_seen", previousTablet); editor.commit()
            val ids = db.writableDatabase.rawQuery("SELECT id FROM records WHERE paper_id=?", arrayOf(paperId.toString())).use { c ->
                generateSequence { if (c.moveToNext()) c.getLong(0) else null }.toList()
            }
            ids.forEach { db.deleteRecord(it) }
            db.writableDatabase.delete("exam_progress", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("paper_questions", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("papers", "id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("questions", "id BETWEEN ? AND ?", arrayOf(first.toString(), (first + 5).toString()))
            db.close()
        }
    }

    @Test fun reviewAnswerCardSwitchesBothDirections() {
        val db = QBankDb(context)
        val prefs = context.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val old = prefs.all["review_multi_browse"]
        val t = System.currentTimeMillis()
        var record = 0L
        try {
            prefs.edit().putBoolean("review_multi_browse", false).commit()
            seed(db)
            val results = (0..5).map { n ->
                com.lytree.qbank.data.model.AnswerResult(
                    question = com.lytree.qbank.data.model.Question(
                        id = first + n, stem = "隔离解析 " + (n + 1), answer = "A", analysis = "解析", score = 1.0
                    ),
                    userAnswer = "A", earned = 1.0, full = 1.0, correct = true, partial = false
                )
            }
            record = db.insertRecord(
                com.lytree.qbank.data.model.ExamRecord(
                    paperId = paperId, paperName = "隔离解析卷", mode = "exam",
                    startedAt = t - 6000, submittedAt = t, durationSec = 6,
                    totalCount = 6, answeredCount = 6, correctCount = 6, score = 6.0, fullScore = 6.0
                ), results
            )
            val a = instrumentation.startActivitySync(Intent(context, com.lytree.qbank.ui.QuestionReviewActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, record)) as com.lytree.qbank.ui.QuestionReviewActivity
            UiTestSync.awaitActivity(com.lytree.qbank.ui.QuestionReviewActivity::class.java, "解析页已显示") {
                it.intent.getLongExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, -1L) == record
            }
            // 手机上共享材料 Q4/Q5 会合页，不能把题数误当 pager 页数。
            // 真正验收每个题号是否有有效页映射，后续仍执行真实答题卡双向点击。
            UiTestSync.await("解析分页已完成装配") { onUi {
                val pager = a.findViewById<ViewPager2>(R.id.pager)
                val adapter = pager.adapter as? com.lytree.qbank.ui.exam.QuestionPagerAdapter
                pager.isShown && pager.isLaidOut && adapter != null && (0..5).all { index ->
                    val page = adapter.pageOfQuestion(index)
                    page in 0 until adapter.itemCount && adapter.questionsOfPage(page)?.contains(index) == true
                }
            } }
            onUi {
                val adapter = a.findViewById<ViewPager2>(R.id.pager).adapter as com.lytree.qbank.ui.exam.QuestionPagerAdapter
                android.util.Log.i("ExamMotionQA", "review pages=${adapter.itemCount}, mapping=${(0..5).map(adapter::pageOfQuestion)}")
            }
            captureSplitEvidence("reference-review-single")
            fun jump(number: Int, direction: Int) {
                onUi { (field(a, "cardAction") as View).performClick() }
                val n = UiTestSync.visible(UiSelector().resourceId("${UiTestSync.targetPackage}:id/tvNum").text(number.toString()), "解析答题卡第 $number 题")
                if (number == 3) captureSplitEvidence("reference-review-card")
                val watch = watchMotion(a, a, direction)
                assertTrue("点击解析题号 $number", n.click())
                assertMotion(a, watch, "解析题号 $number 方向")
                waitUntil("解析题号 $number 定位") { field(a, "currentPos") == number - 1 }
            }
            jump(3, +1)
            jump(1, -1)
        } finally {
            UiTestSync.finishMatching { it is com.lytree.qbank.ui.QuestionReviewActivity &&
                it.intent.getLongExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, -1L) == record }
            DbWrites.flush()
            if (old is Boolean) prefs.edit().putBoolean("review_multi_browse", old).commit()
            else prefs.edit().remove("review_multi_browse").commit()
            if (record > 0) db.deleteRecord(record)
            db.writableDatabase.delete("paper_questions", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("papers", "id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("questions", "id BETWEEN ? AND ?", arrayOf(first.toString(), (first + 5).toString()))
            db.close()
        }
    }

    @Test fun splitReviewSoftDarkPreservesMaterialAndInlineResults() {
        val prefs = context.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val old = prefs.all["night_mode"]
        try {
            prefs.edit().putBoolean("night_mode", true).commit()
            splitReviewResultAndNoteExpandWithoutChangingMaterialPane()
        } finally {
            val edit = prefs.edit()
            if (old is Boolean) edit.putBoolean("night_mode", old) else edit.remove("night_mode")
            edit.commit()
        }
    }

    @Test fun splitReviewResultAndNoteExpandWithoutChangingMaterialPane() {
        val db = QBankDb(context)
        val prefs = context.getSharedPreferences("exam_prefs", Context.MODE_PRIVATE)
        val old = prefs.all["review_multi_browse"]
        val ratio = prefs.all["split_material_ratio"]
        var record = 0L
        try {
            prefs.edit().putBoolean("review_multi_browse", false).putFloat("split_material_ratio", .5f).commit()
            seed(db)
            val results = (0..5).map { n ->
                val q = db.getQuestion(first + n) ?: error("synthetic question not found")
                com.lytree.qbank.data.model.AnswerResult(q, "B", 0.0, 1.0, false, false)
            }
            val t = System.currentTimeMillis()
            record = db.insertRecord(com.lytree.qbank.data.model.ExamRecord(
                paperId = paperId, paperName = "隔离分屏解析卷", mode = "exam",
                startedAt = t - 53000, submittedAt = t, durationSec = 53,
                totalCount = 6, answeredCount = 6, correctCount = 0, score = 0.0, fullScore = 6.0
            ), results)
            db.addQuestionTime(record, first + 3, 53)
            val a = instrumentation.startActivitySync(Intent(context, com.lytree.qbank.ui.QuestionReviewActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, record)) as com.lytree.qbank.ui.QuestionReviewActivity
            UiTestSync.awaitActivity(com.lytree.qbank.ui.QuestionReviewActivity::class.java, "分屏解析页已显示") {
                it.intent.getLongExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, -1L) == record
            }
            UiTestSync.await("解析题目已加载") { onUi {
                (field(a, "questions") as List<*>).size == 6 && field(a, "policy") != null
            } }
            val split = field(a, "splitPane") as SplitPaneController
            onUi {
                val q = (field(a, "questions") as List<*>)[3] as com.lytree.qbank.data.model.Question
                assertTrue("打开同材料多题的实际分屏", split.open(q))
            }
            fun activeCard(): com.lytree.qbank.databinding.ItemQuestionPageBinding? {
                @Suppress("UNCHECKED_CAST")
                val cards = field(split, "cards") as Map<Long, com.lytree.qbank.databinding.ItemQuestionPageBinding>
                return cards[first + 3]
            }
            UiTestSync.await("右侧答案卡和笔记完成布局") { onUi {
                activeCard()?.let { it.answerBlock.root.width > 0 && it.noteCard.width > 0 } == true
            } }
            captureSplitEvidence(if (prefs.getBoolean("night_mode", false)) "reference-review-split-dark" else "reference-review-split")
            onUi {
                val b = activeCard()!!
                val result = b.answerBlock.root
                val note = b.noteCard
                val pane = a.findViewById<View>(R.id.splitQuestionPane)
                val body = a.findViewById<View>(R.id.splitBody)
                val left = a.findViewById<View>(R.id.splitLeftPane)
                val res = a.resources
                val rail = res.getDimensionPixelSize(R.dimen.fb_tree_rail_w)
                val gutter = res.getDimensionPixelSize(R.dimen.fb_space_12)
                val oldInset = res.getDimensionPixelSize(R.dimen.fb_content_padding_h)
                assertTrue("原左右分屏比例不变", kotlin.math.abs(left.width.toFloat() / body.width - .5f) < .05f)
                assertEquals("右栏外侧留白缩至 12dp", pane.width - 2*gutter, b.root.width)
                assertEquals("答案卡左右对称", b.root.width - 2*rail, result.width)
                assertTrue("答案卡较原双层边距确实扩大", result.width > pane.width - 4*oldInset)
                assertEquals("与笔记卡等宽", result.width, note.width)
                assertEquals(result.left, note.left)
                assertEquals(View.VISIBLE, b.answerBlock.summary.statsRow.visibility)
                assertEquals("53秒", b.answerBlock.summary.tvStatTime.text.toString())
                assertEquals("A", b.answerBlock.summary.tvCorrectValue.text.toString())
                assertEquals("B", b.answerBlock.summary.tvMineValue.text.toString())
                assertEquals(b.answerBlock.summary.correctGroup.top, b.answerBlock.summary.mineGroup.top)
                assertSame(b.answerBlock.summary.answerColumns, b.answerBlock.summary.statsRow.parent)
                assertTrue("用时和答案位于同一水平中心线",
                    kotlin.math.abs((b.answerBlock.summary.correctGroup.top + b.answerBlock.summary.correctGroup.bottom) -
                        (b.answerBlock.summary.statsRow.top + b.answerBlock.summary.statsRow.bottom)) <= 2)
                if (prefs.getBoolean("night_mode", false)) {
                    assertEquals(android.graphics.Color.parseColor("#2C2C2E"),
                        (left.background as android.graphics.drawable.ColorDrawable).color)
                    assertEquals(android.graphics.Color.parseColor("#1C1C1E"),
                        (pane.background as android.graphics.drawable.ColorDrawable).color)
                    val right = com.lytree.qbank.databinding.ItemOptionBinding.bind(b.optionsBox.getChildAt(0))
                    val wrong = com.lytree.qbank.databinding.ItemOptionBinding.bind(b.optionsBox.getChildAt(1))
                    fun fill(v: View): Int = ((v.background as android.graphics.drawable.RippleDrawable)
                        .getDrawable(0) as android.graphics.drawable.GradientDrawable).color!!.defaultColor
                    assertEquals(android.graphics.Color.TRANSPARENT, fill(right.root))
                    assertEquals(android.graphics.Color.TRANSPARENT, fill(wrong.root))
                    fun badge(v: View): Int = ((v.background as android.graphics.drawable.GradientDrawable)
                        .color!!.defaultColor)
                    assertEquals(android.graphics.Color.parseColor("#9AD5AC"), badge(right.tvKey))
                    assertEquals(android.graphics.Color.parseColor("#F3A7AD"), badge(wrong.tvKey))
                    assertEquals(right.tvText.currentTextColor, wrong.tvText.currentTextColor)
                    assertEquals(android.graphics.Color.parseColor("#1C1C1E"), right.tvKey.currentTextColor)
                    assertEquals(android.graphics.Color.parseColor("#1C1C1E"), wrong.tvKey.currentTextColor)
                    assertEquals(android.graphics.Color.parseColor("#B9B9C0"), b.tvNoteLabel.currentTextColor)
                }
                val scroll = split.javaClass.getDeclaredMethod("currentScroll").apply { isAccessible = true }
                    .invoke(split) as androidx.core.widget.NestedScrollView
                val target = IntArray(2); val sc = IntArray(2)
                result.getLocationOnScreen(target); scroll.getLocationOnScreen(sc)
                scroll.scrollTo(0, (scroll.scrollY + target[1] - sc[1] - gutter).coerceAtLeast(0))
            }
            captureSplitEvidence(if (prefs.getBoolean("night_mode", false)) "review-wide-result-dark" else "review-wide-result")
            onUi { split.close() }
            UiTestSync.await("收起分屏仍可正常复习") { onUi { !split.isOpen && a.findViewById<View>(R.id.splitBody).visibility == View.GONE } }
        } finally {
            UiTestSync.finishMatching { it is com.lytree.qbank.ui.QuestionReviewActivity &&
                it.intent.getLongExtra(com.lytree.qbank.ui.QuestionReviewActivity.EXTRA_RECORD_ID, -1L) == record }
            DbWrites.flush()
            val editor = prefs.edit()
            if (old is Boolean) editor.putBoolean("review_multi_browse", old) else editor.remove("review_multi_browse")
            if (ratio is Float) editor.putFloat("split_material_ratio", ratio) else editor.remove("split_material_ratio")
            editor.commit()
            if (record > 0) db.deleteRecord(record)
            db.writableDatabase.delete("paper_questions", "paper_id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("papers", "id=?", arrayOf(paperId.toString()))
            db.writableDatabase.delete("questions", "id BETWEEN ? AND ?", arrayOf(first.toString(), (first + 5).toString()))
            db.close()
        }
    }
    private class MotionWatch(val expectedSign: Int) {
        val observed = java.util.concurrent.atomic.AtomicBoolean()
        val wrong = java.util.concurrent.atomic.AtomicBoolean()
        var target: View? = null
        lateinit var listener: android.view.ViewTreeObserver.OnPreDrawListener
    }

    /** Observe actual rendered frames, not a guessed sleep within a 200ms transition. */
    private fun watchMotion(a: android.app.Activity, owner: Any, sign: Int, pinned: View? = null): MotionWatch {
        val watch = MotionWatch(sign)
        onUi {
            val motion = field(owner, "questionMotion")!!
            watch.listener = android.view.ViewTreeObserver.OnPreDrawListener {
                val target = field(motion, "active") as? View
                if (target != null && target.alpha < 1f && kotlin.math.abs(target.translationX) > .1f) {
                    watch.target = target
                    val match = if (sign > 0) target.translationX > 0f else target.translationX < 0f
                    if (match && (pinned == null || (pinned.translationX == 0f && pinned.alpha == 1f))) {
                        watch.observed.set(true)
                    } else watch.wrong.set(true)
                }
                true
            }
            a.window.decorView.viewTreeObserver.addOnPreDrawListener(watch.listener)
        }
        return watch
    }

    private fun stopWatch(a: android.app.Activity, watch: MotionWatch) {
        onUi { a.window.decorView.viewTreeObserver.removeOnPreDrawListener(watch.listener) }
    }

    private fun assertMotion(a: android.app.Activity, watch: MotionWatch, label: String) {
        try {
            if (android.os.Build.VERSION.SDK_INT < 26 || android.animation.ValueAnimator.areAnimatorsEnabled()) {
                UiTestSync.await(label, 2500) { watch.observed.get() }
                assertFalse("$label: wrong direction or material moved", watch.wrong.get())
                UiTestSync.await("$label: transforms reset", 2500) {
                    onUi { watch.target?.let { it.alpha == 1f && it.translationX == 0f } ?: false }
                }
            } else {
                // The system has disabled animators: the destination still arrives immediately.
                Thread.sleep(250)
                assertFalse("$label: system disabled animation", watch.observed.get())
            }
        } finally {
            stopWatch(a, watch)
        }
    }

    private fun captureSplitEvidence(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSplitInk") != "true") return
        val dir = java.io.File(context.getExternalFilesDir(null), "split-ink-qa")
        dir.mkdirs()
        device.waitForIdle(1_000)
        Thread.sleep(450) // capture the rendered frame, not the previous frame
        assertTrue("capture $name", device.takeScreenshot(java.io.File(dir,"$name.png")))
    }

    private fun seed(db: QBankDb) {
        val w = db.writableDatabase
        w.execSQL("INSERT INTO papers(id,name,created_at,duration_min,mode,profile) VALUES(?,'自动翻题隔离测试卷',?,0,'exam','GENERAL')", arrayOf(paperId, System.currentTimeMillis()))
        val numbers = listOf("一","二","三","四","五","六")
        for ((index, number) in numbers.withIndex()) {
            val qid = first + index
            val type = when (index) { 1 -> "judge"; 2 -> "multi"; else -> "single" }
            val options = """[{"key":"A","text":"甲$number"},{"key":"B","text":"乙$number"}]"""
            val material = if (index in 3..4) "隔离测试共同材料" else ""
            w.execSQL("INSERT INTO questions(id,type,stem,material,options,answer,analysis,score) VALUES(?,?,?,?,?,'A','解析',1)",
                arrayOf(qid, type, "测试第${number}题", material, options))
            w.execSQL("INSERT INTO paper_questions(paper_id,question_id,position) VALUES(?,?,?)", arrayOf(paperId, qid, index))
        }
    }

    /** Right split pane is independently scrollable. Real phone-width layouts can put the last option below the fold. */
    private fun clickSplitOption(a: ExamActivity, text: String) {
        val node = device.findObject(UiSelector().text(text).packageName(UiTestSync.targetPackage))
        repeat(4) {
            if (node.waitForExists(1000)) {
                assertTrue("分屏选项实际点击: $text", node.click())
                return
            }
            val pane = onUi {
                val view = a.findViewById<View>(R.id.splitQuestionPane)
                val location = IntArray(2)
                view.getLocationOnScreen(location)
                android.graphics.Rect(location[0], location[1], location[0] + view.width, location[1] + view.height)
            }
            assertTrue("右栏滚动区域有效", pane.width() > 40 && pane.height() > 100)
            val x = pane.centerX()
            assertTrue("右栏实际手势滚动", device.swipe(x, pane.top + pane.height() * 4 / 5, x, pane.top + pane.height() / 3, 20))
            Thread.sleep(200)
        }
        assertTrue("分屏选项可见: $text；${UiTestSync.diagnostics()}", node.exists())
        assertTrue("分屏选项实际点击: $text", node.click())
    }

    private fun awaitSplitLocated(a: ExamActivity, localIndex: Int) {
        val controller = field(a, "splitPane") as SplitPaneController
        var detail = "not laid out"
        try {
            UiTestSync.await("manual split question ${localIndex + 1}") {
                onUi {
                    val pager = field(controller, "pager") as? androidx.viewpager2.widget.ViewPager2
                    val rv = pager?.getChildAt(0) as? androidx.recyclerview.widget.RecyclerView
                    val pages = if (rv == null) "none" else (0 until rv.childCount).joinToString { i ->
                        val v = rv.getChildAt(i)
                        "${rv.getChildAdapterPosition(v)}:${v.left}/${v.width}/${v.height}:${(v as? android.view.ViewGroup)?.childCount}"
                    }
                    val scroll = controller.javaClass.getDeclaredMethod("currentScroll").apply { isAccessible = true }
                        .invoke(controller) as? androidx.core.widget.NestedScrollView
                    val list = scroll?.getChildAt(0) as? android.view.ViewGroup
                    val card = list?.getChildAt(localIndex)
                    detail = "page=${pager?.currentItem}, pages=[$pages], scroll=${scroll?.height}/${scroll?.scrollY}, list=${list?.height}/${list?.childCount}, group=${controller.groupOffset}/${controller.groupSize}, card=${card?.top}/${card?.height}"
                    if (scroll != null && list != null && card != null && scroll.height > 0 && card.height > 0) {
                        val max = (list.height - scroll.height + scroll.paddingTop + scroll.paddingBottom).coerceAtLeast(0)
                        val expected = card.top.coerceIn(0,max)
                        detail += ", expected=$expected"
                        kotlin.math.abs(scroll.scrollY-expected) <= 3
                    } else false
                }
            }
        } catch (e: AssertionError) {
            throw AssertionError("$detail; ${e.message}", e)
        }
        android.util.Log.i("ExamAutoAdvanceUiTest","manual location: $detail")
    }

    private fun click(text: String) {
        val node = UiTestSync.visible(UiSelector().text(text).packageName(UiTestSync.targetPackage), "选项可见: $text")
        assertTrue("选项实际点击: $text", node.click())
    }

    private fun assertDraft(db: QBankDb, record: Long, question: Long, expected: String) {
        waitUntil("draft $question saved") {
            db.writableDatabase.rawQuery("SELECT user_answer FROM draft_answers WHERE record_id=? AND question_id=?",
                arrayOf(record.toString(), question.toString())).use { c -> c.moveToFirst() && c.getString(0) == expected }
        }
    }

    private fun field(a: Any, name: String): Any? =
        a.javaClass.getDeclaredField(name).apply { isAccessible = true }.get(a)

    private fun method(a: ExamActivity, name: String, value: Any? = null) {
        val arg = when (value) { is Boolean -> Boolean::class.javaPrimitiveType; is Int -> Int::class.javaPrimitiveType; else -> null }
        if (arg == null) a.javaClass.getDeclaredMethod(name).apply { isAccessible = true }.invoke(a)
        else a.javaClass.getDeclaredMethod(name, arg).apply { isAccessible = true }.invoke(a, value)
    }

    private fun <T> onUi(block: () -> T): T {
        var result: T? = null
        instrumentation.runOnMainSync { result = block() }
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    private fun waitUntil(label: String, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 12_000
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(100)
        }
        assertTrue(label, condition())
    }
}
