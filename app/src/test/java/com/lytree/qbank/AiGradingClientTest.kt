package com.lytree.qbank

import org.robolectric.RuntimeEnvironment
import com.lytree.qbank.data.ai.AiGradingClient
import com.lytree.qbank.data.ai.AiGradingRequest
import com.lytree.qbank.data.ai.AiInvalidResponse
import com.lytree.qbank.data.ai.AiNetworkError
import com.lytree.qbank.data.ai.AiRateLimited
import com.lytree.qbank.data.ai.AiServerError
import com.lytree.qbank.data.ai.AiUnauthorized
import com.lytree.qbank.data.ai.AiWifiRequired
import com.lytree.qbank.data.ai.AiSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets

@RunWith(RobolectricTestRunner::class)
class AiGradingClientTest {
    @Test
    fun responses_request_contains_only_snapshot_and_parses_output() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val port = server.localPort
            val responseJson = JSONObject().apply {
                put("id", "resp_test_1")
                put("output", org.json.JSONArray().put(JSONObject().apply {
                    put("type", "message")
                    put("content", org.json.JSONArray().put(JSONObject().apply {
                        put("type", "output_text")
                        put("text", suggestionJson())
                    }))
                }))
            }.toString()
            val serverThread = Thread {
                server.accept().use { socket ->
                    val raw = readRequest(socket)
                    val headers = raw.substringBefore("\r\n\r\n")
                    val body = raw.substringAfter("\r\n\r\n").let {
                        String(it.toByteArray(StandardCharsets.ISO_8859_1), StandardCharsets.UTF_8)
                    }
                    assertTrue(headers.contains("Authorization: Bearer secret-key"))
                    val request = JSONObject(body)
                    assertEquals("test-model", request.getString("model"))
                    val userPayload = request.getJSONArray("input").getJSONObject(1)
                        .getJSONArray("content").getJSONObject(0).getString("text")
                    val snapshot = JSONObject(userPayload)
                    assertEquals("我的答案", snapshot.getString("userAnswer"))
                    assertFalse(snapshot.has("sharedMaterial"))
                    assertFalse(body.contains("secret-key"))
                    writeResponse(socket, 200, responseJson)
                }
            }.also { it.start() }

