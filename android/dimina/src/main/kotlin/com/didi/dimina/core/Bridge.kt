package com.didi.dimina.core

import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import com.didi.dimina.common.JavaScriptUtils
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import com.didi.dimina.Dimina
import com.didi.dimina.api.network.NetworkApi
import com.didi.dimina.bean.BridgeOptions
import com.didi.dimina.bean.MergedPageConfig
import com.didi.dimina.bean.PathInfo
import com.didi.dimina.common.LogUtils
import com.didi.dimina.common.PathUtils
import com.didi.dimina.common.Utils
import com.didi.dimina.common.VersionUtils
import com.didi.dimina.engine.qjs.JSValue
import com.didi.dimina.ui.view.DiminaNativeComponentBridge
import com.didi.dimina.ui.container.DiminaActivity
import com.didi.dimina.ui.container.DiminaPage
import com.didi.dimina.ui.container.EmbeddedViewport
import com.didi.dimina.ui.view.DiminaRenderBridge
import com.didi.dimina.ui.view.MiniProgramWebView
import com.didi.dimina.ui.view.installIsolatedRenderBridge
import com.didi.dimina.ui.view.supportsIsolatedRenderBridge
import com.didi.dimina.ui.view.postMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 拆掉一个页面运行时状态的两种原因。微信里 unloadPage 只有路由事件（reLaunch/
 * redirectTo/navigateBack/switchTab）会触发，退出小程序走的是 onAppEnterBackground，
 * 只派发 App.onHide，页面不收 onUnload。
 */
enum class PageStateTeardown {
    /** 路由卸载页面：页面确实被路由销毁。 */
    ROUTING,

    /** 退出小程序或整体换运行时：运行时随后整体销毁，页面不派发 onUnload。 */
    EXIT,
}

internal data class BridgeCallContext(val bridge: Bridge, val resourceLoadId: String?)

/**
 * Author: Doslin
 */
