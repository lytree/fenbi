package com.lytree.qbank

import android.content.Context
import android.content.ContextWrapper
import android.database.sqlite.SQLiteDatabase
import com.lytree.qbank.data.db.QBankDb
import com.lytree.qbank.data.model.LessonBookmark
import com.lytree.qbank.data.model.LessonState
import com.lytree.qbank.ui.laneditor.LanEditorConfirm
import com.lytree.qbank.ui.laneditor.LanEditorServer
import com.lytree.qbank.ui.laneditor.LanEditorStore
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL

@RunWith(RobolectricTestRunner::class)
class LanLessonScriptApiTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val dir = File(context.cacheDir, "lan-lesson-${System.nanoTime()}")
    private lateinit var db: QBankDb
    private lateinit var server: LanEditorServer

    @After
    fun tearDown() {
        if (::server.isInitialized) server.stop()
        LanEditorConfirm.clear()
        if (::db.isInitialized) db.close()
        dir.deleteRecursively()
    }

    @Test
    fun get_post_validate_confirm_and_private_state_isolation() {
        dir.mkdirs()
        val isolated = object : ContextWrapper(context) {
            override fun getDatabasePath(name: String): File = File(dir, name)
            override fun openOrCreateDatabase(
                name: String,
                mode: Int,
                factory: SQLiteDatabase.CursorFactory?
            ): SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
        }
        db = QBankDb(isolated)
        val store = LanEditorStore(isolated, db, File(dir, "editor"))
        store.publish(
            "讲解接口组", false,
            org.json.JSONArray().put(JSONObject().apply {
                put("name", "讲解卷")
                put("questions", org.json.JSONArray().put(JSONObject().apply {
                    put("type", "single")
                    put("stem", "题干")
                    put("answer", "A")
                    put("options", org.json.JSONArray()
                        .put(JSONObject().put("key", "A").put("text", "甲"))
                        .put(JSONObject().put("key", "B").put("text", "乙")))
                    put("analysis", "解析")
                }))
            })
        )
        val set = db.listPaperSets(withPapers = true, includeArchived = false).single()
        val qid = db.getPaper(set.papers.single().id)!!.questions.single().id
        val recordId = db.ensureDraftRecord(set.papers.single().id, "exam", System.currentTimeMillis())
        db.saveLessonState(
            LessonState(
                sessionKey = "record:$recordId", questionId = qid, currentStepId = "answer",
                viewedStepIds = setOf("stem"), bookmarks = listOf(LessonBookmark("stem", "我的书签", 1L)),
                updatedAt = 1L
            )
        )
        val port = ServerSocket(0).use { it.localPort }
        server = LanEditorServer(isolated, port, store)
        assertTrue(server.start().isSuccess)
        val base = "http://127.0.0.1:$port"

        var response = request("GET", "$base/api/lesson/script?questionId=$qid")
        assertEquals(200, response.code)
        assertTrue(response.body.get("script") == JSONObject.NULL)
        assertNotNull(response.body.optString("currentContentVersion").takeIf { it.isNotBlank() })

        val version = com.lytree.qbank.engine.LessonScripts.contentFingerprint(
            db.getQuestion(qid)!!
        )
        val draft = JSONObject("""{"version":1,"questionId":$qid,"contentVersion":"$version","steps":[{"stepId":"stem","type":"STEM","title":"题干","text":"新讲稿"}]}""")
        response = request("POST", "$base/api/lesson/script", JSONObject().put("questionId", qid).put("script", draft))
        assertEquals(200, response.code)
        assertTrue(response.body.getBoolean("needConfirm"))
        val requestId = response.body.getString("requestId")
        assertNull("手机确认前不得写入", db.getLessonScript(qid))
        LanEditorConfirm.approve(isolated, requestId, store)
        waitForStatus(requestId, LanEditorConfirm.STATUS_APPROVED)
        assertNotNull(db.getLessonScript(qid))
        assertEquals("新讲稿", db.getLessonScript(qid)!!.steps.single().text)

        response = request("GET", "$base/api/lesson/script?questionId=$qid")
        assertEquals(200, response.code)
        val saved = response.body.getJSONObject("script")
        assertFalse("元数据不得混入可回存脚本", saved.has("currentContentVersion"))
        assertFalse(saved.has("invalidOptionReferences"))
        assertEquals(qid, saved.getLong("questionId"))
        saved.put("steps", org.json.JSONArray(saved.getJSONArray("steps").toString()).apply {
            put(JSONObject().apply {
                put("stepId", "bad-option"); put("type", "OPTION"); put("optionKey", "Z")
            })
        })
        response = request(
            "POST", "$base/api/lesson/script",
            JSONObject().put("questionId", qid).put("script", saved), server.accessKey
        )
        assertEquals(400, response.code)
        assertTrue(response.body.optString("error").contains("不存在的选项"))

        val private = JSONObject(saved.toString()).put("bookmarks", org.json.JSONArray())
        response = request(
            "POST", "$base/api/lesson/script",
            JSONObject().put("questionId", qid).put("script", private), server.accessKey
        )
        assertEquals(400, response.code)

        val wrongId = JSONObject(saved.toString()).put("questionId", qid + 1)
        response = request(
            "POST", "$base/api/lesson/script",
            JSONObject().put("questionId", qid).put("script", wrongId), server.accessKey
        )
        assertEquals(400, response.code)

        response = request("GET", "$base/api/lesson/script?questionId=${qid + 99999}")
        assertEquals(404, response.code)

        val state = db.getLessonState("record:$recordId", qid)!!
        assertEquals("answer", state.currentStepId)
        assertEquals("我的书签", state.bookmarks.single().label)
    }

    private fun waitForStatus(id: String, expected: String) {
        val deadline = System.currentTimeMillis() + 5_000
        while (System.currentTimeMillis() < deadline) {
            val status = LanEditorConfirm.status(id)
            if (status == expected) return
            if (status == LanEditorConfirm.STATUS_REJECTED) {
                error("确认失败：${LanEditorConfirm.errorOf(id)}")
            }
            Thread.sleep(20)
        }
        error("等待讲解确认超时：${LanEditorConfirm.status(id)}")
    }

    private data class HttpResult(val code: Int, val body: JSONObject)

    private fun request(method: String, url: String, body: JSONObject? = null, key: String? = null): HttpResult {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = 2_000
        connection.readTimeout = 5_000
        if (key != null) connection.setRequestProperty("X-Lan-Key", key)
        if (body != null) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val code = connection.responseCode
        val stream = if (code in 200..299) connection.inputStream else connection.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
        connection.disconnect()
        return HttpResult(code, if (text.isBlank()) JSONObject() else JSONObject(text))
    }
}
