package com.didi.dimina.api.location

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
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
import com.didi.dimina.core.MiniApp
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.LocationPickerProvider
import com.didi.dimina.map.LocationSelection
import com.didi.dimina.map.MapEvents
import com.didi.dimina.map.MapInstance
import com.didi.dimina.map.MapProvider
import com.didi.dimina.map.MapProviders
import com.didi.dimina.ui.container.DiminaActivity
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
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
                    wx.getLocation({type: 'invalid'}).catch(r => locationResults.push(r.errMsg));
                    wx.getFuzzyLocation({type: 'invalid'}).catch(r => locationResults.push(r.errMsg));
                    wx.startLocationUpdate({type: 'invalid'}).catch(r => locationResults.push(r.errMsg));
                    wx.stopLocationUpdate({}).then(r => locationResults.push(r.errMsg));
                    """.trimIndent(),
                )
                await("the native location calls did not settle") { core.evaluate("locationResults.length === 6").toString() == "true" }
                val outcomes = JSONArray(core.evaluate("JSON.stringify(locationResults)").toString())
                assertEquals(2, (0 until outcomes.length()).count { outcomes.getString(it) == "openLocation:ok" })
                assertEquals(setOf(
                    "openLocation:ok", "getLocation:fail invalid location type", "getFuzzyLocation:fail invalid location type",
                    "startLocationUpdate:fail invalid location type", "stopLocationUpdate:ok",
                ), (0 until outcomes.length()).map(outcomes::getString).toSet())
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

    private fun writeFixture(zip: File) {
        val files = mapOf(
            "config.json" to """{"appId":"$appId","versionCode":1,"versionName":"1","path":"pages/index/index"}""",
            "main/app-config.json" to """{"app":{"pages":["pages/index/index"],"window":{}},"modules":{"pages/index/index":{}}}""",
            "main/logic.js" to """
                modDefine("app", function(){App({})});
                modDefine("pages/index/index", function(){
                  globalThis.__extraInfo={path:"pages/index/index",usingComponents:{}};
                  Page({onReady(){globalThis.pickerReady=true}});
                });
            """.trimIndent(),
            "main/pages_index_index.js" to """
                modDefine("pages/index/index", function(){Module({
                  path:"pages/index/index", id:"picker-test", usingComponents:{},
                  render:()=>_createBlock(_resolveComponent("dd-view"),{},{
                    default:_withCtx(()=>[_createTextVNode("Location Picker Test")]), _:1
                  })
                })});
            """.trimIndent(),
            "main/app.css" to "",
            "main/pages_index_index.css" to "",
        )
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
}
