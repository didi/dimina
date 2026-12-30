package com.didi.dimina.core

import android.app.Activity
import android.content.Context
import com.didi.dimina.Dimina
import com.didi.dimina.api.ApiRegistry
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.SyncResult
import com.didi.dimina.api.ext.ExtModuleHandler
import com.didi.dimina.api.base.AppEventApi
import com.didi.dimina.api.base.BaseAPI
import com.didi.dimina.api.base.SystemApi
import com.didi.dimina.api.base.UpdateApi
import com.didi.dimina.api.file.FileApi
import com.didi.dimina.api.device.ClipboardApi
import com.didi.dimina.api.device.BluetoothApi
import com.didi.dimina.api.device.ContactApi
import com.didi.dimina.api.device.KeyboardApi
import com.didi.dimina.api.device.PhoneApi
import com.didi.dimina.api.device.ScanApi
import com.didi.dimina.api.location.ChooseLocationApi
import com.didi.dimina.api.location.LocationApi
import com.didi.dimina.api.location.OpenLocationApi
import com.didi.dimina.api.device.ScreenApi
import com.didi.dimina.api.device.VibrateAPI
import com.didi.dimina.api.media.ImageApi
import com.didi.dimina.api.media.VideoApi
import com.didi.dimina.api.media.VideoToolApi
import com.didi.dimina.api.media.VideoDecoderApi
import com.didi.dimina.api.openapi.SettingApi
import com.didi.dimina.api.network.LocalNetworkApi
import com.didi.dimina.api.route.RouteApi
import com.didi.dimina.api.storage.StorageApi
import com.didi.dimina.api.ui.InteractionApi
import com.didi.dimina.api.ui.MenuApi
import com.didi.dimina.api.ui.NavigationBarApi
import com.didi.dimina.api.ui.NativeComponentApi
import com.didi.dimina.api.ui.ScrollApi
import com.didi.dimina.api.ui.TabBarApi
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.common.BundledResourcePolicy
import com.didi.dimina.common.LogUtils
import com.didi.dimina.common.Utils
import com.didi.dimina.common.VersionUtils
import com.didi.dimina.engine.qjs.JSValue
import com.didi.dimina.ui.container.DiminaActivity
import com.didi.dimina.ui.container.DiminaPage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Author: Doslin
 *
 * MiniApp API architecture to handle container-side APIs like navigation, photo gallery, camera functionality, etc.
 * This class provides a centralized way to manage all API handlers and their callbacks.
 */
class MiniApp private constructor() {
    private val tag = "MiniApp"
    private val retention = BackgroundRetention()
    private val retentionHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
    private var retentionPressure = false
    private val retentionTask = Runnable { collectRetainedApps() }

    @androidx.annotation.MainThread
    fun configureRetention(policy: RetentionPolicy) {
        retention.policy = policy
        scheduleRetention()
    }

    fun notifyMemoryPressure() {
        retentionHandler.post {
            retentionPressure = true
            scheduleRetention()
        }
    }

    internal fun retentionVisibility(appId: String, visible: Boolean) {
        if (visible) retention.forget(appId)
        else retention.hide(appId, android.os.SystemClock.elapsedRealtime())
        scheduleRetention()
    }

    private fun scheduleRetention() {
        retentionHandler.removeCallbacks(retentionTask)
        retentionHandler.post(retentionTask)
    }

    private fun collectRetainedApps() {
        retentionHandler.removeCallbacks(retentionTask)
        val now = android.os.SystemClock.elapsedRealtime()
        val canEvict: (String) -> Boolean = { DiminaActivity.canEvictRetainedApp(it) }
        val victims = retention.collect(now, retentionPressure, canEvict)
        retentionPressure = false
        victims.forEach { appId ->
            // No opener restoration or foreground task movement during cache eviction.
            DiminaActivity.closeForUninstall(appId)
            clear(appId)
        }
        retention.nextDelay(now, canEvict)?.let { retentionHandler.postDelayed(retentionTask, it) }
    }


