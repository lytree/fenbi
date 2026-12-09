package com.lytree.qbank

import com.lytree.qbank.data.cloud.ServerDiscovery
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerDiscoveryTest {

    @Test
    fun parsesReplyFromQbankServer() {
        val server = ServerDiscovery.parseReply(
            """{"app":"qbank","proto":1,"name":"DESKTOP-7F3K","version":"1.2.0",
               "port":8787,"tls":false,"ports":[{"port":8787,"tls":false}]}""",
            "192.168.1.10",
        )!!
        assertEquals("DESKTOP-7F3K", server.name)
        assertEquals("192.168.1.10", server.host)
        assertEquals(8787, server.port)
        assertEquals("1.2.0", server.version)
        assertEquals("http://192.168.1.10:8787", server.baseUrl)
    }

    @Test
    fun fallsBackToPortsArrayThenDefaultPort() {
        val fromArray = ServerDiscovery.parseReply(
            """{"app":"qbank","name":"nas","ports":[{"port":9000,"tls":true}]}""",
            "10.0.0.5",
        )!!
        assertEquals(9000, fromArray.port)
        assertEquals("https://10.0.0.5:9000", fromArray.baseUrl)

        val fallback = ServerDiscovery.parseReply("""{"app":"qbank"}""", "10.0.0.6")!!
        assertEquals(ServerDiscovery.DEFAULT_HTTP_PORT, fallback.port)
        assertEquals("10.0.0.6", fallback.name)
    }

    @Test
    fun ignoresForeignOrBrokenPackets() {
        // 同网段别的服务也可能回 UDP，靠 app 字段区分
        assertNull(ServerDiscovery.parseReply("""{"app":"other","port":8787}""", "10.0.0.7"))
        assertNull(ServerDiscovery.parseReply("""{"port":8787}""", "10.0.0.7"))
        assertNull(ServerDiscovery.parseReply("not json", "10.0.0.7"))
    }

    @Test
    fun labelsHostOnlyWhenNameEqualsHost() {
        val named = ServerDiscovery.Server(name = "DESKTOP-7F3K", host = "192.168.1.10", port = 8787)
        assertEquals("DESKTOP-7F3K · 192.168.1.10:8787", named.label)

        val unnamed = ServerDiscovery.Server(name = "192.168.1.11", host = "192.168.1.11", port = 8787)
        assertEquals("192.168.1.11:8787", unnamed.label)
    }

    @Test
    fun bracketsIpv6LiteralInBaseUrl() {
        // NsdManager 在双栈网络里可能只回 IPv6，拼 URL 时必须加方括号
        val v6 = ServerDiscovery.Server(name = "nas", host = "fe80::1", port = 8787)
        assertEquals("http://[fe80::1]:8787", v6.baseUrl)

        val v4 = ServerDiscovery.Server(name = "nas", host = "192.168.1.10", port = 8787)
        assertEquals("http://192.168.1.10:8787", v4.baseUrl)
    }
}
