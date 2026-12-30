package com.didi.dimina.ui.container

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.allViews
import androidx.core.view.doOnNextLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.api.device.KeyboardApi
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.MiniApp
import com.journeyapps.barcodescanner.BarcodeView
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.math.roundToInt

/** #475. Real WebView, service and host lifecycle, including mounting after onResume. */
@RunWith(AndroidJUnit4::class)
class EmbeddedMiniProgramTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-embedded-card"
    private val program = MiniProgram(appId, name = "Card", path = "pages/card")
    private fun pixels(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
    private fun main(block: () -> Unit) = instrumentation.runOnMainSync(block)
    private fun js(script: String) = MiniApp.getInstance().peekJsCore(appId)?.evaluate(script).toString()

    private fun install(sdk: Dimina, appId: String = this.appId, tabs: Boolean = false) {
        val tabBar = if (tabs) {
            ""","tabBar":{"list":[{"pagePath":"pages/card","text":"Card"},{"pagePath":"pages/other","text":"Other"}]}"""
        } else ""
        val zip = File(context.cacheDir, "$appId.zip")
        val files = mapOf(
            "config.json" to """{"appId":"$appId","name":"Card","path":"pages/card","versionCode":1,"versionName":"1"}""",
            "main/app-config.json" to """{"app":{"pages":["pages/card","pages/detail","pages/other"]$tabBar},"modules":{}}""",
            "main/logic.js" to """
                modDefine("app", () => App({
                  onLaunch() {
                    const w = wx.getWindowInfo()
                    this.first = w.windowWidth + 'x' + w.windowHeight
                  },
                  onShow(options) {
                    if (options.scene === 1038) this.lastReturn = options.referrerInfo
                  }
                }))
                modDefine("pages/card", () => Page({
                  data:{events:0},
                  onLoad() {
                    this.setData({first:getApp().first, current:getApp().first})
                    wx.onWindowResize(() => {
                      globalThis.windowChanges = (globalThis.windowChanges || 0) + 1
                      this.setData({events:this.data.events + 1})
                    })
                  },
                  onShow() { globalThis.cardShows = (globalThis.cardShows || 0) + 1 },
                  onResize() {
                    globalThis.resizeDepth = getCurrentPages().length
                    const w = wx.getSystemInfoSync()
                    this.setData({current:w.windowWidth + 'x' + w.windowHeight})
                  }
                }), {usingComponents:{}})
                modDefine("pages/detail", () => Page({
                  onResize() { globalThis.detailChanges = (globalThis.detailChanges || 0) + 1 }
                }), {usingComponents:{}})
                modDefine("pages/other", () => Page({
                  onShow() { globalThis.otherShows = (globalThis.otherShows || 0) + 1 }
                }), {usingComponents:{}})
            """.trimIndent(),
            "main/pages_card.js" to """
                modDefine("pages/card", () => Module({
                  path:"pages/card", id:"card", usingComponents:{}, pageConfig:{},
                  render: vm => _createVNode("div", {class:"card"}, [
                    _createVNode(_resolveComponent("dd-page-meta"), {"dimina-rpx-unit":"vw", "root-font-size":"16px"}),
                    _createVNode("div", {class:"panel"}, [vm.first,vm.current,vm.events].join(" "))
                  ])
                }))
            """.trimIndent(),
            "main/app.css" to "",
            "main/pages_card.css" to """
                .card{width:100%;height:20rem;padding:1rem;box-sizing:border-box}
                .panel{width:100%;height:10rem}
            """.trimIndent(),
            "main/pages_other.css" to "",
            "main/pages_other.js" to """
                modDefine("pages/other", () => Module({
                  path:"pages/other", id:"other", usingComponents:{}, pageConfig:{},
                  render: () => _createVNode("div", {}, "Other")
                }))
            """.trimIndent(),
            "main/pages_detail.css" to "",
            "main/pages_detail.js" to """
                modDefine("pages/detail", () => Module({
                  path:"pages/detail", id:"detail", usingComponents:{}, pageConfig:{},
                  render: () => _createVNode("div", {id:"detail"}, "Detail")
                }))
            """.trimIndent(),
        )
        ZipOutputStream(zip.outputStream()).use { out ->
            files.forEach { (name, file) ->
                out.putNextEntry(ZipEntry(name))
                out.write(file.toByteArray())
                out.closeEntry()
            }
        }
        val result = CompletableFuture<Unit>()
        sdk.installMiniProgram(appId, zip.path) {
            it.fold({ result.complete(Unit) }, { error -> result.completeExceptionally(error) })
        }
        result.get(15, TimeUnit.SECONDS)
        zip.delete()
    }

    private fun webView(view: View): WebView? {
        if (!view.isShown) return null
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) {
            webView(view.getChildAt(i))?.let { return it }
        }
        return null
    }

    private fun tap(view: View) {
        val xy = IntArray(2)
        main {
            view.getLocationOnScreen(xy)
            xy[0] += view.width / 2
            xy[1] += view.height / 2
        }
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, xy[0].toFloat(), xy[1].toFloat(), 0)
            instrumentation.sendPointerSync(event)
            event.recycle()
        }
        instrumentation.waitForIdleSync()
    }

    private fun awaitBack(handle: EmbeddedMiniProgram, expected: String) {
        val deadline = SystemClock.elapsedRealtime() + 5000
        var consumed = false
        do {
            if (!consumed) main { consumed = handle.navigateBack() }
            if (consumed && js("String(globalThis.dismissed)") == expected) return
            SystemClock.sleep(50)
        } while (SystemClock.elapsedRealtime() < deadline)
        assertTrue(consumed)
        assertEquals(expected, js("String(globalThis.dismissed)"))
    }

    private fun awaitDom(parent: ViewGroup, expected: String) {
        val deadline = SystemClock.elapsedRealtime() + 20000
        var last: String? = null
        do {
            val response = CompletableFuture<String?>()
            main {
                val web = webView(parent)
                if (web == null) response.complete(null)
                else web.evaluateJavascript("""
                    (function(){
                      const panel = document.querySelector('.panel')
                      if (!panel) return [document.querySelector('#detail')?.innerText, innerWidth, innerHeight].join('|')
                      return [panel.innerText, innerWidth, innerHeight,
                        parseFloat(getComputedStyle(document.documentElement).fontSize),
                        panel.offsetWidth, panel.offsetHeight].join('|')
                    })()
                """.trimIndent()) { response.complete(it) }
            }
            last = response.get(5, TimeUnit.SECONDS)
            if (last == "\"$expected\"") return
            SystemClock.sleep(80)
        } while (SystemClock.elapsedRealtime() < deadline)
        assertEquals("\"$expected\"", last)
    }

    @Test fun cardTracksItsParentAndKeepsNavigationLocal() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            lateinit var sibling: Button
            var clicks = 0
            var closes = 0
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                sibling = Button(activity).apply { setOnClickListener { clicks++ } }
                activity.setContentView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    // Android 15+ lays out edge to edge. Keep the injected tap
                    // clear of the status bar and display cutout.
                    gravity = Gravity.CENTER
                    addView(sibling, pixels(120), pixels(48))
                    addView(card, pixels(350), pixels(320))
                })
                handle = sdk.launchEmbedded(activity, card, program) { closes++ }
                assertTrue(runCatching { sdk.launchEmbedded(activity, FrameLayout(activity), program) }.isFailure)
                assertTrue(runCatching { sdk.startMiniProgram(activity, program) }.isFailure)
                assertTrue(runCatching { sdk.startMiniProgram(activity, program.copy(root = false)) }.isFailure)
                assertTrue(runCatching { DiminaActivity.launch(activity, program) }.isFailure)
                val other = program.copy(appId = "dimina-another-card")
                assertTrue(runCatching { sdk.launchEmbedded(activity, card, other) }.isFailure)
                assertFalse(MiniApp.getInstance().isRunning(other.appId))
            }
            try {
                awaitDom(card, "350x320 350x320 0|350|320|16|318|160")
                js("wx.showLoading({title:'Loading',mask:true})")
                instrumentation.waitForIdleSync()
                tap(sibling)
                js("wx.hideLoading()")
                js("wx.showModal({title:'Test',success:r=>{if(r.cancel)globalThis.dismissed='modal'}})")
                awaitBack(handle, "modal")
                js("wx.showActionSheet({itemList:['one'],fail:r=>{globalThis.dismissed=r.errMsg}})")
                awaitBack(handle, "showActionSheet:fail cancel")
                scenario.onActivity {
                    assertEquals(1, clicks)
                    card.layoutParams = LinearLayout.LayoutParams(pixels(280), pixels(260))
                }
                awaitDom(card, "350x320 280x260 1|280|260|16|248|160")
                js("wx.navigateTo({url:'/pages/detail'})")
                awaitDom(card, "Detail|280|260")
                scenario.onActivity {
                    assertFalse(it.isFinishing)
                    card.layoutParams = LinearLayout.LayoutParams(pixels(350), pixels(320))
                }
                awaitDom(card, "Detail|350|320")
                main { assertTrue(handle.navigateBack()) }
                awaitDom(card, "350x320 350x320 2|350|320|16|318|160")
                assertEquals("1", js("String(resizeDepth)"))
                scenario.onActivity {
                    assertFalse(handle.navigateBack())
                    handle.hide()
                    assertFalse(card.getChildAt(0).isShown)
                    handle.show()
                }
                awaitDom(card, "350x320 350x320 2|350|320|16|318|160")
                scenario.onActivity {
                    assertTrue(sdk.closeMiniProgram(appId))
                    assertTrue(handle.isClosed)
                    assertEquals(0, card.childCount)
                    assertFalse(it.isFinishing)
                    assertTrue(sibling.performClick())
                    assertEquals(2, clicks)
                }
            } finally {
                main { handle.close() }
            }
            assertEquals(1, closes)
            assertFalse(MiniApp.getInstance().isRunning(appId))
        }
    }

    @Test fun zeroSizeRelaunchExitAndRemountStayInTheHost() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        lateinit var last: EmbeddedMiniProgram
        var closes = 0
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            val exited = CompletableFuture<Unit>()
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, 0, 0) })
                sdk.launchEmbedded(activity, card, program) { closes++ }.close()
                assertEquals(0, card.childCount)
                assertFalse(MiniApp.getInstance().isRunning(appId))
                handle = sdk.launchEmbedded(activity, card, program) {
                    closes++
                    exited.complete(Unit)
                }
            }
            instrumentation.waitForIdleSync()
            scenario.onActivity {
                assertEquals(0, card.width)
            }
            // At higher densities a non-zero physical size can still be 0 CSS pixels.
            if (context.resources.displayMetrics.density > 2f) {
                val laidOut = CompletableFuture<Unit>()
                main {
                    card.doOnNextLayout { laidOut.complete(Unit) }
                    card.layoutParams = FrameLayout.LayoutParams(1, 1)
                }
                laidOut.get(5, TimeUnit.SECONDS)
                main {
                    val page = DiminaActivity.activityRegistry.lastRegistered(appId)!!
                    assertNull(page.viewport)
                    assertNull("Loading must wait for a positive logical size",
                        DiminaPage::class.java.getDeclaredField("initializationJob").apply {
                            isAccessible = true
                        }.get(page))
                }
            }
            main { card.layoutParams = FrameLayout.LayoutParams(pixels(280), pixels(260)) }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|280|260")
            js("wx.reLaunch({url:'/pages/card'})")
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            assertEquals("1", js("String(getCurrentPages().length)"))
            main { assertFalse(handle.navigateBack()) }
            js("wx.exitMiniProgram({})")
            exited.get(10, TimeUnit.SECONDS)
            scenario.onActivity { activity ->
                assertTrue(handle.isClosed)
                assertFalse(activity.isFinishing)
                assertEquals(0, card.childCount)
                last = sdk.launchEmbedded(activity, card, program) { closes++ }
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
        }
        assertTrue(last.isClosed)
        assertEquals(3, closes)
        assertFalse(MiniApp.getInstance().isRunning(appId))
    }

    @Test fun guestMiniProgramReturnsToTheSameCardThroughJsAndHostBack() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val guest = "dimina-embedded-guest"
        install(sdk)
        install(sdk, guest)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(350), pixels(320)) })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "350x320 350x320 0|350|320|16|318|160")
            js("wx.navigateToMiniProgram({appId:'$guest'})")
            awaitDom(card, "Detail|350|320")
            main { card.layoutParams = FrameLayout.LayoutParams(pixels(280), pixels(260)) }
            awaitDom(card, "Detail|280|260")
            MiniApp.getInstance().peekJsCore(guest)!!.evaluate("wx.navigateBackMiniProgram({extraData:{value:42}})")
            awaitDom(card, "350x320 280x260 1|280|260|16|248|160")
            assertEquals(guest, js("getApp().lastReturn.appId"))
            assertEquals("42", js("String(getApp().lastReturn.extraData.value)"))
            assertFalse(MiniApp.getInstance().isRunning(guest))

            js("wx.navigateToMiniProgram({appId:'$guest'})")
            awaitDom(card, "Detail|280|260")
            main { assertTrue(handle.navigateBack()) }
            awaitDom(card, "350x320 280x260 1|280|260|16|248|160")
            assertFalse(MiniApp.getInstance().isRunning(guest))
            scenario.onActivity {
                assertFalse(handle.navigateBack())
                assertFalse(handle.isClosed)
                assertFalse(it.isFinishing)
                handle.close()
            }
        }
    }

    @Test fun replacingCardPromptsCompletesBothRequestsExactlyOnce() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(280), pixels(260)) })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            for (api in listOf("showActionSheet", "showModal")) {
                js("""
                    globalThis.dismissed = '';
                    for (const id of [1,2]) wx.$api({
                      itemList:[String(id)], title:String(id),
                      success:r=>{if(r.cancel) globalThis.dismissed += id + 'cancel'},
                      fail:r=>{if(r.errMsg.endsWith('fail cancel')) globalThis.dismissed += id + 'cancel'},
                      complete:r=>{if(r.cancel || r.errMsg.endsWith('fail cancel')) globalThis.dismissed += id + 'done'}
                    })
                """.trimIndent())
                instrumentation.waitForIdleSync()
                awaitBack(handle, "1cancel1done2cancel2done")
                main { assertFalse(handle.navigateBack()) }
            }
        }
    }

    @Test fun hostClosingOrReinstallingTheOpenerAlsoReleasesItsGuest() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val guest = "dimina-embedded-guest"
        install(sdk)
        install(sdk, guest)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            var closes = 0
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(280), pixels(260)) })
            }
            repeat(2) { iteration ->
                lateinit var handle: EmbeddedMiniProgram
                scenario.onActivity { handle = sdk.launchEmbedded(it, card, program) { closes++ } }
                awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
                js("wx.navigateToMiniProgram({appId:'$guest'})")
                awaitDom(card, "Detail|280|260")
                if (iteration == 0) main { assertTrue(sdk.closeMiniProgram(appId)) } else install(sdk)
                scenario.onActivity {
                    assertTrue("The guest must not outlive the host's card", handle.isClosed)
                    assertEquals(0, card.childCount)
                    assertEquals(iteration + 1, closes)
                    assertFalse(it.isFinishing)
                }
                assertFalse(MiniApp.getInstance().isRunning(appId))
                assertFalse(MiniApp.getInstance().isRunning(guest))
            }
        }
    }

    @Test fun lateRestartCannotTearDownTheOpenerBehindItsGuest() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val guest = "dimina-embedded-guest"
        install(sdk)
        install(sdk, guest)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(280), pixels(260)) })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            val opener = DiminaActivity.activityRegistry.lastRegistered(appId)!!
            val runtime = MiniApp.getInstance().peekJsCore(appId)!!
            js("wx.navigateToMiniProgram({appId:'$guest'})")
            awaitDom(card, "Detail|280|260")
            main { opener.restartMiniProgram("pages/detail") }
            assertSame("Hidden opener lost its runtime", runtime, MiniApp.getInstance().peekJsCore(appId))
            main { assertTrue(handle.navigateBack()) }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|280|260")
            main {
                val detail = DiminaActivity.activityRegistry.lastRegistered(appId)!!
                opener.navigateToMiniProgram(program.copy(appId = guest))
                assertTrue(detail.isMiniProgramForeground())
                assertFalse(MiniApp.getInstance().isRunning(guest))
                detail.enableAlertBeforeUnload("Leave?")
                assertTrue(handle.navigateBack())
                assertTrue(handle.navigateBack())
                assertFalse("Second back should dismiss the confirmation", detail.dismissEmbeddedOverlay())
                detail.disableAlertBeforeUnload()
                assertTrue(handle.navigateBack())
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
        }
    }

    @Test fun detailResizedToTheLastTabSizeStillDispatchesWindowResize() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk, tabs = true)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(350), pixels(320)) })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            val density = context.resources.displayMetrics.density
            val tabBar = pixels(49) + (density * 0.5f).roundToInt()
            fun contentHeight(height: Int) = ((pixels(height) - tabBar) / density).roundToInt()
            val first = contentHeight(320)
            val target = contentHeight(300)
            awaitDom(card, "350x$first 350x$first 0|350|$first|16|318|160")
            main { card.layoutParams = FrameLayout.LayoutParams(pixels(350), pixels(300)) }
            awaitDom(card, "350x$first 350x$target 1|350|$target|16|318|160")
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|350|300")
            assertEquals("1", js("String(globalThis.windowChanges)"))
            main { card.layoutParams = FrameLayout.LayoutParams(pixels(350), pixels(target)) }
            awaitDom(card, "Detail|350|$target")
            val script = "[globalThis.windowChanges,globalThis.detailChanges].join(',')"
            val deadline = SystemClock.elapsedRealtime() + 5000
            while (js(script) != "2,1" && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)
            assertEquals("2,1", js(script))
            main { assertTrue(handle.navigateBack()) }
            val returned = contentHeight(target)
            awaitDom(card, "350x$first 350x$returned 3|350|$returned|16|318|160")
        }
    }

    @Test fun switchingFromDetailToAnotherTabDoesNotShowThePreviousTab() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk, tabs = true)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(350), pixels(320)) })
                sdk.launchEmbedded(activity, card, program)
            }
            val density = context.resources.displayMetrics.density
            val first = ((pixels(320) - pixels(49) - (density * 0.5f).roundToInt()) / density).roundToInt()
            awaitDom(card, "350x$first 350x$first 0|350|$first|16|318|160")
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|350|320")
            main { card.layoutParams = FrameLayout.LayoutParams(pixels(280), pixels(260)) }
            awaitDom(card, "Detail|280|260")
            js("wx.switchTab({url:'/pages/other'})")
            val deadline = SystemClock.elapsedRealtime() + 10000
            while (js("String(globalThis.otherShows)") != "1" && SystemClock.elapsedRealtime() < deadline) {
                SystemClock.sleep(50)
            }
            assertEquals("1,1,1", js("[globalThis.cardShows,globalThis.otherShows,globalThis.windowChanges].join(',')"))
        }
    }

    @Test fun delayedPackageActivationRestartsOnlyTheIntendedRuntime() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val guest = "dimina-embedded-guest"
        install(sdk)
        install(sdk, guest)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(280), pixels(260)) })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            val root = "280x260 280x260 0|280|260|16|248|160"
            awaitDom(card, root)
            val apps = MiniApp.getInstance()
            val original = apps.peekJsCore(appId)!!
            js("wx.navigateToMiniProgram({appId:'$guest'})")
            awaitDom(card, "Detail|280|260")
            main {
                handle.packageActivated(appId, original)
                assertSame(original, apps.peekJsCore(appId))
                assertTrue(apps.isRunning(guest))
                assertTrue(handle.navigateBack())
            }
            awaitDom(card, root)
            val next = apps.peekJsCore(appId)!!
            assertNotSame(original, next)
            assertFalse(apps.isRunning(guest))
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|280|260")
            main {
                handle.packageActivated(appId, original)
                assertSame(next, apps.peekJsCore(appId))
                handle.packageActivated(appId, next)
            }
            awaitDom(card, root)
            assertNotSame(next, apps.peekJsCore(appId))
            main { assertFalse(handle.navigateBack()) }
        }
    }

    @SdkSuppress(minSdkVersion = 28)
    @Test fun scannerIsClippedAndCancelsOnceWithoutTakingOverTheHost() {
        assumeTrue(context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY))
        if (context.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            // Grant only on a test emulator. Real devices require an explicit camera grant.
            assumeTrue(android.os.Build.HARDWARE in setOf("ranchu", "goldfish"))
            instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.CAMERA)
        }
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            lateinit var sibling: Button
            var clicks = 0
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                sibling = Button(activity).apply { setOnClickListener { clicks++ } }
                activity.setContentView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER
                    addView(sibling, pixels(120), pixels(48))
                    addView(card, pixels(280), pixels(260))
                })
                handle = sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            js("""
                globalThis.finished=0
                wx.scanCode({fail:r=>globalThis.dismissed=r.errMsg,
                  complete:r=>{if(r.errMsg==='scanCode:fail cancel') globalThis.finished++}})
            """.trimIndent())
            fun scanner() = card.allViews.filterIsInstance<BarcodeView>().firstOrNull()
            val deadline = SystemClock.elapsedRealtime() + 8000
            var ready = false
            while (!ready && SystemClock.elapsedRealtime() < deadline) {
                main { ready = scanner()?.isPreviewActive == true }
                if (!ready) SystemClock.sleep(50)
            }
            assertTrue("Scanner preview never started: " + js("String(globalThis.dismissed)"), ready)
            main {
                val view = scanner()!!
                assertTrue(view.isUseTextureView)
                assertEquals(card.width, view.width)
                assertEquals(card.height, view.height)
            }
            tap(sibling)
            js("wx.showModal({title:'Over scanner',complete:r=>{if(r.cancel)globalThis.dismissed='modal'}})")
            instrumentation.waitForIdleSync()
            awaitBack(handle, "modal")
            main { assertNotNull(scanner()) }
            awaitBack(handle, "scanCode:fail cancel")
            main {
                assertEquals(1, clicks)
                assertNull(scanner())
                assertFalse(handle.navigateBack())
            }
            assertEquals("1", js("String(globalThis.finished)"))
        }
    }

    @Test fun mountingOrNavigatingDoesNotStealFocusFromTheHost() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var editor: EditText
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                editor = EditText(activity).apply { showSoftInputOnFocus = false }
                activity.setContentView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(editor, pixels(200), pixels(48))
                    addView(card, pixels(280), pixels(260))
                })
                assertTrue(editor.requestFocus())
                sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            scenario.onActivity { assertSame(editor, it.currentFocus) }
            js("wx.navigateTo({url:'/pages/detail'})")
            awaitDom(card, "Detail|280|260")
            scenario.onActivity { assertSame(editor, it.currentFocus) }
        }
    }

    @Test fun keyboardOnlyMovesTheCardByTheActualOverlap() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            scenario.onActivity { activity ->
                card = FrameLayout(activity)
                activity.setContentView(FrameLayout(activity).apply { addView(card, pixels(280), pixels(260)) })
                sdk.launchEmbedded(activity, card, program)
            }
            awaitDom(card, "280x260 280x260 0|280|260|16|248|160")
            lateinit var web: WebView
            lateinit var page: DiminaPage
            lateinit var surface: View
            var gap = 0
            fun dispatchIme(height: Int) {
                ViewCompat.dispatchApplyWindowInsets(surface, WindowInsetsCompat.Builder()
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, height)).build())
            }
            scenario.onActivity {
                web = webView(card)!!
                assertTrue(web.requestFocus())
                page = DiminaActivity.activityRegistry.lastRegistered(appId)!!
                surface = page.embedded!!.surfaceFor(page)!!
                val coords = IntArray(2)
                surface.getLocationInWindow(coords)
                gap = surface.rootView.height - coords[1] - surface.height
                assertTrue(gap > pixels(12))
                page.adjustViewPosition(12.0)
                dispatchIme(gap)
                assertEquals("The keyboard is below the card", 0f, web.translationY, 0.5f)
                repeat(2) {
                    dispatchIme(gap + pixels(5))
                    assertEquals(0f, web.translationY, 0.5f)
                    dispatchIme(gap + pixels(60))
                    assertEquals(-pixels(48).toFloat(), web.translationY, 1f)
                }
                page.adjustViewPosition(20.0)
                assertEquals(-pixels(40).toFloat(), web.translationY, 1f)
                val keyboard = KeyboardApi()
                for (bottom in listOf(-32, 0)) {
                    page.adjustViewPosition(20.0)
                    keyboard.handleAction(page, appId, "adjustPosition", JSONObject().put("bottom", bottom)) {}
                    assertEquals("Input bottom=$bottom", -pixels(60).toFloat(), web.translationY, 1f)
                }
                // Switching to an input that opts out of adjustment sends
                // focusout but no new position or window insets.
                web.evaluateJavascript("document.dispatchEvent(new FocusEvent('focusout'))", null)
            }
            val deadline = SystemClock.elapsedRealtime() + 5000
            var offset = -1f
            do {
                main { offset = web.translationY }
                if (offset != 0f) SystemClock.sleep(50)
            } while (offset != 0f && SystemClock.elapsedRealtime() < deadline)
            assertEquals("DOM focusout clears the adjustment", 0f, offset, 0.5f)
            scenario.onActivity {
                dispatchIme(gap + pixels(64))
                assertEquals(0f, web.translationY, 0.5f)
                page.adjustViewPosition(20.0)
                assertEquals(-pixels(44).toFloat(), web.translationY, 1f)
                val editor = EditText(it).apply { showSoftInputOnFocus = false }
                (card.parent as FrameLayout).addView(editor,
                    FrameLayout.LayoutParams(pixels(220), pixels(48), Gravity.BOTTOM))
                assertTrue(editor.requestFocus())
                surface.viewTreeObserver.dispatchOnPreDraw()
                assertEquals("The host owns focus now", 0f, web.translationY, 0.5f)
                dispatchIme(0)
                assertEquals(0f, web.translationY, 0.5f)
            }
        }
    }

    @Test fun separateCardsKeepTheirOwnViewportAndLifetime() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val other = program.copy(appId = "dimina-another-card")
        install(sdk)
        install(sdk, other.appId)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var first: FrameLayout
            lateinit var second: FrameLayout
            lateinit var a: EmbeddedMiniProgram
            lateinit var b: EmbeddedMiniProgram
            scenario.onActivity { activity ->
                first = FrameLayout(activity)
                second = FrameLayout(activity)
                activity.setContentView(LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(first, pixels(280), pixels(260))
                    addView(second, pixels(350), pixels(320))
                })
                a = sdk.launchEmbedded(activity, first, program)
                b = sdk.launchEmbedded(activity, second, other)
            }
            awaitDom(first, "280x260 280x260 0|280|260|16|248|160")
            awaitDom(second, "350x320 350x320 0|350|320|16|318|160")
            main { first.layoutParams = LinearLayout.LayoutParams(pixels(300), pixels(250)) }
            awaitDom(first, "280x260 300x250 1|300|250|16|268|160")
            main { a.close() }
            awaitDom(second, "350x320 350x320 0|350|320|16|318|160")
            scenario.onActivity { activity ->
                assertTrue(a.isClosed)
                assertFalse(b.isClosed)
                sdk.destroyAllMiniPrograms()
                assertTrue(b.isClosed)
                assertEquals(0, second.childCount)
                assertFalse(activity.isFinishing)
            }
        }
    }
}
