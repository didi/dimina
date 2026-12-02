package com.didi.dimina.api.network

import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class NetworkTaskTest {
    @get:Rule val directory = TemporaryFolder()

    private val bytes = byteArrayOf(0, -1, 42, -128)

    @Test
    fun requestDeliversHeadersAndBinaryChunksBeforeItsTerminalCallbacks() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/result") { exchange ->
            exchange.responseHeaders.set("Content-Type", "application/octet-stream")
            exchange.responseHeaders.add("Set-Cookie", "first=1")
            exchange.sendResponseHeaders(429, 0)
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val responses = Responses()
            val params = options(server).put("enableChunked", true).put("responseType", "arraybuffer")
            NetworkApi().startRequest("owner", params, responses::receive)
            val received = responses.await()
            assertEquals("headers", received.first().optJSONObject("args")!!.getString("type"))
            val headers = received.first().getJSONObject("args")
            assertEquals(429, headers.getInt("statusCode"))
            assertEquals("first=1", headers.getJSONArray("cookies").getString(0))
            val chunks = ByteArrayOutputStream()
            received.filter { it.getJSONObject("args").optString("type") == "chunk" }.forEach {
                val raw = it.getJSONObject("args").getJSONObject("data").getString("__diminaArrayBufferBase64")
                chunks.write(Base64.getDecoder().decode(raw))
            }
            assertArrayEquals(bytes, chunks.toByteArray())
            assertEquals(listOf("success", "complete"), received.takeLast(2).map { it.getString("id") })
            assertEquals(received[received.size - 2].getJSONObject("args").toString(), received.last().getJSONObject("args").toString())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun downloadSavesHttpErrorResponseAndReportsProgressBeforeSuccess() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/result") { exchange ->
            exchange.sendResponseHeaders(404, 0)
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val file = directory.newFile("destination")
            file.writeText("old content")
            val responses = Responses()
            NetworkApi().startDownload("owner", options(server).put("filePath", "difile://usr/destination"), responses::receive) { file }
            val received = responses.await()
            val events = received.filter { it.getString("id") == "event" }.map { it.getJSONObject("args") }
            assertEquals("headers", events.first().getString("type"))
            assertEquals(0, events[1].getInt("progress"))
            assertEquals(0L, events[1].getLong("totalBytesExpectedToWrite"))
            assertEquals(100, events.last().getInt("progress"))
            assertEquals(bytes.size.toLong(), events.last().getLong("totalBytesWritten"))
            assertEquals(bytes.size.toLong(), events.last().getLong("totalBytesExpectedToWrite"))
            val terminal = received.takeLast(2)
            assertEquals(listOf("success", "complete"), terminal.map { it.getString("id") })
            assertEquals(404, terminal.first().getJSONObject("args").getInt("statusCode"))
            assertArrayEquals(bytes, file.readBytes())
            assertEquals(listOf("destination"), directory.root.list()!!.toList())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun abortCancelsInFlightDownloadAndPreservesExistingDestination() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val finishResponse = CountDownLatch(1)
        server.createContext("/result") { exchange ->
            try {
                exchange.sendResponseHeaders(200, 0)
                exchange.responseBody.use { output ->
                    output.write(bytes)
                    output.flush()
                    finishResponse.await(10, TimeUnit.SECONDS)
                }
            } finally {
                exchange.close()
            }
        }
        server.start()
        try {
            val file = directory.newFile("destination")
            file.writeText("old content")
            val progress = CountDownLatch(1)
            val responses = Responses()
            val api = NetworkApi()
            api.startDownload("owner", options(server).put("filePath", "difile://usr/destination"), { json ->
                responses.receive(json)
                if (JSONObject(json).getJSONObject("body").getJSONObject("args").optString("type") == "progress") {
                    progress.countDown()
                }
            }) { file }
            assertTrue("download did not start writing", progress.await(5, TimeUnit.SECONDS))
            api.abortNetworkTask("owner", "fixture-task")
            val received = responses.await()
            val terminal = received.filter { it.getString("id") != "event" }
            assertEquals(listOf("fail", "complete"), terminal.map { it.getString("id") })
            assertTrue(terminal.all { it.getJSONObject("args").getString("errMsg") == "downloadFile:fail abort" })
            assertEquals("old content", file.readText())
            assertFalse(directory.root.list()!!.any { it.endsWith(".part") })
        } finally {
            finishResponse.countDown()
            server.stop(0)
        }
    }

    private fun options(server: HttpServer): JSONObject = JSONObject()
        .put("url", "http://127.0.0.1:${server.address.port}/result")
        .put("__diminaTaskId", "fixture-task").put("__diminaTaskEvent", "event")
        .put("success", "success").put("fail", "fail").put("complete", "complete")

    private class Responses {
        private val messages = ConcurrentLinkedQueue<JSONObject>()
        private val complete = CountDownLatch(1)

        fun receive(json: String) {
            val body = JSONObject(json).getJSONObject("body")
            messages.add(body)
            if (body.getString("id") == "complete") complete.countDown()
        }

        fun await(): List<JSONObject> {
            assertTrue("network operation did not settle", complete.await(5, TimeUnit.SECONDS))
            return messages.toList()
        }
    }
}