    private val apiRegistry = ApiRegistry()
    private val bluetoothApi = BluetoothApi()
    private val videoDecoderApi = VideoDecoderApi()
    private val localNetworkApi = LocalNetworkApi()
    private val deviceNetworkApi = com.didi.dimina.api.device.NetworkApi()
    private val httpNetworkApi = com.didi.dimina.api.network.NetworkApi()
    private val locationApi = LocationApi()
    private val fileApi = FileApi()
    private val updateCheckRegistry = UpdateCheckRegistry()

    // Package workers check ownership while the main thread can close or remount a card.
    private val jsCoreMap = ConcurrentHashMap<String, JsCore>()

    // Map to store Bridge instances for each MiniProgram
    private val bridgeListMap = mutableMapOf<String, MutableList<Bridge>>()

    // One-shot App.onShow options for a mini program revealed by navigateBackMiniProgram.
    private val pendingAppShowOptions = mutableMapOf<String, JSONObject>()

    companion object {
        @Volatile
        private var instance: MiniApp = MiniApp()

        fun getInstance(): MiniApp {
            return instance
        }
    }

    init {
        // Register API handlers that are common for all MiniPrograms
        registerApiHandlers()
    }

    /**
     * Open a MiniProgram in DiminaActivity
     *
     * @param miniProgram The MiniProgram to open
     */
    fun openApp(context: Activity, miniProgram: MiniProgram) = openApp(context, miniProgram, null)

    internal fun openApp(context: Activity, miniProgram: MiniProgram, eventChannelId: String?) {
        val appId = miniProgram.appId
        if (miniProgram.root) RuntimeDiagnostics.launch("launch-start", appId, miniProgram.path)
        var createdRuntimeForLaunch = false
        try {
            check(!RemoteUpdateManager.isPackageOperationInProgress(appId)) { "package operation in progress" }
            collectRetainedApps()
            val alreadyRunning = isRunning(appId)
            getOrCreateJsCore(appId, context)
            createdRuntimeForLaunch = !alreadyRunning
            DiminaActivity.openMiniProgram(context, miniProgram, eventChannelId)
        } catch (error: Exception) {
            if (miniProgram.root) {
                RuntimeDiagnostics.launch("launch-failed", appId, miniProgram.path, failure = "host-launch")
            }
            // The runtime is registered before the Activity exists. A start that never happened
            // would otherwise leave [isRunning] true with no Activity to ever clear it, and every
            // retry would be rejected by navigateToMiniProgram's "already running" guard.
            if (createdRuntimeForLaunch) {
                LogUtils.e(tag, "Rolling back runtime for ${miniProgram.appId}: ${error.message}")
                clear(miniProgram.appId)
            }
            throw error
        }
    }

    @Synchronized
    fun setPendingAppShowOptions(appId: String, options: JSONObject) {
        pendingAppShowOptions[appId] = JSONObject(options.toString())
    }

    @Synchronized
    internal fun hasPendingAppShowOptions(appId: String): Boolean = pendingAppShowOptions.containsKey(appId)

    @Synchronized
    fun consumePendingAppShowOptions(appId: String): JSONObject? {
        return pendingAppShowOptions.remove(appId)
    }

    @Synchronized
    fun isRunning(appId: String): Boolean = jsCoreMap.containsKey(appId)

    /**
     * Get the JsCore instance for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @param context The context to use for initializing JsCore if needed
     * @return The JsCore instance for the MiniProgram
     */
    fun getJsCore(appId: String, context: Context? = null): JsCore {
        return getOrCreateJsCore(appId, context)
    }

    /**
     * Look up an already-running JsCore without creating one. A JsCore built without a real
     * Context never loads service.js (see [getOrCreateJsCore]), so callers that only want to
     * forward a lifecycle signal - and have no Context to hand over synchronously on the
     * caller's thread - must use this instead of [getJsCore].
     */
    fun peekJsCore(appId: String): JsCore? = jsCoreMap[appId]

    fun postUpdateStatus(appId: String, event: String) {
        jsCoreMap[appId]?.let { postUpdateStatus(it, event) }
    }

    private fun postUpdateStatus(runtime: JsCore, event: String) {
        runtime.postMessage("onUpdateStatusChange", mapOf("event" to event))
    }

    internal fun activatePendingUpdate(context: Context, appId: String, runtime: JsCore): Boolean {
        val activated = RemoteUpdateManager.activatePendingUpdate(context, appId) { jsCoreMap[appId] === runtime }
        // Never resolve the recipient by appId again after checking its identity.
        if (!activated && jsCoreMap[appId] === runtime) postUpdateStatus(runtime, "updatefail")
        return activated
    }

