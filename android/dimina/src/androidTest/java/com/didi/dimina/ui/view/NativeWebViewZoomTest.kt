package com.didi.dimina.ui.view

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.webkit.WebView
import androidx.core.view.allViews
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.MiniApp
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(AndroidJUnit4::class)
class NativeWebViewZoomTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-webview-zoom-test"

    @Test fun pinchThroughRenderLayerZoomsTheNativePageWithoutButtons() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        installPage(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            try {
                scenario.onActivity { sdk.startMiniProgram(it, MiniProgram(appId, name = "Zoom", path = "index")) }
                val (renderer, guest) = await("Native web-view did not mount") {
                    var views: Pair<WebView, WebView>? = null
                    instrumentation.runOnMainSync {
                        val page = MiniApp.getInstance().getBridgeList(appId).firstOrNull() ?: return@runOnMainSync
                        val view = page.parent.window.decorView.allViews.filterIsInstance<WebView>().firstOrNull {
                            it.parent is NativeComponentOverlay && it.isShown && it.isLaidOut && it.hasWindowFocus()
                        } ?: return@runOnMainSync
                        views = page.options.webview to view
                    }
                    views
                }
                var displaysButtons = false
                instrumentation.runOnMainSync {
                    displaysButtons = guest.settings.displayZoomControls
                    // Keep the real component and touch bridge, with a local, zoomable document.
                    guest.settings.blockNetworkLoads = true
                    guest.loadDataWithBaseURL(null, """
                        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5">
                        <title>Pinch</title><body style="display:grid;place-items:center;height:100vh;margin:0;font-size:32px">Zoom</body>
                    """.trimIndent(), "text/html", "UTF-8", null)
                }
                assertFalse("Native zoom buttons must stay hidden", displaysButtons)
                val initial = await("Zoomable document did not load") { scale(guest) }
                // Mount can precede the frame that makes the placeholder a touch target.
                await("Render layer did not present the web-view") {
                    afterFrame(renderer, "document.elementFromPoint(innerWidth/2, innerHeight/2)?.dataset.diminaNativeId === 'guest'")
                        .takeIf { it == "true" }
                }
                val bounds = Rect()
                instrumentation.runOnMainSync { guest.getGlobalVisibleRect(bounds) }
                assertFalse(bounds.isEmpty)
                val zoomed = pinch(guest, bounds, 0.1f, 0.4f)
                assertTrue("Spreading fingers should zoom in: $initial -> $zoomed", zoomed > initial * 1.1)
                val reduced = pinch(guest, bounds, 0.4f, 0.1f)
                assertTrue("Pinching should zoom out: $zoomed -> $reduced", reduced < zoomed * 0.9)
            } finally {
                instrumentation.runOnMainSync { sdk.destroyAllMiniPrograms() }
            }
        }
    }

    private fun scale(view: WebView) = afterFrame(view,
        "document.title === 'Pinch' && document.readyState === 'complete' && visualViewport.scale").toDoubleOrNull()

    private fun afterFrame(view: WebView, script: String): String {
        val received = CountDownLatch(1)
        lateinit var value: String
        instrumentation.runOnMainSync {
            view.postVisualStateCallback(1, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    view.evaluateJavascript(script) {
                        value = it
                        received.countDown()
                    }
                }
            })
        }
        assertTrue("WebView frame", received.await(5, TimeUnit.SECONDS))
        return value
    }

    private fun <T : Any> await(message: String, read: () -> T?): T {
        val deadline = SystemClock.uptimeMillis() + 10_000
        while (SystemClock.uptimeMillis() < deadline) {
            read()?.let { return it }
            SystemClock.sleep(50)
        }
        throw AssertionError(message)
    }

    private fun pinch(guest: WebView, bounds: Rect, start: Float, end: Float): Double {
        val actions = mutableListOf<Int>()
        val finished = CountDownLatch(1)
        instrumentation.runOnMainSync {
            guest.setOnTouchListener { _, event ->
                // Chromium may coalesce consecutive moves.
                if (event.actionMasked != MotionEvent.ACTION_MOVE || actions.lastOrNull() != MotionEvent.ACTION_MOVE) {
                    actions.add(event.actionMasked)
                }
                if (event.actionMasked == MotionEvent.ACTION_UP) finished.countDown()
                false
            }
        }
        // Inject at the screen, so the real render layer must hit-test and forward both contacts.
        val down = SystemClock.uptimeMillis()
        val fingers = Array(2) { index ->
            MotionEvent.PointerProperties().apply { id = index; toolType = MotionEvent.TOOL_TYPE_FINGER }
        }
        fun send(action: Int, count: Int, span: Float) {
            val positions = Array(count) { index ->
                MotionEvent.PointerCoords().apply {
                    x = bounds.exactCenterX() + (if (index == 0) -span else span) * bounds.width()
                    y = bounds.exactCenterY()
                    pressure = 1f
                    size = 1f
                }
            }
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, count, fingers,
                positions, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            try { instrumentation.sendPointerSync(event) } finally { event.recycle() }
        }
        val second = 1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT
        send(MotionEvent.ACTION_DOWN, 1, start)
        send(MotionEvent.ACTION_POINTER_DOWN or second, 2, start)
        val steps = 15
        for (step in 1..steps) {
            SystemClock.sleep(16) // Space the input samples over a typical pinch.
            send(MotionEvent.ACTION_MOVE, 2, start + (end - start) * step / steps)
        }
        send(MotionEvent.ACTION_POINTER_UP or second, 2, end)
        send(MotionEvent.ACTION_UP, 1, end)
        val complete = finished.await(5, TimeUnit.SECONDS)
        assertTrue("Incomplete gesture on the native page: $actions", complete)
        assertEquals(listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN,
            MotionEvent.ACTION_MOVE, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP), actions)
        return checkNotNull(scale(guest))
    }

    private fun installPage(sdk: Dimina) {
        val zip = File(context.cacheDir, "$appId.zip")
        val files = mapOf(
            "config.json" to """{"appId":"$appId","versionCode":1,"versionName":"1","path":"index"}""",
            "main/app-config.json" to """{"app":{"pages":["index"]},"modules":{"index":{}}}""",
            "main/logic.js" to """
                modDefine("app",function(){App({})});
                modDefine("index",function(){globalThis.__extraInfo={path:"index",usingComponents:{}};Page({})});
            """.trimIndent(),
            "main/index.js" to """
                modDefine("index",function(){Module({path:"index",id:"zoom",usingComponents:{},
                    render:()=>_createBlock(_resolveComponent("dd-web-view"),{id:"guest"})})});
            """.trimIndent(),
            "main/app.css" to "", "main/index.css" to "",
        )
        try {
            ZipOutputStream(zip.outputStream()).use { output ->
                files.forEach { (path, contents) ->
                    output.putNextEntry(ZipEntry(path))
                    output.write(contents.toByteArray())
                    output.closeEntry()
                }
            }
            val installed = CountDownLatch(1)
            var result: Result<JSONObject>? = null
            sdk.installMiniProgram(appId, zip.path) { result = it; installed.countDown() }
            assertTrue(installed.await(15, TimeUnit.SECONDS))
            checkNotNull(result).getOrThrow()
        } finally { zip.delete() }
    }
}
