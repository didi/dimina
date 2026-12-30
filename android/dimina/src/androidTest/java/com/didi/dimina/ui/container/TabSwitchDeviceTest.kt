package com.didi.dimina.ui.container

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.MiniApp
import com.didi.dimina.ui.view.MiniProgramWebView
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.math.roundToInt

/** #477. Compare the active native view, the routes observed in onShow and the cached views' bounds. */
@RunWith(AndroidJUnit4::class)
class TabSwitchDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-tab-switch"
    private val program = MiniProgram(appId, name = "Tabs", path = "pages/a")
    private fun pixels(dp: Int) = (dp * context.resources.displayMetrics.density).roundToInt()
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun js(script: String) = MiniApp.getInstance().peekJsCore(appId)?.evaluate(script).toString()

    @Test fun fullScreenTabsKeepTheirOwnNavigationInsets() = checkTabs(embedded = false)

    @Test fun embeddedTabsFillTheCardWithoutNativeNavigationInsets() = checkTabs(embedded = true)

    private fun checkTabs(embedded: Boolean) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        install(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var host: LoadingTestActivity
            lateinit var card: FrameLayout
            var handle: EmbeddedMiniProgram? = null
            scenario.onActivity {
                host = it
                if (embedded) {
                    card = FrameLayout(it)
                    it.setContentView(FrameLayout(it).apply {
                        addView(card, FrameLayout.LayoutParams(pixels(280), pixels(260), Gravity.CENTER))
                    })
                    handle = sdk.launchEmbedded(it, card, program)
                } else {
                    sdk.startMiniProgram(it, program)
                }
            }
            try {
                val a = awaitTab("pages/a", 1)
                val first = bounds(a)
                // Use the real native tab bar to visit B, then the business route guard on cached tabs.
                tap(first.left + first.width() * 3 / 4, first.bottom + pixels(24))
                val b = awaitTab("pages/b", 2)
                val second = bounds(b)
                var touchesOnA = 0
                assertEquals(first, bounds(a))
                assertEquals(first.bottom, second.bottom)
                if (embedded) {
                    assertEquals(first, second)
                    main { assertEquals(card.width, a.width) }
                    assertEquals(
                        (first.height() / context.resources.displayMetrics.density).roundToInt().toString(),
                        js("String(wx.getWindowInfo().windowHeight)"),
                    )
                } else {
                    assertTrue("The default tab needs a native app bar", second.top > first.top)
                    main {
                        a.setOnTouchListener { _, event ->
                            if (event.action == MotionEvent.ACTION_DOWN) touchesOnA++
                            false
                        }
                    }
                    tap(second.centerX(), second.top - pixels(24))
                    main { assertEquals("Touch leaked through the native app bar", 0, touchesOnA) }
                }

                assertEquals("true", js("getApp().select('pages/a')"))
                assertSame(a, awaitTab("pages/a", 3))
                assertEquals(second, bounds(b))
                if (!embedded) {
                    // The same screen coordinate must reach A when its custom navigation is visible.
                    tap(second.centerX(), second.top - pixels(24))
                    main { assertEquals(1, touchesOnA) }
                }
                assertEquals("true", js("getApp().select('pages/b')"))
                assertSame(b, awaitTab("pages/b", 4))
                assertEquals("false", js("getApp().select('pages/b')"))
                assertEquals(first, bounds(a))
                assertEquals(second, bounds(b))

                js("wx.navigateTo({url:'/pages/detail'})")
                await("Detail did not load") { js("getApp().ready['pages/detail']") == "true" }
                assertEquals("pages/b,pages/detail", js("getApp().routes()"))
                js("wx.switchTab({url:'/pages/a'})")
                assertSame(a, awaitTab("pages/a", 5))
                assertEquals("pages/a,pages/b,pages/a,pages/b,pages/a", js("getApp().shown.join(',')"))

                js("for (const tab of ['b','a','b']) wx.switchTab({url:'/pages/' + tab})")
                assertSame(b, awaitTab("pages/b", 8))
                assertEquals("pages/b,pages/a,pages/b", js("getApp().shown.slice(5).join(',')"))
            } finally {
                main { if (embedded) handle?.close() else sdk.destroyAllMiniPrograms() }
                await("Host did not regain focus") {
                    var focused = false
                    main { focused = host.hasWindowFocus() }
                    focused
                }
            }
        }
    }

    private fun awaitTab(route: String, visit: Int): WebView {
        var active: WebView? = null
        await("Tab $route was not visible on visit $visit") {
            main {
                active = MiniApp.getInstance().getBridgeList(appId).firstOrNull {
                    val web = it.options.webview
                    it.options.pathInfo.pagePath == route && it.page.isInteractivePageWebView(web) &&
                        (web as MiniProgramWebView).isPageActive && web.isLaidOut && !web.isLayoutRequested
                }?.options?.webview
            }
            active != null && js("getApp().ready['$route'] && getApp().shown.length >= $visit") == "true"
        }
        assertEquals(route, js("getApp().shown[${visit - 1}]"))
        assertEquals(route, js("getApp().routes()"))
        return checkNotNull(active)
    }

    private fun bounds(web: WebView): Rect {
        val rect = Rect()
        main {
            val xy = IntArray(2)
            web.getLocationOnScreen(xy)
            rect.set(xy[0], xy[1], xy[0] + web.width, xy[1] + web.height)
        }
        return rect
    }

    private fun tap(x: Int, y: Int) {
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x.toFloat(), y.toFloat(), 0)
            try { instrumentation.sendPointerSync(event) } finally { event.recycle() }
        }
    }

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 15000
        while (!condition()) {
            if (SystemClock.uptimeMillis() >= deadline) fail(message)
            SystemClock.sleep(50)
        }
    }

    private fun install(sdk: Dimina) {
        val zip = File(context.cacheDir, "$appId.zip")
        val pages = listOf("pages/a", "pages/b", "pages/detail")
        ZipOutputStream(zip.outputStream()).use { output ->
            fun file(path: String, content: String = "") {
                output.putNextEntry(ZipEntry(path))
                output.write(content.toByteArray())
                output.closeEntry()
            }
            file("config.json", """{"appId":"$appId","versionCode":1,"versionName":"1","path":"pages/a"}""")
            file("main/app-config.json", """
                {"app":{"pages":["pages/a","pages/b","pages/detail"],"tabBar":{"list":[
                  {"pagePath":"pages/a","text":"A"},{"pagePath":"pages/b","text":"B"}
                ]}},"modules":{"pages/a":{"navigationStyle":"custom"}}}
            """)
            file("main/logic.js", """
                modDefine("app", () => App({
                  ready:{}, shown:[],
                  routes(){ return getCurrentPages().map(p => p.route).join(',') },
                  select(route){
                    if (getCurrentPages().at(-1)?.route === route) return false
                    wx.switchTab({url:'/' + route})
                    return true
                  }
                }))
                for (const path of ["pages/a","pages/b","pages/detail"]) {
                  modDefine(path, () => Page({
                    onReady(){ getApp().ready[path] = true },
                    onShow(){ if (path !== "pages/detail") getApp().shown.push(getApp().routes()) }
                  }), {usingComponents:{}})
                }
            """.trimIndent())
            file("main/app.css")
            for (page in pages) {
                val id = page.replace('/', '_')
                file("main/$id.css")
                file("main/$id.js", """
                    modDefine("$page", () => Module({
                      path:"$page", id:"$id", usingComponents:{}, render:() => _createVNode("div", {}, "$page")
                    }))
                """.trimIndent())
            }
        }
        val installed = CompletableFuture<Unit>()
        sdk.installMiniProgram(appId, zip.path) { result ->
            result.fold({ installed.complete(Unit) }, installed::completeExceptionally)
        }
        try { installed.get(15, TimeUnit.SECONDS) } finally { zip.delete() }
    }
}