    fun startUpdateCheckIfNeeded(context: Context, miniProgram: MiniProgram) {
        if (!updateCheckRegistry.begin(miniProgram.appId)) {
            return
        }
        val operationToken = RemoteUpdateManager.operationToken(miniProgram.appId)

        CoroutineScope(Dispatchers.IO).launch {
            RemoteUpdateManager.checkForUpdate(
                context = context.applicationContext,
                miniProgram = miniProgram,
                notify = { event -> postUpdateStatus(miniProgram.appId, event) },
                operationToken = operationToken,
            )
        }
    }

    /**
     * Get or create a JsCore instance for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @return The JsCore instance for the MiniProgram
     */
    private fun getOrCreateJsCore(appId: String, context: Context? = null): JsCore {
        return jsCoreMap.getOrPut(appId) {
            LogUtils.d(tag, "Creating new JsCore instance for appId: $appId")
            JsCore().apply {
                init { initialized ->
                    if (initialized) {
                        context?.let {
                            try {
                                // JSSDK has its own version and readiness state. Do not gate it on
                                // the host-app update marker: that marker is shared with jsapp and
                                // reading it mutates the value seen by the next resource initializer.
                                val jsConfigString =
                                    context.assets.open("jssdk/config.json").bufferedReader()
                                        .use { it.readText() }
                                val sdkObject = JSONObject(jsConfigString)
                                val newVersionCode = sdkObject.getInt("versionCode")
                                val versionName = sdkObject.getString("versionName")
                                val oldVersionCode = VersionUtils.getJSVersion()
                                val activeServiceFile = File(
                                    context.filesDir,
                                    "jssdk/$oldVersionCode/main/assets/service.js"
                                )
                                val shouldExtract = BundledResourcePolicy.shouldExtract(
                                    bundledVersion = newVersionCode,
                                    installedVersion = oldVersionCode,
                                    requiredResourcePresent = activeServiceFile.isFile,
                                )

                                if (shouldExtract) {
                                    LogUtils.d(tag, "Extracting bundled JSSDK: $versionName($newVersionCode)")
                                    if (Utils.unzipAssets(
                                            context,
                                            "jssdk/main.zip",
                                            "jssdk/$newVersionCode",
                                            requiredPaths = listOf(
                                                "main/assets/service.js",
                                                "main/pageFrame.html",
                                            ),
                                        )
                                    ) {
                                        VersionUtils.setJSVersion(newVersionCode)
                                        LogUtils.d(tag, "JSSDK updated successfully to version $versionName($newVersionCode)")
                                    } else {
                                        LogUtils.e(
                                            tag,
                                            "Failed to extract JSSDK: $versionName($newVersionCode)"
                                        )
                                    }
                                } else {
                                    LogUtils.d(tag, "JSSDK is already available: version=$oldVersionCode")
                                }
                                // Inject custom API namespaces before loading service.js
                                val namespaces = Dimina.getInstance().getApiNamespaces()
                                if (namespaces.isNotEmpty()) {
                                    val json = org.json.JSONArray(namespaces).toString()
                                    evaluate("globalThis.__diminaApiNamespaces = $json")
                                }
                                // 注入已注册的 API 名字，使 service 层的 wx 对象能枚举到它们
                                val registeredApis = getAvailableApis()
                                if (registeredApis.isNotEmpty()) {
                                    val apisJson = org.json.JSONArray(registeredApis).toString()
                                    evaluate("globalThis.__diminaRegisteredApis = $apisJson")
                                }

                                evaluateFromFile(
                                    File(
                                        context.filesDir.absolutePath,
                                        "jssdk/${VersionUtils.getJSVersion()}/main/assets/service.js"
                                    ).absolutePath
                                )
                                LogUtils.d(tag, "JsCore initialized for appId: $appId")
                            } catch (e: Exception) {
                                RuntimeDiagnostics.launch("launch-failed", appId, failure = "service-runtime")
                                LogUtils.e(tag, "Error extracting js sdk: ${e.message}")
                            }
                        }
                    } else {
                        RuntimeDiagnostics.launch("launch-failed", appId, failure = "service-runtime")
                        LogUtils.e(tag, "Failed to initialize JsCore for appId: $appId")
                    }
                }
            }
        }
    }

