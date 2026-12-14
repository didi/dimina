package com.didi.dimina.ui.view

import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RenderFrameBridgeTest {
    @Test
    fun largePublishDoesNotReencodeJsonAndKeepsOrderAcrossMethods() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val received = CountDownLatch(4)
        val messages = mutableListOf<String>()
        val loadId = AtomicReference("old")
        var workerPublish = false
        var mainTouch = false
        var treeJson = ""
        lateinit var web: MiniProgramWebView
        instrumentation.runOnMainSync {
            web = MiniProgramWebView(instrumentation.targetContext)
            web.settings.javaScriptEnabled = true
            web.renderBridgeCleanup = installIsolatedRenderBridge(web,
                invoke = { messages.add(it.getString("source")); received.countDown() },
                publish = { msg, json, _ ->
                    if (msg.getString("source") == "tree") {
                        workerPublish = Looper.myLooper() != Looper.getMainLooper()
                        treeJson = json
                    }
                    messages.add(msg.getString("source"))
                    received.countDown()
                },
                touch = {
                    mainTouch = Looper.myLooper() == Looper.getMainLooper()
                    messages.add(it.getString("source"))
                    received.countDown()
                },
                // Simulate redirectTo between the first enqueue and dispatch.
                resourceLoadId = { loadId.getAndSet("new") })
            web.loadDataWithBaseURL("https://appassets.androidplatform.net/jssdk/test/main/pageFrame.html", """
                <script>
                DiminaRenderBridge.publish(JSON.stringify({source:'stale',target:'service'}));
                var packet = JSON.stringify({source:'tree',target:'service',body:{nodes:'x'.repeat(220000)}}, null, 2);
                var stringify = JSON.stringify, extra = 0;
                JSON.stringify = function (value) { extra++; return stringify(value) };
                DiminaRenderBridge.publish(packet);
                JSON.stringify = stringify;
                DiminaRenderBridge.invoke('{');
                DiminaRenderBridge.invoke(stringify({source:'callback-' + extra}));
                DiminaRenderMessageBridge.postMessage(stringify({method:'publish', message:'{"source":"legacy"}'}));
                DiminaNativeComponentBridge.dispatchTouch(stringify({source:'touch'}));
                </script>
            """.trimIndent(), "text/html", "UTF-8", null)
        }
        try {
            assertTrue(received.await(15, TimeUnit.SECONDS))
            assertEquals(listOf("tree", "callback-0", "legacy", "touch"), messages)
            assertTrue("Service publication was dispatched off the UI thread", workerPublish)
            assertTrue("Native touch still runs on the UI thread", mainTouch)
            assertTrue("Raw JSON including whitespace was retained", treeJson.startsWith("{\n  \"source\": \"tree\""))
            assertTrue(treeJson.contains("x".repeat(220000)))
        } finally {
            instrumentation.runOnMainSync { web.destroy() }
        }
    }

    @Test
    fun mainFrameCanPublishButCrossOriginH5CannotReachTheNativeObject() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val received = CountDownLatch(4)
        val messages = mutableListOf<String>()
        lateinit var web: MiniProgramWebView
        instrumentation.runOnMainSync {
            assertTrue("WebView supports an origin-scoped bridge", supportsIsolatedRenderBridge())
            web = MiniProgramWebView(instrumentation.targetContext)
            web.settings.javaScriptEnabled = true
            web.renderBridgeCleanup = installIsolatedRenderBridge(web,
                invoke = { messages.add(it.getString("source")); received.countDown() },
                publish = { msg, _, _ -> messages.add(msg.getString("source")); received.countDown() },
                touch = { messages.add(it.getString("source")); received.countDown() })
            web.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    !isAllowedRenderNavigation(request.url.toString(), request.isForMainFrame, true)

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    if (request.url.host != "h5.example") return null
                    val html = """<script>
                        parent.postMessage({isolated:typeof window.DiminaRenderMessageBridge==='undefined'
                            && typeof window.DiminaRenderBridge==='undefined'}, '*');
                    </script>""".trimIndent()
                    return WebResourceResponse("text/html", "UTF-8", ByteArrayInputStream(html.toByteArray()))
                }
            }
            web.loadDataWithBaseURL("https://appassets.androidplatform.net/jssdk/test/main/pageFrame.html", """
                <script>
                DiminaRenderBridge.invoke(JSON.stringify({source:'main'}));
                DiminaRenderBridge.publish(JSON.stringify({source:'publication'}));
                DiminaNativeComponentBridge.dispatchTouch(JSON.stringify({source:'touch'}));
                window.addEventListener('message',function(event){
                    if(event.source===document.getElementById('h5').contentWindow){
                        DiminaRenderBridge.publish(JSON.stringify({source:event.data.isolated?'isolated-child':'exposed-child'}));
                    }
                });
                </script><iframe id="h5" src="https://h5.example/form"></iframe>
            """.trimIndent(), "text/html", "UTF-8", null)
        }
        try {
            assertTrue("Main and child documents completed their bridge checks", received.await(15, TimeUnit.SECONDS))
            assertEquals(listOf("main", "publication", "touch", "isolated-child"), messages)
        } finally {
            instrumentation.runOnMainSync { web.destroy() }
        }
    }
}
