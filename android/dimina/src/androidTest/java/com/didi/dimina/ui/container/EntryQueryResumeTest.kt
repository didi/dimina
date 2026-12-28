package com.didi.dimina.ui.container

import android.app.ActivityManager
import android.app.Instrumentation
import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.didi.dimina.Dimina
import com.didi.dimina.R
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.JsCore
import com.didi.dimina.core.MiniApp
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Runs real Service JS and native task transitions; no lifecycle callbacks are invoked directly. */
@RunWith(AndroidJUnit4::class)
class EntryQueryResumeTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val appId = "dimina-entry-resume-test"
    private val title = "Dimina Query Regression"
    private fun onMain(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 20000
        while (SystemClock.uptimeMillis() < deadline) {
            if (condition()) return
            SystemClock.sleep(100)
        }
        fail(message)
    }
    private fun state(): JSONObject? = runCatching {
        val core = MiniApp.getInstance().peekJsCore(appId) ?: return null
        JSONObject(core.evaluate("JSON.stringify({...globalThis.__entryProbe,launch:wx.getLaunchOptionsSync(),enter:wx.getEnterOptionsSync()})").toString())
    }.getOrNull()
    private fun showCount() = state()?.optJSONArray("shows")?.length() ?: 0
    private fun shell(command: String) { instrumentation.uiAutomation.executeShellCommand(command).close() }
    private fun containsText(node: AccessibilityNodeInfo?, text: String): Boolean {
        if (node == null) return false
        if (node.text?.contains(text) == true || node.contentDescription?.contains(text) == true) return true
        return (0 until node.childCount).any { containsText(node.getChild(it), text) }
    }

    private fun clickTask(node: AccessibilityNodeInfo?, label: String = title): Boolean {
        if (node == null) return false
        if (node.text?.toString() == label || node.contentDescription?.toString()?.contains(label) == true) {
            var target: AccessibilityNodeInfo? = node
            while (target != null) {
                if (target.isClickable && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
                target = target.parent
            }
        }
        return (0 until node.childCount).any { clickTask(node.getChild(it), label) }
    }

    private fun installProgram(sdk: Dimina, onShow: String = "", pageStartup: String = "", renderStartup: String = "") {
        val zip = File(context.cacheDir, "$appId.zip")
        val files = mapOf(
            "config.json" to """{"appId":"$appId","versionCode":1,"versionName":"1","name":"$title","path":"pages/index/index"}""",
            "main/app-config.json" to """{"app":{"pages":["pages/index/index"],"window":{"navigationBarTitleText":"$title"}},"modules":{"pages/index/index":{}}}""",
            "main/logic.js" to """
                modDefine("app",function(){App({
                  onLaunch(){globalThis.__entryProbe={launches:1,loads:0,hides:0,shows:[],pageShows:[]}},
                  onShow(o){__entryProbe.shows.push(JSON.parse(JSON.stringify(o))); $onShow},
                  onHide(){__entryProbe.hides++}
                })});
                modDefine("pages/index/index",function(){ $pageStartup
                  globalThis.__extraInfo={path:"pages/index/index",usingComponents:{}};Page({
                    onLoad(){__entryProbe.loads++},
                    onShow(){__entryProbe.pageShows.push(this.options.id + ":" + wx.getEnterOptionsSync().query.id)}
                  })});
            """.trimIndent(),
            "main/pages_index_index.js" to """modDefine("pages/index/index",function(){ $renderStartup Module({path:"pages/index/index",id:"entry-test",usingComponents:{},render:()=>_createBlock(_resolveComponent("dd-view"),{},{default:_withCtx(()=>[_createTextVNode("$title")]),_:1})})});""",
            "main/app.css" to "", "main/pages_index_index.css" to "",
        )
        ZipOutputStream(zip.outputStream()).use { out -> files.forEach { (name, content) ->
            out.putNextEntry(ZipEntry(name)); out.write(content.toByteArray()); out.closeEntry()
        } }
        val installed = CountDownLatch(1)
        var installResult: Result<JSONObject>? = null
        sdk.installMiniProgram(appId, zip.path) { installResult = it; installed.countDown() }
        assertTrue(installed.await(15, TimeUnit.SECONDS)); installResult!!.getOrThrow()
        zip.delete()
    }

    @Test fun failedEntryModuleReplacesLoadingAndCanClose() {
        checkFailedEntry("service-resources", pageStartup = "throw new TypeError('private fixture error');")
    }

    @Test fun failedRenderModuleReplacesLoadingAndCanClose() {
        checkFailedEntry("render-resources", renderStartup = "throw new Error('private fixture error');")
    }

    @Test fun repeatedLaunchWhileFailureIsVisibleStillReturnsToHost() {
        checkFailedEntry(
            "service-resources",
            pageStartup = "throw new Error('private fixture error');",
            repeatLaunch = true,
        )
    }

    private fun checkFailedEntry(
        failure: String,
        pageStartup: String = "",
        renderStartup: String = "",
        repeatLaunch: Boolean = false,
    ) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        installProgram(sdk, pageStartup = pageStartup, renderStartup = renderStartup)
        val ui = instrumentation.uiAutomation
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            try {
                sdk.setDiagnosticsEnabled(true)
                val program = MiniProgram(appId, name = title, path = "pages/index/index")
                lateinit var host: LoadingTestActivity
                scenario.onActivity {
                    host = it
                    sdk.startMiniProgram(it, program)
                }
                val failed = context.getString(R.string.dimina_page_load_failed)
                await("Failed module left the launch overlay visible") {
                    containsText(ui.rootInActiveWindow, failed)
                }
                assertFalse(containsText(ui.rootInActiveWindow, "private fixture error"))
                fun diagnostics(): List<JSONObject> {
                    val events = JSONObject(sdk.getDiagnosticsJSON()!!).getJSONArray("events")
                    return List(events.length()) { events.getJSONObject(it) }
                }
                fun loadEvents() = diagnostics().filter { it.has("resourceLoadId") }
                val failedLoad = loadEvents().single { it.getString("phase") == "launch-failed" }
                assertEquals(failure, failedLoad.getString("failure"))
                // A delayed acknowledgement must not turn a failed load into a ready page.
                val core = requireNotNull(MiniApp.getInstance().peekJsCore(appId))
                core.evaluate("""
                    (() => {
                      const body = {bridgeId:'${failedLoad.getString("bridgeId")}', resourceLoadId:'${failedLoad.getString("resourceLoadId")}'}
                      DiminaServiceBridge.invoke({target:'service', type:'serviceResourceLoaded', body})
                      DiminaServiceBridge.invoke({target:'container', type:'domReady', body})
                    })()
                """.trimIndent())
                assertEquals("launch-failed", loadEvents().last().getString("phase"))
                val manager = context.getSystemService(ActivityManager::class.java)
                val failedTaskId = if (sdk.isMultiTaskEnabled()) {
                    manager.appTasks.map { it.taskInfo }.single {
                        it.baseIntent.data?.lastPathSegment == appId && it.numActivities > 0
                    }.taskIdCompat
                } else null
                if (repeatLaunch) {
                    onMain { sdk.startMiniProgram(host, program) }
                    assertTrue(diagnostics().any { it.optString("phase") == "launch-resumed" })
                }
                assertTrue(clickTask(ui.rootInActiveWindow, context.getString(R.string.dimina_close_program)))
                await("Closing a failed startup should reveal the host") {
                    scenario.state == androidx.lifecycle.Lifecycle.State.RESUMED
                }
                if (failedTaskId != null) {
                    assertFalse(
                        "The next launch could restore the failed entry",
                        manager.appTasks.any { it.taskInfo.taskIdCompat == failedTaskId },
                    )
                }
            } finally {
                sdk.setDiagnosticsEnabled(false)
                onMain { sdk.destroyAllMiniPrograms() }
            }
        }
    }

    private fun withEntryProgram(onShow: String = "", check: (DiminaActivity, JsCore) -> Unit) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().setEnableMultiTask(true).build())
        installProgram(sdk, onShow)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            try {
                scenario.onActivity { sdk.startMiniProgram(it, MiniProgram(appId, name = title, path = "pages/index/index?id=A")) }
                await("Initial page missing") { state()?.optInt("loads") == 1 }
                lateinit var activity: DiminaActivity
                onMain {
                    activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                        .filterIsInstance<DiminaActivity>().single { it.getMiniProgram().appId == appId }
                }
                check(activity, requireNotNull(MiniApp.getInstance().peekJsCore(appId)))
            } finally {
                onMain { sdk.destroyAllMiniPrograms() }
            }
        }
    }

    private fun ServerSocket.withRequest(trace: String, handle: (Socket) -> Unit) {
        soTimeout = 5000
        val socket = try {
            accept()
        } catch (e: SocketTimeoutException) {
            throw AssertionError("No HTTP request for $trace, JS state: ${state()}", e)
        }
        socket.use {
            it.soTimeout = 5000
            val input = it.getInputStream().bufferedReader()
            assertEquals("GET /probe?trace=$trace HTTP/1.1", input.readLine())
            while (!input.readLine().isNullOrEmpty()) { /* consume request headers */ }
            handle(it)
        }
    }

    private fun ServerSocket.assertRequestSucceeded(trace: String) {
        withRequest(trace) {
            it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
        }
        await("Missing request callbacks for $trace") { state()?.optJSONArray(trace)?.length() == 3 }
        assertEquals("""["invoke","success:200","complete"]""", state()!!.getJSONArray(trace).toString())
    }

    private fun callsDuringReload(activity: DiminaActivity, invoke: () -> Unit): List<JSONObject> {
        val sdk = Dimina.getInstance()
        val received = mutableListOf<JSONObject>()
        onMain {
            activity.updatePath("pages/index/index?id=B")
            sdk.setDiagnosticsEnabled(true)
            try {
                invoke()
                val events = JSONObject(sdk.getDiagnosticsJSON()!!).getJSONArray("events")
                for (i in 0 until events.length()) {
                    val event = events.getJSONObject(i)
                    if (event.optString("phase") == "api-received" && event.optString("appId") == appId) received.add(event)
                }
            } finally {
                sdk.setDiagnosticsEnabled(false)
            }
        }
        return received
    }

    @Test fun nextTickRequestsReachHttpAcrossSamePathReentries() {
        ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { server ->
            withEntryProgram("""
                const trace = o.query.id + __entryProbe.shows.length
                wx.nextTick(() => {
                  const events = __entryProbe[trace] = ['invoke']
                  wx.request({
                    url: 'http://127.0.0.1:${server.localPort}/probe?trace=' + trace,
                    success: res => events.push('success:' + res.statusCode),
                    fail: err => events.push(err.errMsg),
                    complete: () => events.push('complete')
                  })
                })
            """.trimIndent()) { activity, core ->
                listOf("A", "B", "A").forEachIndexed { index, entry ->
                    if (index > 0) onMain {
                        // A retained task resume alone does not replace the page. Deliver a new intent.
                        val program = activity.getMiniProgram().copy(path = "pages/index/index?id=$entry")
                        DiminaActivity.launch(activity, program, Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    }
                    val trace = "$entry${index + 1}"
                    await("Missing onShow/nextTick or page load for $trace") {
                        state()?.let { it.has(trace) && it.optInt("loads") == index + 1 } == true
                    }
                    server.assertRequestSucceeded(trace)
                    assertSame(core, MiniApp.getInstance().peekJsCore(appId))
                }
            }
        }
    }

    // Wait for queued service messages without using the UI queue where the replacement
    // WebView's ready callback is pending.
    private fun JsCore.flushService(): Boolean {
        val flushed = CountDownLatch(1)
        val acknowledge = { msg: JSONObject ->
            if (msg.optString("type") == "callbacksFlushed") flushed.countDown()
            null
        }
        invoke("", acknowledge)
        return try {
            postMessage("flushCallbacks", mapOf("requestId" to "after-unload"))
            flushed.await(2, TimeUnit.SECONDS)
        } finally {
            removeInvoke("", acknowledge)
        }
    }

    @Test fun requestAfterChildReturnsUsesReloadingRootBridge() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            withEntryProgram { activity, core ->
                val rootId = core.evaluate("getCurrentPages()[0].id").toString()
                core.evaluate("wx.navigateTo({url:'/pages/index/index?id=child'})")
                await("Child page did not load") {
                    core.evaluate("__entryProbe.loads === 2 && getCurrentPages().length === 2").booleanValue
                }
                core.evaluate("wx.navigateBack({})")
                await("Child page did not unload") { core.evaluate("getCurrentPages().length === 1").booleanValue }
                assertEquals(rootId, core.evaluate("getCurrentPages()[0].id").toString())

                val calls = callsDuringReload(activity) {
                    if (!core.flushService()) return@callsDuringReload
                    core.evaluate("""
                        __entryProbe.depth = getCurrentPages().length
                        __entryProbe.returned = ['invoke']
                        wx.request({
                          url:'http://127.0.0.1:${server.localPort}/probe?trace=returned',
                          success:r=>__entryProbe.returned.push('success:' + r.statusCode),
                          fail:e=>__entryProbe.returned.push(e.errMsg),
                          complete:()=>__entryProbe.returned.push('complete')
                        })
                    """.trimIndent())
                }
                assertEquals(0, state()!!.getInt("depth"))
                assertEquals(listOf(rootId), calls.filter { it.getString("api") == "request" }.map { it.getString("bridgeId") })
                server.assertRequestSucceeded("returned")
            }
        }
    }

    @Test fun lateChildLoadCannotEndRootReload() {
        withEntryProgram { activity, core ->
            val rootId = core.evaluate("getCurrentPages()[0].id").toString()
            val loading = CountDownLatch(1)
            val resume = CountDownLatch(1)
            core.invoke("child-loading") {
                loading.countDown()
                resume.await(5, TimeUnit.SECONDS)
                null
            }
            // Pause the real child load while the host replaces the root page.
            core.evaluate("""
                const deliver = DiminaServiceBridge.onMessage
                __entryProbe.childLoads = 0
                DiminaServiceBridge.onMessage = msg => {
                  if (msg.type === 'loadResource' && msg.body.bridgeId !== '$rootId') {
                    __entryProbe.childLoads++
                    __entryProbe.child = msg.body
                    DiminaServiceBridge.invoke({type:'pause',body:{bridgeId:'child-loading'}})
                  }
                  return deliver(msg)
                }
                wx.navigateTo({url:'/pages/index/index?id=child'})
            """.trimIndent())
            assertTrue(loading.await(10, TimeUnit.SECONDS))
            val calls = callsDuringReload(activity) {
                resume.countDown()
                if (!core.flushService()) return@callsDuringReload
                val app = MiniApp.getInstance()
                val child = requireNotNull(app.getLastBridge(appId))
                check(!child.options.isRoot)
                requireNotNull(app.removeBridge(appId, child)).destroy()
                // A delayed load for the already closed child must not reach JS again.
                core.loadServicePage(child, state()!!.getJSONObject("child"))
                if (!core.flushService()) return@callsDuringReload
                core.evaluate("wx.request({url:'invalid'})")
            }
            assertEquals(1, state()!!.getInt("childLoads"))
            assertEquals(listOf(rootId), calls.filter { it.getString("api") == "request" }.map { it.getString("bridgeId") })
        }
    }

    @Test fun reloadDistinguishesRequestExtensionFromOrdinaryModuleOption() {
        withEntryProgram { activity, core ->
            val drained = CountDownLatch(1)
            val calls = callsDuringReload(activity) {
                core.evaluate("""
                    __entryProbe.outcomes = []
                    wx.extBridge({module:'probe', event:'request', data:{url:'nested'},
                      fail:()=>__entryProbe.outcomes.push('extension')})
                    wx.request({module:'probe', url:'invalid', method:'POST', data:{value:1},
                      fail:e=>__entryProbe.outcomes.push(e.errMsg.split(' ')[0]),
                      complete:()=>__entryProbe.outcomes.push('complete')})
                """.trimIndent())
                core.postAfterMessages { drained.countDown() }
            }
            assertEquals(listOf("request"), calls.map { it.getString("api") })
            assertTrue(drained.await(5, TimeUnit.SECONDS))
            assertEquals("""["request:fail","complete"]""", state()!!.getJSONArray("outcomes").toString())
        }
    }

    @Test fun invalidRequestDuringReloadDeliversFailThenComplete() {
        withEntryProgram { activity, core ->
            // Keep page readiness on the UI queue until the service has invoked the API.
            val drained = CountDownLatch(1)
            onMain {
                activity.updatePath("pages/index/index?id=B")
                core.evaluate("""
                    __entryProbe.invalid = []
                    wx.request({url:'invalid', success:()=>__entryProbe.invalid.push('success'),
                      fail:e=>__entryProbe.invalid.push(e.errMsg.split(' ')[0]),
                      complete:()=>__entryProbe.invalid.push('complete')})
                """.trimIndent())
                core.postAfterMessages { drained.countDown() }
            }
            assertTrue(drained.await(5, TimeUnit.SECONDS))
            assertEquals("""["request:fail","complete"]""", state()!!.getJSONArray("invalid").toString())
        }
    }

    @Test fun abortDuringReloadClosesTheInFlightRequest() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            withEntryProgram { activity, core ->
                core.evaluate("""
                    __entryProbe.abort = []
                    globalThis.pending = wx.request({
                      url:'http://127.0.0.1:${server.localPort}/probe?trace=abort',
                      fail:e=>__entryProbe.abort.push(e.errMsg),
                      complete:()=>__entryProbe.abort.push('complete')
                    })
                """.trimIndent())
                server.withRequest("abort") { socket ->
                    val calls = callsDuringReload(activity) { core.evaluate("pending.abort()") }
                    // RequestTask reports abort locally even if the native operation was never cancelled.
                    assertEquals(listOf("abortNetworkTask"), calls.map { it.getString("api") })
                    assertEquals("Native HTTP call still open", -1, socket.getInputStream().read())
                    await("Missing abort callbacks") { state()?.optJSONArray("abort")?.length() == 2 }
                    assertEquals("""["request:fail abort","complete"]""", state()!!.getJSONArray("abort").toString())
                }
            }
        }
    }

    @Test fun reentryWhileResumedDeliversOnlyANewAppShow() {
        withEntryProgram { activity, core ->
            await("Initial page not shown") { state()?.optJSONArray("pageShows")?.length() == 1 }
            onMain {
                assertEquals(Lifecycle.State.RESUMED, activity.lifecycle.currentState)
                val entry = activity.getMiniProgram().copy(path = "pages/index/index?id=B")
                Dimina.getInstance().startMiniProgram(activity, entry)
            }
            assertTrue("Service did not process the new entry", core.flushService())
            val snapshot = state()!!
            val shows = snapshot.getJSONArray("shows")
            assertEquals(2, shows.length())
            assertEquals("B", shows.getJSONObject(1).getJSONObject("query").getString("id"))
            assertEquals("""["A:A"]""", snapshot.getJSONArray("pageShows").toString())
            assertEquals(1, snapshot.getInt("loads"))
            assertEquals(0, snapshot.getInt("hides"))
        }
    }

    @Test fun hostReentryAfterTaskSwitchResumesTheExistingChildPage() =
        verifyTaskReentry(rejectStart = false)

    @Test fun rejectedTaskStartFallsBackToMovingTheSameTaskToFront() =
        verifyTaskReentry(rejectStart = true)

    @Test fun hostReentryDuringResumeRestoresChildBeforeItStops() =
        verifyTaskReentry(rejectStart = false, reenterOnResume = true)

    @Test fun rejectedTaskStartDuringHostResumeStillDeliversOneEntry() =
        verifyTaskReentry(rejectStart = true, reenterOnResume = true)

    private fun duringHostResume(
        scenario: ActivityScenario<LoadingTestActivity>,
        hostTask: ActivityManager.AppTask,
        action: (LoadingTestActivity) -> Unit,
    ) {
        // Run inside the real resume callback and report any assertion failure on the test thread.
        val result = CompletableFuture<Result<Unit>>()
        scenario.onActivity { host ->
            host.lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onResume(owner: LifecycleOwner) {
                    owner.lifecycle.removeObserver(this)
                    result.complete(runCatching { action(host) })
                }
            })
        }
        hostTask.moveToFront()
        result.get(10, TimeUnit.SECONDS).getOrThrow()
    }

    private fun verifyTaskReentry(rejectStart: Boolean, reenterOnResume: Boolean = false) {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().setEnableMultiTask(true).build())
        installProgram(sdk)
        val entry = MiniProgram(appId, name = title, path = "pages/index/index?id=A")
        val manager = context.getSystemService(ActivityManager::class.java)
        fun task() = manager.appTasks.map { it.taskInfo }.single { it.baseIntent.data?.lastPathSegment == appId }
        fun current() = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
            .filterIsInstance<DiminaActivity>().single { it.getMiniProgram().appId == appId }
        fun focused(activity: DiminaActivity): Boolean {
            var focused = false
            onMain { focused = activity.hasWindowFocus() }
            return focused
        }

        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            try {
                lateinit var hostTask: ActivityManager.AppTask
                scenario.onActivity { host ->
                    hostTask = manager.appTasks.single { it.taskInfo.taskIdCompat == host.taskId }
                    sdk.startMiniProgram(host, entry)
                }
                await("Initial page missing") { state()?.optJSONArray("pageShows")?.length() == 1 }
                val core = requireNotNull(MiniApp.getInstance().peekJsCore(appId))
                lateinit var root: DiminaActivity
                onMain { root = current() }
                core.evaluate("wx.navigateTo({url:'/pages/index/index?id=child'})")
                await("Child page missing") { state()?.optJSONArray("pageShows")?.length() == 2 }
                lateinit var child: DiminaActivity
                onMain { child = current() }
                assertFalse(child.getMiniProgram().root)
                await("Child page is not interactive") { focused(child) && scenario.state == Lifecycle.State.CREATED }
                val original = task()

                // moveToFront alone can silently do nothing on some devices, even when it works here.
                val requests = mutableListOf<Intent>()
                val monitor = object : Instrumentation.ActivityMonitor() {
                    override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                        if (intent.component == child.componentName) {
                            requests.add(intent)
                            if (rejectStart) throw SecurityException("Test: system rejected AppTask.startActivity")
                        }
                        return null
                    }
                }
                val nextEntry = entry.copy(path = "pages/index/index?id=B", scene = 1007)
                instrumentation.addMonitor(monitor)
                try {
                    // Only Android backgrounds the mini program, without calling hideMiniProgram (#471).
                    if (reenterOnResume) {
                        duringHostResume(scenario, hostTask) { host ->
                            assertEquals(Lifecycle.State.STARTED, child.lifecycle.currentState)
                            assertTrue("Host must resume before the child stops", child.isMiniProgramForeground())
                            sdk.startMiniProgram(host, nextEntry)
                            // Drain the JS queue while the child cannot have resumed yet.
                            assertTrue("Service did not drain", core.flushService())
                            assertEquals("Entry B arrived too early (resume requests: ${requests.size})", 1, showCount())
                        }
                    } else {
                        hostTask.moveToFront()
                        await("Host did not replace the mini program") {
                            scenario.state == Lifecycle.State.RESUMED && state()?.optInt("hides") == 1
                        }
                        assertFalse(child.isMiniProgramForeground())
                        scenario.onActivity { sdk.startMiniProgram(it, nextEntry) }
                    }
                } finally {
                    instrumentation.removeMonitor(monitor)
                }
                assertEquals("A paused or stopped task needs an explicit resume request", 1, requests.size)
                val request = requests.single()
                assertTrue(original.baseIntent.filterEquals(request))
                assertEquals(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION, request.flags)
                assertFalse(request.hasExtra(DiminaActivity.MINI_PROGRAM_KEY))
                await("Retained page did not return to the foreground") {
                    focused(child) && child.isMiniProgramForeground() && state()?.optJSONArray("pageShows")?.length() == 3
                }
                onMain { assertSame(child, current()) }
                val resumed = task()
                assertEquals(original.taskIdCompat, resumed.taskIdCompat)
                assertEquals(2, resumed.numActivities)
                assertSame(core, MiniApp.getInstance().peekJsCore(appId))
                val snapshot = state()!!
                assertEquals(2, snapshot.getInt("loads"))
                val shows = snapshot.getJSONArray("shows")
                assertEquals(2, shows.length())
                val secondShow = shows.getJSONObject(1)
                assertEquals("pages/index/index", secondShow.getString("path"))
                assertEquals("B", secondShow.getJSONObject("query").getString("id"))
                assertEquals(nextEntry.scene, secondShow.getInt("scene"))
                assertEquals("""["A:A","child:A","child:B"]""", snapshot.getJSONArray("pageShows").toString())
                assertEquals("B", snapshot.getJSONObject("enter").getJSONObject("query").getString("id"))
                assertEquals("A", snapshot.getJSONObject("launch").getJSONObject("query").getString("id"))
                core.evaluate("wx.navigateBack({})")
                await("Back did not reveal the original root") {
                    focused(root) && state()?.optJSONArray("pageShows")?.length() == 4
                }
                onMain { assertSame(root, current()) }
                assertEquals("""["A:A","child:A","child:B","A:B"]""", state()!!.getJSONArray("pageShows").toString())
                assertEquals(2, showCount())
            } finally {
                onMain { sdk.destroyAllMiniPrograms() }
            }
        }
    }

    @Test fun latestEntrySurvivesActualRecentsRestoreWithoutAnotherInstance() {
        val sdk = Dimina.init(context, Dimina.DiminaConfig.Builder().setEnableMultiTask(true).build())
        installProgram(sdk)
        ActivityScenario.launch<LoadingTestActivity>(Intent(context, LoadingTestActivity::class.java)).use { scenario ->
            lateinit var host: LoadingTestActivity
            scenario.onActivity { host = it }
            try {
                onMain { sdk.startMiniProgram(host, MiniProgram(appId, name = title, path = "pages/index/index?id=A")) }
                await("Initial onShow A missing") { showCount() == 1 && state()?.optInt("loads") == 1 }
                val core = MiniApp.getInstance().peekJsCore(appId)
                lateinit var activity: DiminaActivity
                onMain {
                    activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).filterIsInstance<DiminaActivity>().single()
                    @Suppress("DEPRECATION")
                    activity.setTaskDescription(ActivityManager.TaskDescription(title))
                }
                val taskId = activity.taskId
                assertEquals("A", state()!!.getJSONArray("shows").getJSONObject(0).getJSONObject("query").getString("id"))
                onMain { assertTrue(sdk.hideMiniProgram(appId)) }
                await("First onHide missing") { state()?.optInt("hides") == 1 }
                onMain { sdk.startMiniProgram(host, MiniProgram(appId, name = title, path = "pages/index/index?id=B")) }
                await("Entry B missing") { showCount() == 2 }
                assertEquals("B", state()!!.getJSONArray("shows").getJSONObject(1).getJSONObject("query").getString("id"))
                repeat(2) { index ->
                    shell("input keyevent KEYCODE_HOME")
                    await("Home did not hide mini program") { state()?.optInt("hides") == index + 2 }
                    shell("input keyevent KEYCODE_APP_SWITCH")
                    await("Cannot select mini program card in Recents") { clickTask(instrumentation.uiAutomation.rootInActiveWindow) }
                    await("Recents did not deliver onShow") { showCount() >= index + 3 }
                    val snapshot = state()!!
                    assertEquals(index + 3, snapshot.getJSONArray("shows").length())
                    assertEquals("B", snapshot.getJSONArray("shows").getJSONObject(index + 2).getJSONObject("query").getString("id"))
                    assertEquals("B", snapshot.getJSONObject("enter").getJSONObject("query").getString("id"))
                    assertEquals("A", snapshot.getJSONObject("launch").getJSONObject("query").getString("id"))
                    assertEquals(1, snapshot.getInt("launches")); assertEquals(1, snapshot.getInt("loads"))
                    assertSame(core, MiniApp.getInstance().peekJsCore(appId))
                    onMain {
                        assertSame(activity, ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).filterIsInstance<DiminaActivity>().single())
                    }
                    val tasks = context.getSystemService(ActivityManager::class.java).appTasks
                        .filter { it.taskInfo.baseIntent.data?.lastPathSegment == appId }
                    assertEquals(1, tasks.size); assertEquals(taskId, tasks.single().taskInfo.taskIdCompat)
                    android.util.Log.i("EntryQueryResumeTest", "cycle=$index taskId=$taskId state=$snapshot")
                }
            } finally {
                onMain { sdk.destroyAllMiniPrograms() }
            }
        }
    }
}