    /**
     * Registers all API handlers with the registry
     */
    private fun registerApiHandlers() {
        // base
        BaseAPI().registerWith(apiRegistry)
        SystemApi().registerWith(apiRegistry)
        UpdateApi().registerWith(apiRegistry)

        // device
        ClipboardApi().registerWith(apiRegistry)
        KeyboardApi().registerWith(apiRegistry)
        PhoneApi().registerWith(apiRegistry)
        ContactApi().registerWith(apiRegistry)
        deviceNetworkApi.registerWith(apiRegistry)
        VibrateAPI().registerWith(apiRegistry)
        ScanApi().registerWith(apiRegistry)
        ChooseLocationApi().registerWith(apiRegistry)
        OpenLocationApi().registerWith(apiRegistry)
        locationApi.registerWith(apiRegistry)
        ScreenApi().registerWith(apiRegistry)
        bluetoothApi.registerWith(apiRegistry)

        // media
        ImageApi().registerWith(apiRegistry)
        VideoApi().registerWith(apiRegistry)
        VideoToolApi().registerWith(apiRegistry)
        videoDecoderApi.registerWith(apiRegistry)
        SettingApi().registerWith(apiRegistry)

        // route
        RouteApi().registerWith(apiRegistry)

        // ui
        AppEventApi().registerWith(apiRegistry)
        InteractionApi().registerWith(apiRegistry)
        NavigationBarApi().registerWith(apiRegistry)
        ScrollApi().registerWith(apiRegistry)
        TabBarApi().registerWith(apiRegistry)
        MenuApi().registerWith(apiRegistry)
        NativeComponentApi().registerWith(apiRegistry)

        // network
        httpNetworkApi.registerWith(apiRegistry)
        localNetworkApi.registerWith(apiRegistry)
        com.didi.dimina.api.network.WebSocketApi().registerWith(apiRegistry)

        // storage
        StorageApi().registerWith(apiRegistry)

        // file
        fileApi.registerWith(apiRegistry)
    }

    /**
     * 注册第三方扩展 bridge 模块。
     *
     * 宿主在 SDK 初始化后调用此方法，向框架注册 native 模块处理器。
     * 小程序侧通过 `wx.extBridge` / `wx.extOnBridge` / `wx.extOffBridge` 触发对应模块。
     *
     * @param moduleName 模块名，与 JS 侧 `module` 参数一致
     * @param handler    模块处理器，参见 [ExtModuleHandler]
     */
    fun registerExtModule(moduleName: String, handler: ExtModuleHandler) {
        apiRegistry.registerExtModule(moduleName, handler)
    }

    /**
     * Gets a set of all available API names from registered handlers
     *
     * @return Set of all available API names
     */
    fun getAvailableApis(): Set<String> {
        return apiRegistry.getAvailableApiNames()
    }

    internal fun isApiAvailable(name: String): Boolean = apiRegistry.isApiAvailable(name)

    /**
     * Handles API invocation from JavaScript
     *
     * @param context The Activity context
     * @param apiName The name of the API to invoke
     * @param params Parameters for the API call
     * @param responseCallback Callback to send response back to JavaScript
     * @return True if API was successfully invoked, false otherwise
     */
    fun invokeAPI(
        appId: String,
        context: DiminaActivity,
        apiName: String,
        params: JSONObject,
        structuredResponseCallback: ((JSONObject) -> Unit)? = null,
        responseCallback: (String) -> Unit,
    ): JSValue? = invokeAPI(appId, context, apiName, params, structuredResponseCallback, null,
        responseCallback = responseCallback)

    internal fun invokeAPI(
        appId: String,
        context: DiminaActivity,
        apiName: String,
        params: JSONObject,
        structuredResponseCallback: ((JSONObject) -> Unit)?,
        onUnhandled: (() -> Unit)?,
        extBridge: Boolean? = null,
        responseCallback: (String) -> Unit,
    ): JSValue? = invokeAPI(appId, context.page, apiName, params, structuredResponseCallback,
        onUnhandled, extBridge, responseCallback)