            val client = client(port)
            val suggestion = client.request(sampleRequest(), requestedAt = 123L)
            assertEquals(12.0, suggestion.suggestedScore, 0.001)
            assertEquals("resp_test_1", suggestion.responseId)
            serverThread.join(5000)
        }
    }

    @Test
    fun http_429_is_classified_without_retry() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val port = server.localPort
            val thread = Thread {
                server.accept().use { socket ->
                    readRequest(socket)
                    writeResponse(socket, 429, """{"error":"rate limited"}""", retryAfter = "7")
                }
            }.also { it.start() }
            try {
                client(port).request(sampleRequest())
                error("应抛出限流异常")
            } catch (e: AiRateLimited) {
                assertEquals(7L, e.retryAfterSeconds)
            }
            thread.join(5000)
        }
    }

    @Test
    fun non_json_model_output_is_rejected() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val port = server.localPort
            val thread = Thread {
                server.accept().use { socket ->
                    readRequest(socket)
                    val body = JSONObject().put("output_text", "not json").toString()
                    writeResponse(socket, 200, body)
                }
            }.also { it.start() }
            try {
                client(port).request(sampleRequest())
                error("应拒绝非 JSON 建议")
            } catch (_: AiInvalidResponse) {
                // expected
            }
            thread.join(5000)
        }
    }

    @Test
    fun http_errors_are_classified_without_retry() = runBlocking {
        listOf(
            401 to AiUnauthorized::class.java,
            403 to com.lytree.qbank.data.ai.AiForbidden::class.java,
            500 to AiServerError::class.java,
            503 to AiServerError::class.java
        ).forEach { (status, type) ->
            ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
                val thread = Thread {
                    server.accept().use { socket ->
                        readRequest(socket)
                        writeResponse(socket, status, """{"error":"test"}""")
                    }
                }.also { it.start() }
                try {
                    client(server.localPort).request(sampleRequest())
                    error("应抛出 HTTP $status 异常")
                } catch (e: Exception) {
                    assertTrue("HTTP $status 应分类为 ${type.simpleName}，实际 $e", type.isInstance(e))
                }
                thread.join(5000)
            }
        }
    }

    @Test
    fun wifi_and_network_restrictions_fail_before_connecting() = runBlocking {
        var checked = false
        val wifi = AiGradingClient(
            RuntimeEnvironment.getApplication(),
            AiSettings(
                baseUrl = "https://example.test/v1", model = "m", wifiOnly = true
            ),
            "key"
        ) { checked = true; throw AiWifiRequired() }
        try {
            wifi.request(sampleRequest())
            error("应拒绝计费网络")
        } catch (_: AiWifiRequired) {
            assertTrue(checked)
        }
        try {
            AiGradingClient(
                RuntimeEnvironment.getApplication(),
                AiSettings(baseUrl = "https://example.test/v1", model = "m"),
                "key"
            ) { throw AiNetworkError() }.request(sampleRequest())
            error("应拒绝无网络")
        } catch (_: AiNetworkError) {
            // expected
        }
    }

    @Test
    fun read_timeout_is_classified() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val thread = Thread {
                runCatching {
                    server.accept().use { socket ->
                        socket.soTimeout = 5000
                        readRequest(socket)
                        Thread.sleep(2_500)
                        writeResponse(socket, 200, """{"output_text":"{}"}""")
                    }
                }
            }.also { it.start() }
            try {
                client(server.localPort, timeoutSec = 1).request(sampleRequest())
                error("应抛出超时")
            } catch (_: com.lytree.qbank.data.ai.AiTimeout) {
                // expected
            }
            thread.join(6000)
        }
    }

    @Test
    fun cancellation_closes_connection_and_surfaces_cancellation() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val accepted = kotlinx.coroutines.CompletableDeferred<Unit>()
            val thread = Thread {
                runCatching {
                    server.accept().use { socket ->
                        accepted.complete(Unit)
                        socket.soTimeout = 5000
                        readRequest(socket)
                        Thread.sleep(1500)
                        writeResponse(socket, 200, """{"output_text":"{}"}""")
                    }
                }
            }.also { it.start() }
            val job = launch(Dispatchers.IO) {
                client(server.localPort).request(sampleRequest())
            }
            accepted.await()
            job.cancel()
            try {
                job.join()
                assertTrue("取消后不应产生成功结果", job.isCancelled)
            } finally {
                thread.join(6000)
            }
        }
    }

    private fun client(port: Int): AiGradingClient = client(port, timeoutSec = 5)

    private fun client(port: Int, timeoutSec: Int): AiGradingClient {
        val settings = AiSettings(
            baseUrl = "http://127.0.0.1:$port/v1",
            model = "test-model",
            timeoutSec = timeoutSec,
            allowInsecureHttp = true
        )
        return AiGradingClient(
            RuntimeEnvironment.getApplication(), settings, "secret-key",
            networkChecker = { }
        )
    }

    private fun sampleRequest() = AiGradingRequest(
        questionType = "subjective",
        stem = "题目",
        userAnswer = "我的答案",
        fullScore = 20.0,
        referenceAnswer = "参考答案",
        scoringPoints = listOf("要点"),
        rubric = listOf(com.lytree.qbank.data.model.RubricDimension("p1","要点",20.0)),
        requestVersion = 2
    )

    private fun suggestionJson(): String = JSONObject().apply {
        put("schemaVersion", 2)
        put("suggestedScore", 12)
        put("dimensionScores", JSONObject().put("p1",12))
        put("evidence",org.json.JSONArray().put(JSONObject().put("id","p1").put("score",12).put("quote","我的答案").put("reason","部分命中")))
        put("covered", org.json.JSONArray().put("要点"))
        put("missing", org.json.JSONArray())
        put("reason", "基本覆盖")
        put("uncertainty", "low")
        put("model", "test-model")
    }.toString()

    private fun readRequest(socket: Socket): String {
        socket.soTimeout = 5000
        val input = socket.getInputStream()
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var headerEnd = -1
        var contentLength = 0
        while (headerEnd < 0) {
            val read = input.read(buffer)
            if (read < 0) break
            output.write(buffer, 0, read)
            val text = output.toString(StandardCharsets.ISO_8859_1.name())
            headerEnd = text.indexOf("\r\n\r\n")
            if (headerEnd >= 0) {
                val headers = text.substring(0, headerEnd)
                contentLength = Regex("(?i)Content-Length:\\s*(\\d+)").find(headers)
                    ?.groupValues?.get(1)?.toIntOrNull() ?: 0
            }
        }
        val bodyStart = headerEnd + 4
        val expected = bodyStart + contentLength
        while (output.size() < expected) {
            val read = input.read(buffer)
            if (read < 0) break
            output.write(buffer, 0, read)
        }
        return output.toString(StandardCharsets.ISO_8859_1.name())
    }

    private fun writeResponse(socket: Socket, status: Int, body: String, retryAfter: String? = null) {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        val reason = if (status == 200) "OK" else "Error"
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n")
            if (retryAfter != null) append("Retry-After: $retryAfter\r\n")
            append("\r\n")
        }
        socket.getOutputStream().apply {
            write(headers.toByteArray(StandardCharsets.ISO_8859_1))
            write(bytes)
            flush()
        }
    }
}
