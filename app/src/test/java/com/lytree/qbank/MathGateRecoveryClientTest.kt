package com.lytree.qbank

import android.app.Activity
import com.lytree.qbank.data.cloud.CloudSync
import com.lytree.qbank.data.cloud.MathTimedClient
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import java.net.InetAddress
import java.net.ServerSocket

@RunWith(RobolectricTestRunner::class)
class MathGateRecoveryClientTest {
    @Test fun pausedOwnerCanReadExistingAttemptButForeignOwnerCannotSeeIt() = runBlocking {
        val server=ServerSocket(0,8,InetAddress.getByName("127.0.0.1"))
        val requests=java.util.Collections.synchronizedList(mutableListOf<String>())
        val serverThread=Thread {
            while(!server.isClosed)try{server.accept().use{ socket ->
                val reader=socket.getInputStream().bufferedReader(Charsets.US_ASCII)
                val request=reader.readLine().split(" ");val path=request[1]
                var owner=false
                while(true){val header=reader.readLine()?:break;if(header.isBlank())break;if(header.equals("Authorization: Bearer synthetic-owner",true))owner=true}
                requests.add(request[0]+" "+path)
                val body=when(path){
                    "/v1/client/math-receipt-capabilities" -> """{"schemaVersion":1,"scope":"math-timed-v1","enabled":false,"resumeExisting":$owner,"serverAuthority":$owner,"privatePages":$owner}"""
                    "/v1/client/math-attempts/catalog" -> """{"newStartsEnabled":false,"papers":[],"attempts":[{"recordGid":"r","paperGid":"removed","name":"existing","submittedAt":0}]}"""
                    "/v1/client/math-attempts/r" -> """{"recordGid":"r","paperGid":"removed","startedAt":1000,"deadlineAt":61000,"submittedAt":0,"serverNow":1000,"canReceive":true,"questions":[{"questionGid":"q","position":0,"stem":"numeric","material":"","type":"fill","full":10,"text":"12","revision":1,"receivedAt":2000}]}"""
                    else -> "{}"
                }.toByteArray(Charsets.UTF_8)
                val status=if(owner||path.endsWith("capabilities"))"200 OK" else "404 Not Found"
                socket.getOutputStream().apply{write("HTTP/1.1 $status\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII));write(body);flush()}
            }}catch(e:java.net.SocketException){if(!server.isClosed)throw e}
        }.apply{isDaemon=true;start()}
        val controller=Robolectric.buildActivity(Activity::class.java).setup()
        val ctx=controller.get()
        val base="http://127.0.0.1:${server.localPort}"
        try{
            val owner=CloudSync.Session(base,"owner","synthetic-owner",Long.MAX_VALUE,"owner")
            CloudSync.save(ctx,owner)
            val client=MathTimedClient(ctx,owner)
            assertTrue(client.capability())
            val c=client.catalog();assertFalse(c.newStartsEnabled);assertTrue(c.papers.isEmpty());assertEquals("r",c.attempts.single().gid)
            val a=client.get("r");assertEquals("12",a.questions.single().text);assertTrue(a.serverCanReceive)
            val foreign=CloudSync.Session(base,"other","synthetic-other",Long.MAX_VALUE,"other")
            CloudSync.save(ctx,foreign)
            assertFalse(client.active());assertFalse(MathTimedClient(ctx,foreign).capability())
            assertFalse(requests.any{it.startsWith("POST")})
        } finally {server.close();serverThread.join(5000);controller.pause().stop().destroy()}
    }
}