    internal fun invokeAPI(
        appId: String,
        context: DiminaPage,
        apiName: String,
        params: JSONObject,
        structuredResponseCallback: ((JSONObject) -> Unit)?,
        onUnhandled: (() -> Unit)?,
        extBridge: Boolean? = null,
        responseCallback: (String) -> Unit,
    ): JSValue? {

        var isAsyncMethod = false
        var afterComplete: (() -> Unit)? = null
        var completeCarriesResult = false
        var callbackResult: JSONObject? = null
        fun deliverFileCallback(key: String, value: JSONObject?) {
            val callbackId = params.optString(key)
            if (callbackId.isNotEmpty()) structuredResponseCallback?.invoke(ApiUtils.createCallbackMessage(callbackId, value))
        }
        val structuredFile = extBridge != true && apiName.startsWith("FileSystemManager.") &&
            structuredResponseCallback != null
        try {
            LogUtils.d(tag, "Invoking API: $apiName")

            // Invoke the API
            val result = apiRegistry.invoke(context, appId, apiName, params, responseCallback, onUnhandled, extBridge)
            if (result is AsyncResult) {
                isAsyncMethod = true
                afterComplete = result.afterComplete
                completeCarriesResult = result.completeCarriesResult
                callbackResult = result.value
                val errorMsg = result.value.optString("errMsg", "")
                if (errorMsg.isNotEmpty()) {
                    if (structuredFile) {
                        deliverFileCallback(if (errorMsg.endsWith(":ok")) "success" else "fail", result.value)
                    } else if (errorMsg.endsWith(":ok")) {
                        ApiUtils.invokeSuccess(params, result.value, responseCallback)
                    } else {
                        // API not found or invocation failed
                        ApiUtils.invokeFail(params, result.value, responseCallback)
                    }
                    return null
                }
            } else if (result is SyncResult) {
                return result.value
            }
        } catch (e: Exception) {
            // Collect all error information
            e.printStackTrace()
            LogUtils.e(tag, "Error invoking API: ${e.message}")
            if (isAsyncMethod) {
                val failureResult = JSONObject().apply {
                    put("errMsg", "$apiName:fail ${e.message}")
                }
                callbackResult = failureResult
                if (structuredFile) deliverFileCallback("fail", failureResult)
                else ApiUtils.invokeFail(params, failureResult, responseCallback)
            } else {
                // JNI 会把 ERROR 类型转换为 JS_ThrowInternalError，保持同步 API 的抛错语义。
                return JSValue.createError("$apiName:fail ${e.message ?: "operation failed"}")
            }
        } finally {
            if (isAsyncMethod) {
                if (structuredFile) deliverFileCallback("complete", callbackResult.takeIf { completeCarriesResult })
                else ApiUtils.invokeComplete(
                    params,
                    responseCallback,
                    callbackResult.takeIf { completeCarriesResult },
                )
                afterComplete?.let { action ->
                    jsCoreMap[appId]?.postAfterMessages(action) ?: action()
                }
            }
        }
        return null
    }

    /**
     * Get the list of Bridge instances for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @return The list of Bridge instances for the MiniProgram
     */
    fun getBridgeList(appId: String): MutableList<Bridge> {
        return bridgeListMap.getOrPut(appId) { mutableListOf() }
    }

    /**
     * Add a Bridge instance for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @param bridge The Bridge instance to add
     */
    fun addBridge(appId: String, bridge: Bridge) {
        getBridgeList(appId).add(bridge)
        LogUtils.d(
            tag,
            "Added Bridge for appId: $appId, total bridges: ${getBridgeList(appId).size}"
        )
    }

    /**
     * Remove the Bridge instance for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @return The removed Bridge instance, or null if no Bridge was removed
     */
    fun removeBridge(appId: String, bridge: Bridge): Bridge? {
        val bridgeList = getBridgeList(appId)
        if (bridgeList.isEmpty()) return null

        val removedBridge = if (bridgeList.remove(bridge)) bridge else null
        LogUtils.d(tag, "Removed Bridge for appId: $appId, remaining bridges: ${bridgeList.size}")
        return removedBridge
    }

    /**
     * Check if there are any Bridge instances for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @return True if there are no Bridge instances, false otherwise
     */
    fun isBridgeListEmpty(appId: String): Boolean {
        return getBridgeList(appId).isEmpty()
    }

