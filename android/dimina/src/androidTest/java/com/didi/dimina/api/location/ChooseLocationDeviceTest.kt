package com.didi.dimina.api.location

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.matcher.RootMatchers.isDialog
import androidx.test.espresso.matcher.ViewMatchers.withId
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.Bridge
import com.didi.dimina.core.CanvasBinaryChannel
import com.didi.dimina.core.JsCore
import com.didi.dimina.core.MiniApp
import com.didi.dimina.map.EmbeddedMapHost
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.LocationPickerProvider
import com.didi.dimina.map.LocationSelection
import com.didi.dimina.map.MapEvents
import com.didi.dimina.map.MapInstance
import com.didi.dimina.map.MapProvider
import com.didi.dimina.map.MapProviders
import com.didi.dimina.ui.container.DiminaActivity
import com.didi.dimina.ui.container.EmbeddedMiniProgram
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(AndroidJUnit4::class)
class ChooseLocationDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-choose-location-test"
    private val selected = LocationSelection(LocationCoordinate(39.9, 116.4), "Selected place", "Selected address")

    @Test
    fun exposesNativePickerAndCompletesSuccessCancelAndInvalidOptions() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val zip = File(context.cacheDir, "$appId.zip")
        writeFixture(zip)
        val installed = CountDownLatch(1)
        var result: Result<JSONObject>? = null
        sdk.installMiniProgram(appId, zip.path) { result = it; installed.countDown() }
        assertTrue(installed.await(15, TimeUnit.SECONDS))
        result!!.getOrThrow()

        val picker = TestPicker(selected)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            scenario.onActivity { host ->
                MapProviders.register("test-location-picker", picker)
                sdk.startMiniProgram(host, MiniProgram(appId, name = "Location Picker Test", path = "pages/index/index"))
            }
            try {
                val runtime = MiniApp.getInstance()
                await("test page did not load") { runtime.peekJsCore(appId)?.evaluate("globalThis.pickerReady")?.toString() == "true" }
                val core = checkNotNull(runtime.peekJsCore(appId))
                assertEquals("true", core.evaluate("wx.canIUse('chooseLocation')").toString())

                core.evaluate(
                    """
                    globalThis.pickerResults = [];
                    wx.chooseLocation({
                      latitude: 0, longitude: 0,
                      success: r => pickerResults.push(['success', r]),
                      fail: r => pickerResults.push(['fail', r]),
                      complete: r => pickerResults.push(['complete', r])
                    });
                    """.trimIndent(),
                )
                onView(withId(android.R.id.button1)).inRoot(isDialog()).perform(click())
                assertEquals(LocationCoordinate(0.0, 0.0), picker.received.single())
                await("success and complete were not delivered") { core.evaluate("pickerResults.length === 2").toString() == "true" }
                val outcomes = JSONArray(core.evaluate("JSON.stringify(pickerResults)").toString())
                val value = outcomes.getJSONArray(0).getJSONObject(1)
                assertEquals("success", outcomes.getJSONArray(0).getString(0))
                assertEquals("complete", outcomes.getJSONArray(1).getString(0))
                assertEquals(value.toString(), outcomes.getJSONArray(1).getJSONObject(1).toString())
                assertEquals("chooseLocation:ok", value.getString("errMsg"))
                assertEquals(selected.name, value.getString("name"))
                assertEquals(selected.address, value.getString("address"))
                assertEquals(selected.coordinate.latitude, value.getDouble("latitude"), 0.0)
                assertEquals(selected.coordinate.longitude, value.getDouble("longitude"), 0.0)

                core.evaluate("wx.chooseLocation({}).catch(r => pickerResults.push(['cancel', r]));")
                instrumentation.runOnMainSync { picker.cancel() }
                await("cancellation did not reject the Promise") { core.evaluate("pickerResults.length === 3").toString() == "true" }
                assertEquals("chooseLocation:fail cancel", core.evaluate("pickerResults[2][1].errMsg").toString())

                core.evaluate(
                    """
                    wx.chooseLocation({
                      latitude: 9,
                      fail: r => pickerResults.push(['invalid', r]),
                      complete: r => pickerResults.push(['invalidComplete', r])
                    });
                    """.trimIndent(),
                )
                await("invalid coordinates did not reach fail and complete") { core.evaluate("pickerResults.length === 5").toString() == "true" }
                assertEquals("chooseLocation:fail invalid latitude or longitude", core.evaluate("pickerResults[3][1].errMsg").toString())
                assertEquals("true", core.evaluate("pickerResults[3][1].errMsg === pickerResults[4][1].errMsg").toString())
                assertEquals(listOf(LocationCoordinate(0.0, 0.0), null), picker.received)

                instrumentation.runOnMainSync { MapProviders.register("test-map-without-picker", MapOnlyProvider) }
                assertEquals("false", core.evaluate("wx.canIUse('chooseLocation')").toString())
                core.evaluate("wx.chooseLocation({}).catch(r => pickerResults.push(['unavailable', r]));")
                await("unavailable picker did not reject the Promise") { core.evaluate("pickerResults.length === 6").toString() == "true" }
                assertEquals("chooseLocation:fail location picker provider is not configured", core.evaluate("pickerResults[5][1].errMsg").toString())
            } finally {
                instrumentation.runOnMainSync {
                    MapProviders.register("test-map-without-picker", MapOnlyProvider)
                    sdk.destroyAllMiniPrograms()
                }
                zip.delete()
            }
        }
    }

    @Test
    fun embeddedMapAndPickerUseOnlyTheirOwnPage() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val zip = File(context.cacheDir, "$appId.zip")
        writeFixture(zip)
        val installed = CompletableFuture<JSONObject>()
        sdk.installMiniProgram(appId, zip.path) { it.fold(installed::complete, installed::completeExceptionally) }
        installed.get(15, TimeUnit.SECONDS)
        zip.delete()

        val presented = CompletableFuture<EmbeddedMapHost>()
        val picked = CompletableFuture<EmbeddedMapHost>()
        val provider = object : LocationPickerProvider, MapProvider by MapOnlyProvider {
            override fun createEmbedded(host: EmbeddedMapHost, events: MapEvents): MapInstance {
                presented.complete(host)
                events.ready()
                return object : MapInstance {
                    override val view = View(host.activity)
                    override fun update(props: JSONObject) = Unit
                    override fun invoke(command: String, args: JSONObject, result: (Result<JSONObject>) -> Unit) = Unit
                    override fun resume() = Unit
                    override fun pause() = Unit
                    override fun destroy() = Unit
                }
            }

            override fun chooseLocation(
                activity: Activity, initialLocation: LocationCoordinate?, completion: (Result<LocationSelection>) -> Unit,
            ): Runnable = error("The full-screen picker must not be used")

            override fun chooseLocationEmbedded(
                host: EmbeddedMapHost, initialLocation: LocationCoordinate?, completion: (Result<LocationSelection>) -> Unit,
            ): Runnable {
                picked.complete(host)
                completion(Result.success(selected))
                return Runnable {}
            }
        }
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var card: FrameLayout
            lateinit var handle: EmbeddedMiniProgram
            scenario.onActivity { host ->
                MapProviders.register("test-embedded-map", provider)
                card = FrameLayout(host)
                val density = host.resources.displayMetrics.density
                host.setContentView(FrameLayout(host).apply {
                    addView(card, (280 * density).toInt(), (260 * density).toInt())
                })
                handle = sdk.launchEmbedded(host, card, MiniProgram(appId, path = ROOT))
            }
            try {
                val core = checkNotNull(MiniApp.getInstance().peekJsCore(appId))
                await("card did not load") { core.evaluate("globalThis.pickerReady").toString() == "true" }
                core.evaluate("wx.openLocation({latitude:0,longitude:0}).then(() => globalThis.mapReady = true)")
                val page = presented.get(10, TimeUnit.SECONDS)
                await("map did not open") { core.evaluate("globalThis.mapReady").toString() == "true" }
                val bitmap = runBlocking { page.loadMapOverlayImage("/$appId/main/static/overlay.png") }
                assertEquals(1, bitmap.width)
                bitmap.recycle()
                scenario.onActivity { activity ->
                    assertTrue(page.activity === activity)
                    assertEquals(card.width, page.container.width)
                    assertEquals(2, page.container.childCount)
                    assertTrue(handle.navigateBack())
                    assertEquals(1, page.container.childCount)
                    assertTrue(!activity.isFinishing && !handle.isClosed)
                }
                core.evaluate("wx.chooseLocation({}).then(r => globalThis.pickedName = r.name)")
                val picker = picked.get(10, TimeUnit.SECONDS)
                await("selection was not delivered") { core.evaluate("globalThis.pickedName").toString() == selected.name }
                scenario.onActivity { assertTrue(picker.container === page.container) }
            } finally {
                instrumentation.runOnMainSync {
                    handle.close()
                    MapProviders.register("test-map-without-picker", MapOnlyProvider)
                }
            }
        }
    }

    @Test
    fun opensNativeLocationAtZeroCoordinatesAndReadsPackagedMapImage() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val zip = File(context.cacheDir, "$appId.zip")
        writeFixture(zip)
        val installed = CountDownLatch(1)
        var result: Result<JSONObject>? = null
        sdk.installMiniProgram(appId, zip.path) { result = it; installed.countDown() }
        assertTrue(installed.await(15, TimeUnit.SECONDS))
        result!!.getOrThrow()

        val map = TestLocationViewer()
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            scenario.onActivity { host ->
                MapProviders.register("test-location-viewer", map)
                sdk.startMiniProgram(host, MiniProgram(appId, name = "Location Viewer Test", path = "pages/index/index"))
            }
            try {
                val runtime = MiniApp.getInstance()
                await("test page did not load") { runtime.peekJsCore(appId)?.evaluate("globalThis.pickerReady")?.toString() == "true" }
                val core = checkNotNull(runtime.peekJsCore(appId))
                assertEquals("true", core.evaluate("wx.canIUse('openLocation') && wx.canIUse('getFuzzyLocation')").toString())
                core.evaluate(
                    """
                    globalThis.locationResults = [];
                    wx.openLocation({
                      latitude: 0, longitude: 0, scale: 12,
                      name: 'Zero Place', address: 'Zero Address',
                      success: r => locationResults.push(r.errMsg),
                      complete: r => locationResults.push(r.errMsg)
                    });
                    wx.stopLocationUpdate({}).then(r => locationResults.push(r.errMsg));
                    """.trimIndent(),
                )
                await("the native location calls did not settle") { core.evaluate("locationResults.length === 3").toString() == "true" }
                val outcomes = JSONArray(core.evaluate("JSON.stringify(locationResults)").toString())
                assertEquals(2, (0 until outcomes.length()).count { outcomes.getString(it) == "openLocation:ok" })
                assertEquals(setOf("openLocation:ok", "stopLocationUpdate:ok"),
                    (0 until outcomes.length()).map(outcomes::getString).toSet())
                instrumentation.runOnMainSync {
                    val props = checkNotNull(map.props)
                    assertEquals(0.0, props.getDouble("latitude"), 0.0)
                    assertEquals(0.0, props.getDouble("longitude"), 0.0)
                    assertEquals(12.0, props.getDouble("scale"), 0.0)
                    assertEquals("Zero Place", props.getJSONArray("markers").getJSONObject(0).getString("title"))
                }
                val bitmap = runBlocking { checkNotNull(map.activity).loadMapOverlayImage("/$appId/main/static/overlay.png") }
                assertEquals(1, bitmap.width)
                assertEquals(1, bitmap.height)
                bitmap.recycle()
            } finally {
                instrumentation.runOnMainSync {
                    MapProviders.register("test-map-without-picker", MapOnlyProvider)
                    sdk.destroyAllMiniPrograms()
                }
                zip.delete()
            }
            await("presented map was not destroyed") { map.destroyed.get() }
        }
    }

    @Test
    fun redirectAndBackCancelPendingLocationCallsForTheRemovedPage() {
        assumeTrue("Location permission must be ungranted for this test",
            foregroundLocationPermissions.none { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED })
        withRoutingFixture { runtime, core, fixtureId ->
            awaitPage(runtime, core, fixtureId, ROOT)
            core.evaluate("wx.navigateTo({url: '/$DETAIL'})")
            val detail = awaitPage(runtime, core, fixtureId, DETAIL)
            core.evaluate("""
                globalThis.locationResults = [];
                globalThis.requestLocationForRoute = stage => {
                  const result = (name, kind) => value => locationResults.push([stage, name, kind, value.errMsg]);
                  for (const name of ['startLocationUpdate', 'getLocation']) {
                    wx[name]({success: result(name, 'success'), fail: result(name, 'fail'), complete: result(name, 'complete')});
                  }
                };
                requestLocationForRoute('redirect');
                wx.redirectTo({url: '/$REPLACEMENT'});
            """.trimIndent())
            await("redirected page did not load") {
                core.evaluate("getCurrentPages().slice(-1)[0]?.route === '$REPLACEMENT'").toString() == "true"
            }
            instrumentation.runOnMainSync {
                assertTrue(runtime.getBridgeList(fixtureId).any {
                    it.parent === detail.parent && it.options.pathInfo.pagePath == REPLACEMENT
                })
            }
            assertLocationCanceled(core, "redirect")

            core.evaluate("requestLocationForRoute('back'); wx.navigateBack();")
            await("navigateBack did not return to the root page") {
                core.evaluate("getCurrentPages().slice(-1)[0]?.route === '$ROOT'").toString() == "true"
            }
            assertLocationCanceled(core, "back")
        }
    }

    private fun assertLocationCanceled(core: JsCore, stage: String) {
        val results = "locationResults.filter(result => result[0] === ${JSONObject.quote(stage)})"
        await("$stage did not settle both pending location calls") {
            core.evaluate("$results.length >= 4").toString() == "true"
        }
        val values = JSONArray(core.evaluate("JSON.stringify($results)").toString())
        val callbacks = (0 until values.length()).map { index ->
            val value = values.getJSONArray(index)
            Triple(value.getString(1), value.getString(2), value.getString(3))
        }
        assertEquals(listOf(
            Triple("startLocationUpdate", "fail", "startLocationUpdate:fail cancel"),
            Triple("startLocationUpdate", "complete", "startLocationUpdate:fail cancel"),
            Triple("getLocation", "fail", "getLocation:fail cancel"),
            Triple("getLocation", "complete", "getLocation:fail cancel"),
        ), callbacks)
    }

    @Test
    fun externalMapNavigationChecksTheOwningPageRatherThanClipping() = withRoutingFixture { runtime, core, fixtureId ->
        val root = awaitPage(runtime, core, fixtureId, ROOT)
        evaluateRender(root, """
            globalThis.nativeMapResults = {};
            const original = DiminaRenderBridge.onMessage.bind(DiminaRenderBridge);
            DiminaRenderBridge.onMessage = result => {
              if (result.type === "mapResult") nativeMapResults[result.body.requestId] = result.body.data.errMsg || "ok";
              return original(result);
            };
        """.trimIndent())
        sendMapCommand(root, "mapMount", "mount", hidden = true)
        awaitMapResult(root, "mount", "\"ok\"")

        // Invalid coordinates show that a request reached the launcher without opening an external app.
        sendMapCommand(root, "mapContext", "clipped")
        awaitMapResult(root, "clipped", "\"Invalid destination coordinates\"")
        sendMapCommand(root, "mapUpdate", "visible", hidden = false)
        awaitMapResult(root, "visible", "\"ok\"")

        core.evaluate("wx.switchTab({url: '/$OTHER_TAB'})")
        awaitPage(runtime, core, fixtureId, OTHER_TAB)
        sendMapCommand(root, "mapContext", "hiddenTab")
        awaitMapResult(root, "hiddenTab", "\"No active map to open a map application\"")

        core.evaluate("wx.switchTab({url: '/$ROOT'})")
        awaitPage(runtime, core, fixtureId, ROOT)
        sendMapCommand(root, "mapContext", "activeAgain")
        awaitMapResult(root, "activeAgain", "\"Invalid destination coordinates\"")

        core.evaluate("wx.navigateTo({url: '/$DETAIL'})")
        awaitPage(runtime, core, fixtureId, DETAIL)
        sendMapCommand(root, "mapContext", "coveredPage")
        awaitMapResult(root, "coveredPage", "\"No active map to open a map application\"")
    }

    private fun withRoutingFixture(test: (MiniApp, JsCore, String) -> Unit) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val fixtureId = "$appId-routing"
        val zip = File(context.cacheDir, "$fixtureId.zip")
        writeFixture(zip, fixtureId, listOf(ROOT, OTHER_TAB, DETAIL, REPLACEMENT))
        val installed = CountDownLatch(1)
        var installResult: Result<JSONObject>? = null
        sdk.installMiniProgram(fixtureId, zip.path) { installResult = it; installed.countDown() }
        assertTrue(installed.await(15, TimeUnit.SECONDS))
        checkNotNull(installResult).getOrThrow()
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var originalHost: LoadingTestActivity
            scenario.onActivity { host ->
                originalHost = host
                MapProviders.register("test-location-viewer", TestLocationViewer())
                sdk.startMiniProgram(host, MiniProgram(fixtureId, name = "Location Routing Test", path = ROOT))
            }
            try {
                val runtime = MiniApp.getInstance()
                await("test page did not load") {
                    runtime.peekJsCore(fixtureId)?.evaluate("globalThis.pickerReady")?.toString() == "true"
                }
                test(runtime, checkNotNull(runtime.peekJsCore(fixtureId)), fixtureId)
            } finally {
                instrumentation.runOnMainSync {
                    MapProviders.register("test-map-without-picker", MapOnlyProvider)
                    sdk.destroyAllMiniPrograms()
                }
                zip.delete()
                // destroyAll requests Activity finishes asynchronously. Closing
                // ActivityScenario during STARTED -> RESUMED can lose its owner.
                await("The original host did not regain focus after closing the mini program") {
                    var focused = false
                    instrumentation.runOnMainSync { focused = originalHost.hasWindowFocus() }
                    focused
                }
            }
        }
    }

    private fun awaitPage(runtime: MiniApp, core: JsCore, fixtureId: String, path: String): Bridge {
        var bridge: Bridge? = null
        await("test page $path was not interactive") {
            instrumentation.runOnMainSync {
                bridge = runtime.getBridgeList(fixtureId).firstOrNull {
                    it.options.pathInfo.pagePath == path && it.parent.isInteractivePageWebView(it.options.webview)
                }
            }
            bridge != null && core.evaluate("getCurrentPages().some(page => page.route === '$path')").toString() == "true"
        }
        return checkNotNull(bridge)
    }

    private fun sendMapCommand(bridge: Bridge, apiName: String, requestId: String, hidden: Boolean? = null) {
        val params = JSONObject().put("id", "test-map").put("type", "native/map").put("requestId", requestId)
        if (hidden == null) {
            params.put("command", "openMapApp")
        } else {
            params.put("hidden", hidden).put("rect", JSONObject()
                .put("left", 0).put("top", 0).put("width", 100).put("height", 100))
        }
        instrumentation.runOnMainSync {
            bridge.parent.runWithBridgeContext(bridge) {
                assertTrue(bridge.parent.handleNativeComponentAction(apiName, params))
            }
        }
    }

    private fun evaluateRender(bridge: Bridge, script: String): String? {
        var result: String? = null
        val received = CountDownLatch(1)
        instrumentation.runOnMainSync {
            val webView = bridge.options.webview
            val complete: (String?) -> Unit = { value -> result = value; received.countDown() }
            if (!CanvasBinaryChannel.postMessage(webView, script, complete)) {
                webView.evaluateJavascript(script, complete)
            }
        }
        assertTrue(received.await(5, TimeUnit.SECONDS))
        return result
    }

    private fun awaitMapResult(bridge: Bridge, requestId: String, result: String) {
        await("Expected $requestId to report $result") {
            evaluateRender(bridge, "globalThis.nativeMapResults?.[${JSONObject.quote(requestId)}]") == result
        }
    }

    private class TestLocationViewer : MapProvider {
        @Volatile var activity: DiminaActivity? = null
        var props: JSONObject? = null
        val destroyed = AtomicBoolean(false)

        override fun create(activity: Activity, events: MapEvents): MapInstance {
            this.activity = activity as DiminaActivity
            events.ready()
            return object : MapInstance {
                override val view = View(activity)
                override fun update(props: JSONObject) { this@TestLocationViewer.props = props }
                override fun invoke(command: String, args: JSONObject, result: (Result<JSONObject>) -> Unit) = Unit
                override fun resume() = Unit
                override fun pause() = Unit
                override fun destroy() { destroyed.set(true) }
            }
        }
    }

    private class TestPicker(private val result: LocationSelection) : LocationPickerProvider, MapProvider by MapOnlyProvider {
        val received = mutableListOf<LocationCoordinate?>()
        private var currentDialog: AlertDialog? = null

        override fun chooseLocation(
            activity: Activity,
            initialLocation: LocationCoordinate?,
            completion: (Result<LocationSelection>) -> Unit,
        ): Runnable {
            received += initialLocation
            val dialog = AlertDialog.Builder(activity, android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("Location Picker Test")
                .setPositiveButton(android.R.string.ok) { _, _ ->
                    completion(Result.success(result))
                }
                .setNegativeButton(android.R.string.cancel, null)
                .create()
            // The dismiss event also follows automatic dismissal after confirm.
            dialog.window?.setWindowAnimations(0)
            dialog.setOnDismissListener {
                if (currentDialog === dialog) currentDialog = null
                completion(Result.failure(IllegalStateException("cancel")))
            }
            currentDialog = dialog
            dialog.show()
            return Runnable(dialog::dismiss)
        }

        fun cancel() = checkNotNull(currentDialog).cancel()
    }

    private object MapOnlyProvider : MapProvider {
        override fun create(activity: Activity, events: MapEvents): MapInstance = error("Test only uses the picker")
    }

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 15_000
        while (SystemClock.uptimeMillis() < deadline) {
            if (condition()) return
            SystemClock.sleep(50)
        }
        assertTrue(message, condition())
    }

    private fun writeFixture(zip: File, fixtureId: String = appId, pages: List<String> = listOf(ROOT)) {
        val configuration = JSONObject().put("pages", JSONArray(pages)).put("window", JSONObject())
        if (OTHER_TAB in pages) {
            val tabs = listOf(ROOT, OTHER_TAB).map { JSONObject().put("pagePath", it).put("text", it) }
            configuration.put("tabBar", JSONObject().put("list", JSONArray(tabs)))
        }
        val files = mutableMapOf(
            "config.json" to """{"appId":"$fixtureId","versionCode":1,"versionName":"1","path":"$ROOT"}""",
            "main/app-config.json" to JSONObject().put("app", configuration)
                .put("modules", JSONObject(pages.associateWith { JSONObject() })).toString(),
            "main/logic.js" to buildString {
                appendLine("modDefine(\"app\", function(){App({})});")
                for (page in pages) appendLine("""
                    modDefine("$page", function(){
                      globalThis.__extraInfo={path:"$page",usingComponents:{}};
                      Page({onReady(){globalThis.pickerReady=true}});
                    });
                """.trimIndent())
            },
            "main/app.css" to "",
        )
        for (page in pages) {
            val basename = page.replace('/', '_')
            files["main/$basename.js"] = """
                modDefine("$page", function(){Module({
                  path:"$page", id:"$basename", usingComponents:{},
                  render:()=>_createBlock(_resolveComponent("dd-view"),{},{
                    default:_withCtx(()=>[_createTextVNode("Location Picker Test")]), _:1
                  })
                })});
            """.trimIndent()
            files["main/$basename.css"] = ""
        }
        ZipOutputStream(zip.outputStream()).use { output ->
            files.forEach { (path, contents) ->
                output.putNextEntry(ZipEntry(path))
                output.write(contents.toByteArray())
                output.closeEntry()
            }
            output.putNextEntry(ZipEntry("main/static/overlay.png"))
            val bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
            try { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) } finally { bitmap.recycle() }
            output.closeEntry()
        }
    }

    private companion object {
        const val ROOT = "pages/index/index"
        const val OTHER_TAB = "pages/other/other"
        const val DETAIL = "pages/detail/detail"
        const val REPLACEMENT = "pages/replacement/replacement"
    }
}
