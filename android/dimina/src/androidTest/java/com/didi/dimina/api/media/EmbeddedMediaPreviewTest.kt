package com.didi.dimina.api.media

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.compose.ui.platform.ComposeView
import androidx.core.view.allViews
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.MiniApp
import com.didi.dimina.ui.container.EmbeddedMiniProgram
import com.didi.dimina.ui.container.ImagePreviewActivity
import com.didi.dimina.ui.container.MediaPreviewActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.OutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.math.roundToInt

@RunWith(AndroidJUnit4::class)
class EmbeddedMediaPreviewTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-embedded-preview"
    private lateinit var card: FrameLayout
    private lateinit var sibling: Button
    private lateinit var handle: EmbeddedMiniProgram
    private var clicks = 0

    private fun pixels(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
    private fun main(block: () -> Unit) = instrumentation.runOnMainSync(block)
    private fun js(script: String) = MiniApp.getInstance().peekJsCore(appId)?.evaluate(script).toString()

    @Test fun fullScreenLaunchersStillDisplayTheirOwnPreviewActivities() {
        val image = File.createTempFile("preview", ".png", context.cacheDir)
        try {
            image.outputStream().use(::writeImage)
            ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
                fun verify(type: Class<out Activity>, launch: (Activity) -> Unit) {
                    val monitor = instrumentation.addMonitor(type.name, null, false)
                    try {
                        scenario.onActivity { launch(it) }
                        val preview = checkNotNull(instrumentation.waitForMonitorWithTimeout(monitor, 10_000))
                        try {
                            assertEquals(type, preview.javaClass)
                            await("missing full-screen image in ${type.simpleName}") {
                                val frame = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
                                val pixel = frame.getPixel(frame.width / 2, frame.height / 2)
                                frame.recycle()
                                isMagenta(pixel)
                            }
                        } finally {
                            main { preview.finish() }
                        }
                        await("native host did not regain focus after ${type.simpleName}") {
                            var resumed = false
                            scenario.onActivity { resumed = it.hasWindowFocus() }
                            resumed
                        }
                    } finally {
                        instrumentation.removeMonitor(monitor)
                    }
                }
                verify(ImagePreviewActivity::class.java) { ImagePreviewActivity.launch(it, listOf(image.path)) }
                verify(MediaPreviewActivity::class.java) {
                    MediaPreviewActivity.launch(it, listOf(MediaPreviewActivity.Item(image.path, "image")), 0)
                }
            }
        } finally {
            image.delete()
        }
    }

    @Test fun localImageAndVideoKeepTheNativeButtonAndBackStackUsable() = withCard {
        call("previewImage", "urls:['/image.png']")
        await("previewImage did not render inside the card") { imageIsVisible() }
        tap(sibling)
        main {
            assertEquals(1, clicks)
            assertTrue(handle.navigateBack())
            assertFalse(handle.navigateBack())
        }
        await("previewImage remained after host back") { !imageIsVisible() }

        call("previewMedia", "sources:[{url:'/image.png'}]")
        await("previewMedia did not render the local image") { imageIsVisible() }
        tap(card)
        await("tapping the image did not close previewMedia") { !imageIsVisible() }

        call("previewMedia", "current:1, sources:[{url:'/image.png'}, {type:'video',url:'/clip.mp4'}]")
        await("previewMedia did not play the selected video in the card") {
            var rendered = false
            main {
                val texture = card.allViews.filterIsInstance<TextureView>().firstOrNull { it.isAvailable && it.isShown }
                texture?.getBitmap(8, 8)?.let { frame ->
                    val color = frame.getPixel(1, 1)
                    rendered = maxOf(Color.red(color), Color.green(color), Color.blue(color)) > 160
                    frame.recycle()
                }
            }
            rendered
        }
        tap(sibling)
        main {
            assertEquals(2, clicks)
            assertTrue(handle.navigateBack())
            assertFalse(handle.navigateBack())
            assertFalse(handle.isClosed)
        }
        // Compose removes the AndroidView on its next frame. The main queue can
        // become idle before that frame has been dispatched.
        await("video surface remained attached after closing the preview") {
            var detached = false
            main { detached = card.allViews.none { it is TextureView } }
            detached
        }
    }

    @Test fun longPressMenuAppearsAboveTheImageAndKeepsSaveFeedbackInTheCard() = withCard {
        call("previewImage", "urls:['/image.png']")
        await("preview image missing") { imageIsVisible() }
        openImageMenu()
        tap(sibling)
        main {
            assertEquals(1, clicks)
            assertTrue(handle.navigateBack())
        }
        await("menu back should reveal the same preview") { imageIsVisible() }
        main { assertTrue(handle.navigateBack()) }

        // An undecodable local file exercises the error feedback without
        // adding a test photo to the device gallery.
        call("previewImage", "urls:['/broken.png']")
        await("second preview did not appear") { Color.red(sampleCard()) < 30 }
        openImageMenu()
        tap(card, fromBottom = 68)
        await("save result was not presented inside the card") {
            var inCard = false
            main { inCard = card.allViews.filterIsInstance<ComposeView>().count { it.isShown } == 2 }
            inCard
        }
        tap(sibling)
        main {
            assertEquals(2, clicks)
            assertTrue(handle.navigateBack())
            assertFalse(handle.navigateBack())
        }
    }

    @Test fun mediaMenuBackSettlesEachRequestOnce() = withCard {
        for (api in listOf("chooseImage", "chooseMedia", "chooseVideo")) {
            call(api, "sourceType:['camera','album']", expectedFailure = "cancel")
            main { assertFalse(handle.navigateBack()) }
        }
        js("""
            globalThis.results = []
            wx.chooseImage({complete:r=>results.push(r.errMsg)})
            wx.chooseMedia({complete:r=>results.push(r.errMsg)})
        """.trimIndent())
        await("replaced request did not settle") { js("results.join('|')") == "chooseImage:fail cancel" }
        main { assertTrue(handle.navigateBack()) }
        await("newer menu was not cancelled") { js("results.length >= 2") == "true" }
        assertEquals("chooseImage:fail cancel|chooseMedia:fail cancel", js("results.join('|')"))
    }

    @Test fun invalidSelectionCannotLeaveThePickerBusy() = withCard {
        call("chooseMedia", "sourceType:['album'], mediaType:[]", expectedFailure = "invalid mediaType")
        for (api in listOf("chooseImage", "chooseMedia")) {
            call(api, "sourceType:['album'], count:0", expectedFailure = "invalid count")
        }
        for (api in listOf("chooseMedia", "chooseVideo")) {
            call(api, "sourceType:[]", expectedFailure = "invalid sourceType")
        }
        main { assertFalse(handle.navigateBack()) }
        call("chooseMedia", "mediaType:['mix']", expectedFailure = "cancel")
    }

    private fun call(api: String, arguments: String, expectedFailure: String? = null) {
        js("""
            globalThis.results = [];
            wx.$api({
                $arguments,
                success:r=>results.push('success '+r.errMsg),
                fail:r=>results.push('fail '+r.errMsg),
                complete:r=>results.push('complete '+r.errMsg)
            })
        """.trimIndent())
        if (expectedFailure == "cancel") {
            var dismissed = false
            await("no in-card menu for $api") {
                main { dismissed = handle.navigateBack() }
                dismissed
            }
        }
        await("$api did not settle") { js("results.length >= 2") == "true" }
        val status = if (expectedFailure == null) "ok" else "fail $expectedFailure"
        val callback = if (expectedFailure == null) "success" else "fail"
        assertEquals("$callback $api:$status|complete $api:$status", js("results.join('|')"))
    }

    private fun center(view: View): IntArray = IntArray(2).also { xy ->
        main {
            assertTrue(view.hasWindowFocus())
            view.getLocationOnScreen(xy)
            xy[0] += view.width / 2
            xy[1] += view.height / 2
        }
    }

    private fun sampleCard(fromBottom: Int? = null): Int {
        val xy = center(card)
        if (fromBottom != null) main {
            xy[0] += pixels(84)
            xy[1] += card.height / 2 - pixels(fromBottom)
        }
        val screenshot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
        val color = screenshot.getPixel(xy[0], xy[1])
        screenshot.recycle()
        return color
    }

    private fun imageIsVisible() = isMagenta(sampleCard())
    private fun isMagenta(color: Int) = Color.red(color) > 220 && Color.green(color) < 40 && Color.blue(color) > 220

    private fun openImageMenu() {
        press(card) {
            await("long-press menu was not rendered above the preview") {
                val color = sampleCard(fromBottom = 68)
                minOf(Color.red(color), Color.green(color), Color.blue(color)) > 235
            }
        }
    }

    private fun tap(view: View, fromBottom: Int? = null) = press(view, fromBottom) {}

    private fun press(view: View, fromBottom: Int? = null, whilePressed: () -> Unit) {
        val xy = center(view)
        if (fromBottom != null) main { xy[1] += view.height / 2 - pixels(fromBottom) }
        val start = SystemClock.uptimeMillis()
        fun send(action: Int) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, xy[0].toFloat(), xy[1].toFloat(), 0)
            instrumentation.sendPointerSync(event)
            event.recycle()
        }
        send(MotionEvent.ACTION_DOWN)
        try { whilePressed() } finally { send(MotionEvent.ACTION_UP) }
        instrumentation.waitForIdleSync()
    }

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        do {
            if (condition()) return
            SystemClock.sleep(65)
        } while (SystemClock.elapsedRealtime() < deadline)
        throw AssertionError(message)
    }

    private fun withCard(test: () -> Unit) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val zip = File(context.cacheDir, "$appId.zip")
        writeFixture(zip)
        val installed = CompletableFuture<Unit>()
        sdk.installMiniProgram(appId, zip.path) { result ->
            result.fold({ installed.complete(Unit) }, { installed.completeExceptionally(it) })
        }
        installed.get(15, TimeUnit.SECONDS)
        zip.delete()
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                sibling = Button(activity).apply { setOnClickListener { clicks++ } }
                activity.setContentView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER
                    addView(sibling, pixels(120), pixels(48))
                    addView(card, pixels(280), pixels(260))
                })
                handle = sdk.launchEmbedded(activity, card, MiniProgram(appId, path = "pages/main"))
            }
            try {
                await("host did not become interactive") {
                    var focused = false
                    main { focused = card.hasWindowFocus() }
                    focused && js("globalThis.previewReady") == "true"
                }
                test()
            } finally {
                main { handle.close() }
            }
        }
    }

    private fun writeImage(output: OutputStream) {
        val bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.MAGENTA)
        try { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) } finally { bitmap.recycle() }
    }

    private fun writeFixture(file: File) {
        ZipOutputStream(file.outputStream()).use { zip ->
            fun add(name: String, content: String) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(content.toByteArray())
                zip.closeEntry()
            }
            add("config.json", """{"appId":"$appId","path":"pages/main","versionCode":1,"versionName":"1"}""")
            add("main/app-config.json", """{"app":{"pages":["pages/main"]},"modules":{}}""")
            add("main/app.css", "")
            add("main/pages_main.css", "")
            add("main/broken.png", "not an image")
            add("main/logic.js", """
                modDefine("app", () => App({}))
                modDefine("pages/main", () => Page({onReady(){globalThis.previewReady=true}}), {usingComponents:{}})
            """.trimIndent())
            add("main/pages_main.js", """
                modDefine("pages/main", () => Module({
                  path:"pages/main", id:"main", usingComponents:{}, pageConfig:{},
                  render: () => _createVNode("div", {}, "Preview")
                }))
            """.trimIndent())
            zip.putNextEntry(ZipEntry("main/image.png"))
            writeImage(zip)
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("main/clip.mp4"))
            instrumentation.context.assets.open("video-portrait.mp4").use { it.copyTo(zip) }
            zip.closeEntry()
        }
    }
}
