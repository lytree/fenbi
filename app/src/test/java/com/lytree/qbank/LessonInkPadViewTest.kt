package com.lytree.qbank

import com.lytree.qbank.ui.lesson.LessonInkPadView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class LessonInkPadViewTest {
    private val view = LessonInkPadView(RuntimeEnvironment.getApplication())
    private val oneStroke = """[{"color":-5609856,"points":[[1.0,2.0],[3.0,4.0]]}]"""

    @Test
    fun undo_redo_and_clear_do_not_mix_steps() {
        view.load(oneStroke)
        assertTrue(view.canUndo())
        assertFalse(view.canRedo())

        view.undo()
        assertFalse(view.hasStrokes())
        assertTrue(view.canRedo())
        assertEquals("[]", view.strokesJson())

        view.redo()
        assertTrue(view.hasStrokes())
        assertFalse(view.canRedo())
        val restored = org.json.JSONArray(view.strokesJson())
        assertEquals(1, restored.length())
        assertEquals(1.0, restored.getJSONObject(0).getJSONArray("points").getJSONArray(0).getDouble(0), 0.001)

        view.undo()
        view.clear()
        assertFalse(view.canUndo())
        assertFalse("清除后旧重做栈也必须失效", view.canRedo())

        view.load(null)
        assertFalse(view.canUndo())
        assertFalse(view.canRedo())
    }

    @Test
    fun highlighter_flag_survives_json_round_trip() {
        // 播放器仅在批注模式把笔迹层设为可编辑；单测同样显式开启。
        LessonInkPadView::class.java.getDeclaredField("editMode").apply {
            isAccessible = true
            setBoolean(view, true)
        }
        view.setHighlighter(true)
        val method = LessonInkPadView::class.java.getDeclaredMethod(
            "onTouchEvent", android.view.MotionEvent::class.java
        )
        method.isAccessible = true
        val downTime = System.currentTimeMillis()
        val down = android.view.MotionEvent.obtain(downTime, downTime, android.view.MotionEvent.ACTION_DOWN, 4f, 4f, 0)
        val up = android.view.MotionEvent.obtain(downTime, downTime + 10, android.view.MotionEvent.ACTION_UP, 8f, 8f, 0)
        method.invoke(view, down)
        method.invoke(view, up)
        down.recycle(); up.recycle()
        val saved = view.strokesJson()
        assertTrue(org.json.JSONArray(saved).getJSONObject(0).getBoolean("highlighter"))

        view.load(saved)
        assertTrue(view.strokesJson().contains("\"highlighter\":true"))
    }

    @Test
    fun saved_ink_scales_with_rotation_and_legacy_pixels_stay_unchanged() {
        view.layout(0, 0, 1000, 500)
        view.load("""[{"color":-5609856,"w":1000,"h":500,"points":[[100.0,50.0]]}]""")
        view.layout(0, 0, 500, 1000)
        val rotated = org.json.JSONArray(view.strokesJson()).getJSONObject(0)
        val point = rotated.getJSONArray("points").getJSONArray(0)
        assertEquals("横向坐标应随宽度缩放", 50.0, point.getDouble(0), 0.001)
        assertEquals("纵向坐标应随高度缩放", 100.0, point.getDouble(1), 0.001)
        assertEquals(500, rotated.getInt("w"))
        assertEquals(1000, rotated.getInt("h"))

        view.load("""[{"color":-5609856,"points":[[100.0,50.0]]}]""")
        val legacy = org.json.JSONArray(view.strokesJson()).getJSONObject(0)
        val legacyPoint = legacy.getJSONArray("points").getJSONArray(0)
        assertEquals("旧版无尺寸笔迹不能被擅自缩放", 100.0, legacyPoint.getDouble(0), 0.001)
        assertEquals(50.0, legacyPoint.getDouble(1), 0.001)
    }

    @Test
    fun malformed_saved_ink_is_empty_not_crashing() {
        view.load("not-json")
        assertFalse(view.hasStrokes())
        assertEquals("[]", view.strokesJson())
    }
}
