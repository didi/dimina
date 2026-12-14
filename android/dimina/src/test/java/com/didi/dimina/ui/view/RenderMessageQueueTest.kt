package com.didi.dimina.ui.view

import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class RenderMessageQueueTest {
    // Drive each dispatcher separately to reproduce an H5 callback arriving
    // while the preceding Render packet is still waiting for the worker.
    private class Dispatcher : CoroutineDispatcher() {
        private val pending = ArrayDeque<Runnable>()
        val hasWork get() = pending.isNotEmpty()

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            pending.addLast(block)
        }

        fun drain() {
            while (hasWork) pending.removeFirst().run()
        }
    }

    private val worker = Dispatcher()
    private val main = Dispatcher()
    private val events = mutableListOf<String>()
    private var loadId = "first"
    private val queue = RenderMessageQueue(
        invoke = { events += it.getString("type") },
        publish = { message, _, _ -> events += message.getString("type") },
        touch = { events += "touch" },
        resourceLoadId = { loadId },
        background = worker,
        main = main,
    )

    private fun drainAll() {
        while (worker.hasWork || main.hasWork) {
            worker.drain()
            main.drain()
        }
    }

    @After
    fun cleanUp() {
        queue.close()
        drainAll()
    }

    @Test
    fun `guest postMessage follows the preceding WXML update and precedes later render events`() {
        val data = "x".repeat(220000)
        queue.postRender("""publish
            {"target":"service","type":"mW","body":{"changes":[{"nodeId":"v:1","dataset":{"data":"$data"}}]}}""")
        queue.postEmbedded { events += "h5SdkAction" }
        queue.postRender("publish\n{\"target\":\"service\",\"type\":\"flushCallbacks\"}")

        worker.drain()
        assertEquals(listOf("mW"), events)
        drainAll()
        assertEquals(listOf("mW", "h5SdkAction", "flushCallbacks"), events)
    }

    @Test
    fun `guest checks its mount after the queued component unmount`() {
        queue.postRender("invoke\n{\"type\":\"componentUnmount\"}")
        queue.postEmbedded { if ("componentUnmount" !in events) events += "stale" }
        drainAll()
        assertEquals(listOf("componentUnmount"), events)
    }

    @Test
    fun `redirect drops in-flight and queued guest messages while accepting the new page`() {
        queue.postEmbedded { events += "in-flight" }
        worker.drain()
        queue.postEmbedded { events += "queued" }
        loadId = "second"
        queue.postEmbedded { events += "new" }
        drainAll()
        assertEquals(listOf("new"), events)
    }

    @Test
    fun `cleanup drops pending and late guest messages`() {
        queue.postEmbedded { events += "in-flight" }
        worker.drain()
        queue.postEmbedded { events += "queued" }
        queue.close()
        queue.postEmbedded { events += "late" }
        drainAll()
        assertEquals(emptyList<String>(), events)
    }
}