    fun isBridgeListEmpty(): Boolean {
        return bridgeListMap.isEmpty()
    }

    /**
     * Get the last Bridge instance for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram
     * @return The last Bridge instance, or null if there are no Bridge instances
     */
    fun getLastBridge(appId: String): Bridge? {
        return getBridgeList(appId).lastOrNull()
    }

    @androidx.annotation.MainThread
    internal fun setLocationForeground(appId: String, context: Context, foreground: Boolean) {
        locationApi.setForeground(appId, context, foreground)
    }

    @androidx.annotation.MainThread
    internal fun releaseActivityLocationRequests(appId: String, activity: DiminaPage) {
        locationApi.releaseActivity(appId, activity)
    }

    @androidx.annotation.MainThread
    internal fun releaseBridgeLocationRequests(appId: String, bridge: Bridge) {
        locationApi.releaseBridge(appId, bridge)
    }

    /**
     * Clears all API resources and callbacks for a specific MiniProgram
     *
     * @param appId The ID of the MiniProgram to clear resources for
     */
    @androidx.annotation.MainThread
    fun clear(appId: String) {
        retention.forget(appId)
        updateCheckRegistry.reset(appId)
        synchronized(this) {
            pendingAppShowOptions.remove(appId)
        }
        // Submit socket teardown before a rapid reopen can register the next owner. Never wait
        // here: clear() runs during Activity destruction, when Android still needs to draw and
        // transfer focus. Detach this runtime and reject late callbacks immediately; only its
        // message thread waits for socket cleanup before destroying the native engine.
        val socketDisposal = com.didi.dimina.api.network.WebSocketManager.shared.disposeOwnerAsync(appId)
        jsCoreMap.remove(appId)?.let { jsCore ->
            LogUtils.d(tag, "Scheduling JsCore destruction for appId: $appId")
            jsCore.destroyAfterMessages { socketDisposal.join() }
        }

        // 清理第三方扩展的持续订阅
        apiRegistry.clearExtSubscriptions(appId)
        bluetoothApi.clearApp(appId)
        localNetworkApi.clearApp(appId)
        deviceNetworkApi.clearApp(appId)
        httpNetworkApi.clearApp(appId)
        locationApi.clearApp(appId)
        fileApi.clearApp(appId)
        videoDecoderApi.clearApp(appId)
        // 正在后台写盘的 canvas 导出属于这一代 runtime；换代之后它的回调没有接收方，
        // 已经发布的文件也不会有人来取。
        com.didi.dimina.api.media.CanvasExportGeneration.invalidate(appId)

        // Clear Bridge list for this appId
        bridgeListMap.remove(appId)?.let { bridges ->
            LogUtils.d(tag, "Removed ${bridges.size} bridges for appId: $appId")
        }
    }

    /**
     * Clears all API resources and callbacks for all MiniPrograms
     */
    @androidx.annotation.MainThread
    fun clearAll() {
        retention.clear()
        retentionHandler.removeCallbacks(retentionTask)
        updateCheckRegistry.resetAll()
        synchronized(this) {
            pendingAppShowOptions.clear()
        }
        // Reuse per-owner cleanup so subscriptions, Bluetooth and local-network listeners
        // are released too. Take the union before clear() mutates either map.
        (jsCoreMap.keys + bridgeListMap.keys).toSet().forEach { clear(it) }
        retentionPressure = false
        retentionHandler.removeCallbacks(retentionTask)
        // Also discard owner state with no live runtime; clear() installed each runtime's barrier.
        com.didi.dimina.api.network.WebSocketManager.shared.disposeAllAsync()
        deviceNetworkApi.clearAll()
        httpNetworkApi.clearAll()
        locationApi.clearAll()
        fileApi.clearAll()

        // Clear all Bridge lists
        bridgeListMap.clear()
        LogUtils.d(tag, "Cleared all Bridge lists")
    }

    fun registerApi(handler: BaseApiHandler) {
        handler.registerWith(apiRegistry)
    }

    fun destroy() {
        fileApi.clearAll()
        videoDecoderApi.clearAll()
        httpNetworkApi.clearAll()
        // Clear API resources
        apiRegistry.clear()
    }
}