class Bridge internal constructor(
    val options: BridgeOptions,
    internal var page: DiminaPage,
) {
    constructor(options: BridgeOptions, parent: DiminaActivity) : this(options, parent.page)

    /** The hosting Activity for both full-screen and embedded pages. */
    val hostActivity: ComponentActivity get() = page.hostActivity

    /** Original full-screen API. Use [hostActivity] for an embedded bridge. */
    var parent: DiminaActivity
        get() = checkNotNull(hostActivity as? DiminaActivity) { "Use hostActivity for an embedded page" }
        set(value) { page = value.page }

    // Publish the page lifetime and its load ID together to the service and render threads.
    private sealed class State(val loadId: String? = null) {
        class Active(loadId: String? = null) : State(loadId) {
            @Volatile var failed = false
            var ready = false
            var viewport: EmbeddedViewport? = null
        }
        object Reloading : State()
        object Destroyed : State()
    }

    @Volatile
    internal var eventChannelId: String? = null

    private val tag = "Bridge"
    private val id: String = "bridge_${Utils.uuid()}"

    /**
     * 当前页面加载是否等待 tabSwitch 后再进入逻辑层页面栈。
     */
    private var deferPageStack: Boolean = false

    /**
     * 当前 bridge 是否已发送 tabSwitch，路由销毁时需要通过 pageUnload 清理待定切换状态。
     */
    private var tabSwitchNotified: Boolean = false

    @Volatile
    private var serviceResource: Boolean = false
    @Volatile
    private var renderResource: Boolean = false
    @Volatile
    private var state: State = State.Active()
    internal val resourceLoadId: String? get() = state.loadId

    internal fun notifyViewport() {
        val host = page.embedded ?: return
        val size = page.viewport ?: return
        val current = state as? State.Active ?: return
        if (!current.ready || current.failed || !host.isActive(page) || page.getActiveBridge() !== this) return
        val previous = current.viewport
        current.viewport = size
        // A new active page can have a different starting size (for example
        // a detail page without a tab bar). Seed the app's baseline silently.
        val windowCallback = host.windowCallback(options.appId, size)
        if (previous == null || previous == size) return
        val event = JSONObject().put("size", size.bounds())
            .put("deviceOrientation", page.systemInfo().getString("deviceOrientation"))
        windowCallback?.let { callback ->
            options.jscore.postMessage(com.didi.dimina.common.ApiUtils.createCallbackMessage(callback, event))
        }
        options.jscore.postMessage("pageResize", JSONObject().put("bridgeId", id).put("size", event))
    }

    private fun recordStartup(phase: String, loadId: String? = resourceLoadId, failure: String? = null) {
        RuntimeDiagnostics.launch(phase, options.appId, options.pathInfo.pagePath, id, loadId, failure)
    }
    private var renderBridgeCleanup: (() -> Unit)? = null
    private val canvasChannel = CanvasBinaryChannel(options.webview) { ready -> options.jscore.setCanvasBinaryReady(id, ready) }
    private val pageVisibilityLedger = PageVisibilityLedger { delivery ->
        options.jscore.postMessage(
            if (delivery == PageVisibilityDelivery.SHOW) "pageShow" else "pageHide",
            mapOf("bridgeId" to id)
        )
    }

    /**
     * Bridge 初始化逻辑
     */
    // 保存回调引用以便在销毁时移除
    private val serviceInvokeHandler: (JSONObject) -> JSValue? = { msg -> messageInvoke("service", msg) }
    private val servicePublishHandler: (JSONObject) -> Unit = { msg -> messagePublish(msg) }
    private val canvasPublishHandler: (JSONObject, Long, (String?) -> Unit) -> Unit = { msg, deadline, done -> messagePublish(msg, deadline, done) }

    fun init(addHandler: Boolean = true) {
        if (addHandler) {
            options.jscore.invoke(id, serviceInvokeHandler)
            options.jscore.publish(id, servicePublishHandler)
            options.jscore.canvasPublish(id, canvasPublishHandler)

            val miniView = options.webview as? MiniProgramWebView
            if (miniView != null) miniView.clearRenderBridge()
            else renderBridgeCleanup?.invoke()
            renderBridgeCleanup = null
            options.webview.removeJavascriptInterface(DiminaRenderBridge.TAG)
            options.webview.removeJavascriptInterface(DiminaNativeComponentBridge.TAG)
            if (supportsIsolatedRenderBridge()) {
                val dispose = installIsolatedRenderBridge(options.webview,
                    invoke = { msg -> messageInvoke("render", msg) },
                    publish = { msg, json, loadId ->
                        // Worker admission must not race destroy/start on redirectTo.
                        synchronized(this@Bridge) {
                            if (loadId == resourceLoadId) messagePublish(msg, sourceJson = json)
                        }
                    },
                    touch = { msg -> page.dispatchNativeComponentTouch(msg, this@Bridge) },
                    resourceLoadId = { resourceLoadId })
                (options.webview as? MiniProgramWebView)?.renderBridgeCleanup = dispose
                renderBridgeCleanup = dispose
            } else {
                // Older kernels keep the legacy full-screen bridge. Embedded mode
                // is disabled until an origin-scoped transport is available.
                options.webview.addJavascriptInterface(
                    DiminaRenderBridge(
                        invokeHandler = { msg -> messageInvoke("render", msg) },
                        publishHandler = { msg -> messagePublish(msg) }
                    ), DiminaRenderBridge.TAG)
                options.webview.addJavascriptInterface(
                    DiminaNativeComponentBridge(
                        touchHandler = { msg -> page.dispatchNativeComponentTouch(msg, this@Bridge) }
                    ), DiminaNativeComponentBridge.TAG)
            }
        }
        // 加载模版页面。调试模式通过 URL 参数让 pageFrame 在 render 初始化前启用 vConsole。
        val vConsoleQuery = if (Dimina.getInstance().isDebugMode()) "?vconsole=1" else ""
        options.webview.loadUrl(
            "${PathUtils.WEBVIEW_JSSDK_BASE_URL}${VersionUtils.getJSVersion()}/main/pageFrame.html$vConsoleQuery"
        )
    }

    /**
     * Start the bridge by loading resources in both render thread and logic thread.
     */
    fun start(visible: Boolean? = null) = start(visible, deferPageStack = false)

    internal fun start(visible: Boolean?, deferPageStack: Boolean) {
        val currentResourceLoadId = synchronized(this) {
            val loadId = Utils.uuid()
            state = State.Active(loadId).also { it.viewport = page.viewport }
            serviceResource = false
            renderResource = false
            this.deferPageStack = deferPageStack
            pageVisibilityLedger.onStart(visible)
            loadId
        }
        recordStartup("resource-load-start", currentResourceLoadId)

        // 通知渲染线程加载资源
        options.webview.postMessage(
            "loadResource",
            mapOf(
                "bridgeId" to id,
                "resourceLoadId" to currentResourceLoadId,
                "appId" to options.appId,
                "runtimeType" to options.runtimeType,
                "debugEnabled" to Dimina.getInstance().isDebugMode().toString(),
                "pagePath" to options.pathInfo.pagePath,
                "root" to options.root,
                "baseUrl" to PathUtils.WEBVIEW_JSAPP_BASE_URL
            )
        )

        // 使用协程在后台线程执行耗时的JS操作
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val jsFilePath = File(
                    page.filesDir,
                    "jsapp/${options.appId}/${options.root}/logic.js"
                ).absolutePath

                // evaluateFromFile 会自动处理重复加载的问题
                val evaluation = options.jscore.evaluateFromFile(jsFilePath)
                if (evaluation.type == JSValue.Type.ERROR) {
                    failResourceLoad(currentResourceLoadId, service = true)
                    return@launch
                }

                // 发送 loadResource 消息
                options.jscore.loadServicePage(
                    this@Bridge,
                    JSONObject().apply {
                        put("bridgeId", id)
                        put("resourceLoadId", currentResourceLoadId)
                        put("appId", options.appId)
                        put("runtimeType", options.runtimeType)
                        put("pagePath", options.pathInfo.pagePath)
                        put("query", options.pathInfo.query ?: JSONObject())
                        put("scene", options.scene)
                        put("root", options.root)
                        put("baseUrl", PathUtils.WEBVIEW_JSAPP_BASE_URL)
                        options.referrerInfo?.let {
                            put("referrerInfo", JSONObject(it.toString()))
                        }
                    }
                )

                LogUtils.d(tag, "Bridge started and resources loaded in background thread")
            } catch (e: Exception) {
                if (currentResourceLoadId == resourceLoadId && e !is kotlinx.coroutines.CancellationException) {
                    failResourceLoad(currentResourceLoadId, service = true)
                }
                LogUtils.e(tag, "Error starting bridge: ${e.message}")
            }
        }
    }

    /**
     * 消息处理
     */
    // Only the service thread waits; WebView work and its callback run on the UI thread.
    private fun canvasNodeSync(body: JSONObject): JSValue {
        fun failure(reason: String) = JSValue.createObject(JSONObject().put("error", reason).toString())
        if (Looper.myLooper() == Looper.getMainLooper()) return failure("Canvas query requires the service thread")
        val latch = CountDownLatch(1)
        val result = AtomicReference<JSONObject>()
        val active = AtomicBoolean(true)
        val deadline = System.currentTimeMillis() + 4500
        @Suppress("UNCHECKED_CAST")
        val buffers = body.remove("__diminaCanvasBuffers") as? Array<ByteArray> ?: emptyArray()
        val request = body
        val call = JavaScriptUtils.invokeWithJson("__diminaCanvasSync", request.toString())
        Handler(Looper.getMainLooper()).post {
            if (!active.get()) return@post
            if (state !is State.Active) {
                result.set(JSONObject().put("error", "Canvas page has been disposed"))
                latch.countDown()
            } else {
                canvasChannel.error?.let { error ->
                    result.set(JSONObject().put("error", error)); latch.countDown(); return@post
                }
                if (buffers.isNotEmpty() || canvasBinaryReady()) {
                    canvasChannel.query(body, buffers, deadline) { value, error ->
                        result.set(runCatching { JSONObject(value ?: "{}") }.getOrElse { JSONObject() }.apply {
                            if (error != null) put("error", error)
                        })
                        latch.countDown()
                    }
                    return@post
                }
                options.webview.evaluateJavascript("(function(){try{return $call}catch(e){return {error:String(e)}}})()") { value ->
                    result.set(runCatching { JSONObject(value) }.getOrElse {
                        JSONObject().put("error", "Canvas renderer returned no result")
                    })
                    canvasChannel.probe()
                    latch.countDown()
                }
            }
        }
        val completed = try { latch.await(5, TimeUnit.SECONDS) } catch (_: InterruptedException) {
            active.set(false)
            Thread.currentThread().interrupt()
            return failure("Canvas query interrupted")
        }
        active.set(false)
        if (!completed) return failure("Canvas query timed out")
        return JSValue.createObject(result.get().toString())
    }

    private fun canvasBinaryReady(): Boolean = options.jscore.isCanvasBinaryReady(id)

    internal fun invokeReloadRequest(msg: JSONObject): JSValue? {
        if (state === State.Destroyed || msg.optString("target") != "container" ||
            msg.optString("type") != "invokeAPI"
        ) return null
        val body = msg.optJSONObject("body") ?: return null
        if (body.optString("resourceLoadId").isNotEmpty() || !NetworkApi.canInvokeDuringReload(body)) return null
        return handleApiInvocation(body, null)
    }

    private fun messageInvoke(source: String, msg: JSONObject): JSValue? {
        val current = state
        if (current === State.Destroyed) return null
        val invocationLoadId = current.loadId

        val body = msg.getJSONObject("body")
        val bridgeId = body.optString("bridgeId")

        if (bridgeId.isNotEmpty() && bridgeId != id) {
            return JSValue.createUndefined()
        }
        val incomingResourceLoadId = body.optString("resourceLoadId")
        if (incomingResourceLoadId.isNotEmpty() && incomingResourceLoadId != invocationLoadId) {
            return JSValue.createUndefined()
        }

        val type = msg.getString("type")
        val target = msg.getString("target")

        // updatePath keeps the service alive. App.onShow can issue or cancel a request
        // before the replacement WebView is ready, while page-bound calls must stay closed.
        if (current === State.Reloading) {
            if (source != "service" || bridgeId != id) return null
            return invokeReloadRequest(msg)
        }

        if (source == "service" && target == "container" && type == "canvasNodeSync") {
            return canvasNodeSync(body)
        }

        LogUtils.d(tag, "[Container] receive msg from $source: $type")

        // Create transMsg object
        val transMsg = JSONObject().apply {
            put("type", type)
            put("body", JSONObject().apply {
                put("bridgeId", id)
                put("pagePath", options.pathInfo.pagePath)
                put("scene", options.scene)
                put("query", options.pathInfo.query)
                options.referrerInfo?.let {
                    put("referrerInfo", JSONObject(it.toString()))
                }
                // Copy all properties from original body
                for (key in body.keys()) {
                    put(key, body.get(key))
                }
            })
        }

        when (target) {
            "service" -> {
                when (type) {
                    "serviceResourceLoaded", "renderResourceLoaded" -> {
                        markResourceLoaded(current, type == "serviceResourceLoaded", transMsg)
                    }

                    "serviceResourceLoadFailed", "renderResourceLoadFailed" -> {
                        failResourceLoad(invocationLoadId, type == "serviceResourceLoadFailed", transMsg)
                    }

                    else -> forwardToService(transMsg)
                }
            }

            "container" -> {
                if (type == "invokeAPI") {
                    // 调用容器侧 API
                    return handleApiInvocation(body, invocationLoadId)
                } else if (type == "domReady") {
                    if (current !is State.Active || current.failed || current !== state) return null
                    recordStartup("dom-ready")
                    page.runOnUiThread {
                        if (state === current && !current.failed) {
                            current.ready = true
                            if (page.getActiveBridge() === this) {
                                page.onDomReady()
                                notifyViewport()
                            }
                        }
                    }
                }
            }

            "webview" -> {
                if (type == "invokeAPI") {
                    return handleApiInvocation(body, invocationLoadId)
                }
            }
        }
        return null
    }

    fun handleEmbeddedWebViewMessage(message: JSONObject) {
        val normalizedMessage = JSONObject(message.toString())
        val body = normalizedMessage.optJSONObject("body") ?: return
        body.put("bridgeId", id)
        if (body.has("parentWebViewId")) {
            body.put("parentWebViewId", id)
        }
        messageInvoke("webview", normalizedMessage)
    }

    /**
     * 消息中转
     */
    private fun messagePublish(
        msg: JSONObject,
        deadline: Long = Long.MAX_VALUE,
        admitted: ((String?) -> Unit)? = null,
        sourceJson: String? = null,
    ) {
        if (state !is State.Active) {
            admitted?.invoke("Canvas page has been disposed")
            return
        }
        val body = msg.getJSONObject("body")
        val bridgeId = body.optString("bridgeId")
        if (bridgeId.isNotEmpty() && bridgeId != id) {
            admitted?.invoke("Canvas page does not match")
            return
        }

        val target = msg.getString("target")
        if (admitted != null && target != "render") { admitted("Invalid Canvas publication target"); return }
        if (target == "service") {
            // Reuse the validated Render JSON. JsCore queues the string as data,
            // so even large publications never need to be re-encoded here.
            options.jscore.postMessage(sourceJson ?: msg.toString())
        } else if (target == "render") {
            if (RuntimeDiagnostics.enabled && msg.optString("type") == "firstRender" &&
                body.optString("resourceLoadId") == resourceLoadId
            ) {
                recordStartup("first-render-sent")
            }
            @Suppress("UNCHECKED_CAST")
            val buffers = body.remove("__diminaCanvasBuffers") as? Array<ByteArray> ?: emptyArray()
            if (deadline <= System.currentTimeMillis()) { admitted?.invoke("Canvas publication timed out"); return }
            canvasChannel.error?.let { admitted?.invoke(it); return }
            if (canvasBinaryReady()) { canvasChannel.publish(msg, buffers, deadline, admitted); return }
            if (buffers.isNotEmpty()) { admitted?.invoke("Canvas binary page is unavailable"); return }
            // 转发到渲染线程
            options.webview.postMessage(msg.toString())
            admitted?.invoke(null)
        }


    }

    private fun isResourceLoaded(): Boolean {
        return serviceResource && renderResource
    }

    @Synchronized
    private fun markResourceLoaded(current: State, service: Boolean, message: JSONObject) {
        if (current !is State.Active || current !== state || current.failed) return
        if (service) {
            if (serviceResource) return
            serviceResource = true
            recordStartup("service-resources-ready", current.loadId)
            options.jscore.notifyServiceReady()
        } else {
            if (renderResource) return
            renderResource = true
            recordStartup("render-resources-ready", current.loadId)
        }
        if (!isResourceLoaded()) return
        forwardToService(message.put("type", "resourceLoaded"))
    }

    @Synchronized
    private fun failResourceLoad(loadId: String?, service: Boolean, message: JSONObject? = null) {
        val current = state as? State.Active ?: return
        if (loadId == null || current.loadId != loadId || current.failed || isResourceLoaded()) return
        current.failed = true
        recordStartup("launch-failed", loadId, if (service) "service-resources" else "render-resources")
        val failure = message ?: JSONObject().put("body", JSONObject()
            .put("bridgeId", id)
            .put("resourceLoadId", loadId)
            .put("pagePath", options.pathInfo.pagePath))
        forwardToService(failure.put("type", "resourceLoadFailed"))
        page.runOnUiThread {
            if (state === current && page.getActiveBridge() === this) page.onPageLoadFailed()
        }
    }

    @Synchronized
    private fun forwardToService(msg: JSONObject) {
        if (state !is State.Active) {
            return
        }
        val type = msg.optString("type")
        if (type == "resourceLoaded" || type == "resourceLoadFailed") {
            eventChannelId?.let { msg.getJSONObject("body").put("eventChannelId", it) }
            eventChannelId = null
        }
        if (type == "resourceLoaded" && deferPageStack) {
            msg.getJSONObject("body").put("deferPageStack", true)
        }
        options.jscore.postMessage(msg.toString())
        if (type == "resourceLoaded") {
            pageVisibilityLedger.onResourceReady()
        }
    }

    fun pageShow() {
        pageVisibilityLedger.onShow()
    }

    fun pageHide() {
        pageVisibilityLedger.onHide()
    }

    /**
     * 通知逻辑层当前页面是选中的 tab，使 getCurrentPages 跟随当前 tab，
     * 覆盖缓存 tab 切换以及仍在加载中的冷启动 tab。
     */
    @Synchronized
    internal fun notifyTabSwitch() {
        if (state !is State.Active) return
        tabSwitchNotified = true
        val body = JSONObject().apply {
            put("bridgeId", id)
            put("pagePath", options.pathInfo.pagePath)
        }
        options.jscore.postMessage("tabSwitch", body)
    }

    fun onTabItemTap(index: Int, pagePath: String, text: String) {
        val body = JSONObject().apply {
            put("bridgeId", id)
            put("index", index)
            put("pagePath", pagePath)
            put("text", text)
        }
        options.jscore.postMessage("onTabItemTap", body)
    }

    fun destroy(
        keepHandler: Boolean = false,
        reason: PageStateTeardown = PageStateTeardown.ROUTING,
    ) {
        page.clearNativeComponents(this)
        val wasResourceLoaded: Boolean
        val hadTabSwitch: Boolean
        val hadDeferredPage: Boolean
        val pendingEventChannelId = synchronized(this) {
            wasResourceLoaded = isResourceLoaded()
            hadTabSwitch = tabSwitchNotified
            tabSwitchNotified = false
            hadDeferredPage = resourceLoadId != null && deferPageStack
            deferPageStack = false
            state = if (keepHandler && reason == PageStateTeardown.ROUTING) State.Reloading else State.Destroyed
            canvasChannel.close()
            serviceResource = false
            renderResource = false
            pageVisibilityLedger.reset()
            eventChannelId.also { eventChannelId = null }
        }
        if (options.isRoot) {
            if (state === State.Reloading) options.jscore.beginRootReload(this)
            else options.jscore.endRootReload(this)
        }
        MiniApp.getInstance().releaseBridgeLocationRequests(options.appId, this)

        // 发送页面卸载消息。退出小程序不是路由，页面不该收 onUnload——运行时紧接着整体销毁。
        // 已发起 tabSwitch 或 deferPageStack 但未完成加载的页面也需要 pageUnload 取消逻辑层的待定切换。
        if (reason == PageStateTeardown.ROUTING &&
            (wasResourceLoaded || hadDeferredPage || hadTabSwitch || pendingEventChannelId != null)
        ) {
            val body = JSONObject().put("bridgeId", id)
            pendingEventChannelId?.let { body.put("eventChannelId", it) }
            options.jscore.postMessage("pageUnload", body)
        }

        if (!keepHandler) {
            val miniView = options.webview as? MiniProgramWebView
            if (miniView == null) renderBridgeCleanup?.invoke()
            else if (miniView.renderBridgeCleanup === renderBridgeCleanup) miniView.clearRenderBridge()
            renderBridgeCleanup = null
            // 移除在 init() 中添加的回调
            if (!options.isRoot && reason == PageStateTeardown.ROUTING) {
                options.jscore.removeChildInvoke(id, serviceInvokeHandler)
            } else {
                options.jscore.removeInvoke(id, serviceInvokeHandler)
            }
            options.jscore.removePublish(id, servicePublishHandler)
            options.jscore.removeCanvasPublish(id, canvasPublishHandler)
        }

        LogUtils.d(tag, "Bridge page destroyed, keepHandler=$keepHandler")
    }

    /**
     * Handles API invocation from JavaScript
     */
    private fun handleApiInvocation(body: JSONObject, invocationLoadId: String?): JSValue? {
        var call: RuntimeDiagnostics.Call? = null
        try {
            val apiName = body.getString("name")

            // Handle params that could be either a JSONObject or a string
            val params = when {
                // Case 1: params is already a JSONObject
                body.optJSONObject("params") != null -> body.getJSONObject("params")

                // Case 2: params is a string, try to parse it as JSON
                body.has("params") -> {
                    val paramsValue = body.opt("params")
                    if (paramsValue is JSONArray) {
                        JSONObject().apply { put("args", body.optJSONArray("params"))}
                    } else {
                        JSONObject().apply { put("args", body.optString("params"))}
                    }
                }

                // Case 3: params is missing or null
                else -> JSONObject()
            }

            LogUtils.d(tag, "API invocation: $apiName")
            call = RuntimeDiagnostics.beginCall(apiName, options.appId, options.pathInfo.pagePath, id)
            var unhandled = false
            val callbackKinds = if (call == null) null else listOf("success", "fail", "complete")
                .mapNotNull { kind -> params.optString(kind).takeIf { it.isNotEmpty() }?.let { it to kind } }
                .toMap()
            fun noteCallback(response: JSONObject?) {
                if (response?.optString("type") != "triggerCallback") return
                val callbackId = response.optJSONObject("body")?.optString("id") ?: return
                callbackKinds?.get(callbackId)?.let { RuntimeDiagnostics.recordCall(call, "api-callback", it) }
            }

            // Use MiniApp to handle API invocation
            return page.runWithBridgeContext(this, invocationLoadId) {
                MiniApp.getInstance().invokeAPI(
                    appId = options.appId,
                    context = page,
                    apiName = apiName,
                    params = params,
                    extBridge = body.opt("extBridge") as? Boolean,
                    onUnhandled = if (call == null) null else {
                        {
                            unhandled = true
                            RuntimeDiagnostics.recordCall(call, "api-failed", "unregistered")
                        }
                    },
                    structuredResponseCallback = { response ->
                        options.jscore.postMessage(response)
                        if (callbackKinds != null) noteCallback(response)
                    }
                ) { response ->
                    // Send response back to JavaScript
                    options.jscore.postMessage(response)
                    if (!callbackKinds.isNullOrEmpty()) noteCallback(runCatching { JSONObject(response) }.getOrNull())
                }
            }.also { result ->
                if (call != null && !unhandled) {
                    when {
                        result?.type == JSValue.Type.ERROR -> RuntimeDiagnostics.recordCall(call, "api-failed", "native-error")
                        result != null -> RuntimeDiagnostics.recordCall(call, "api-returned", "sync")
                        callbackKinds.isNullOrEmpty() -> RuntimeDiagnostics.recordCall(call, "api-returned", "no-callback")
                    }
                }
            }
        } catch (e: Exception) {
            RuntimeDiagnostics.recordCall(call, "api-failed", "native-error")
            e.printStackTrace()
            LogUtils.e(tag, "Error invoking API: ${e.message}")
            return null
        }
    }

    /**
     * 更新 Bridge 的配置信息
     * @param pathInfo 新的路径信息
     * @param root 新的根路径
     * @param configInfo 新的页面配置
     */
    fun updateOptions(
        pathInfo: PathInfo,
        root: String,
        configInfo: MergedPageConfig
    ) {


        // 更新 options 中的相关配置
        options.pathInfo = pathInfo
        options.root = root
        options.configInfo = configInfo

        LogUtils.d(tag, "Bridge options updated: pathInfo=$pathInfo, root=$root")
    }
}
