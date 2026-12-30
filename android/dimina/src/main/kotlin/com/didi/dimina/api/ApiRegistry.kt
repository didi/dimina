package com.didi.dimina.api

import com.didi.dimina.api.ext.ExtBridgeApi
import com.didi.dimina.api.ui.InteractionApi
import com.didi.dimina.api.ext.ExtModuleHandler
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.common.LogUtils
import com.didi.dimina.ui.container.DiminaActivity
import com.didi.dimina.ui.container.DiminaPage
import org.json.JSONObject

/**
 * API Registry to manage all API handlers
 * Author: Doslin
 */
class ApiRegistry {
    private val tag = "ApiRegistry"
    private val apiHandlers = mutableMapOf<String, ApiHandler>()

    // 宿主注册的第三方扩展模块，key=moduleName
    private val extModules = mutableMapOf<String, ExtModuleHandler>()

    // extBridge 一次性调用的处理器，共享 extModules 引用
    private val extBridgeApi by lazy { ExtBridgeApi(extModules) }

    // extOnBridge 持续订阅的取消函数。跨小程序栈共享 ApiRegistry，必须按 owner 隔离。
    private data class ExtSubscriptionKey(val appId: String, val eventKey: String)
    private val extSubscriptions = mutableMapOf<ExtSubscriptionKey, Runnable>()

    /**
     * Registers an API handler
     */
    fun register(name: String, handler: ApiHandler) {
        apiHandlers[name] = handler
    }

    /**
     * 注册第三方扩展 bridge 模块
     * @param moduleName 模块名，对应 extBridge/extOnBridge 的 module 参数
     * @param handler    模块处理器
     */
    fun registerExtModule(moduleName: String, handler: ExtModuleHandler) {
        extModules[moduleName] = handler
        LogUtils.d(tag, "Registered ext module: $moduleName")
    }

    /**
     * Invokes an API
     *
     * @param apiName The name of the API to invoke
     * @param params Parameters for the API call
     * @return True if API was successfully invoked, false otherwise
     */
    fun invoke(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult = invoke(activity, appId, apiName, params, responseCallback, null)

    internal fun invoke(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
        onUnhandled: (() -> Unit)?,
        extBridge: Boolean? = null,
    ): APIResult = invoke(activity.page, appId, apiName, params, responseCallback, onUnhandled, extBridge)

    internal fun invoke(
        activity: DiminaPage,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
        onUnhandled: (() -> Unit)?,
        extBridge: Boolean? = null,
    ): APIResult {
        if (extBridge == true) {
            return extBridgeApi.handleAction(activity, appId, apiName, params, responseCallback)
        }

        if (activity.embedded != null && (apiName == "onWindowResize" || apiName == "offWindowResize")) {
            activity.embedded.subscribe(appId, if (apiName == "onWindowResize") params.optString("callbackId", params.optString("success")) else null)
            return NoneResult()
        }

        // 1. 优先命中已注册的标准 API
        apiHandlers[apiName]?.let { handler ->
            // Keep the Activity override for third-party handlers on the original host.
            val host = activity.hostActivity
            return when {
                handler is InteractionApi && activity.embeddedInteractions != null ->
                    activity.embeddedInteractions.handleAction(activity, appId, apiName, params, responseCallback)
                activity.embedded == null && host is DiminaActivity -> handler.handleAction(host, appId, apiName, params, responseCallback)
                handler is BaseApiHandler -> handler.handleAction(activity, appId, apiName, params, responseCallback)
                else -> ApiUtils.createUnsupportedErrorResponse(apiName)
            }
        }

        // 2. 兼容旧 JSSDK 中通过 params.module 标识的扩展调用。
        if (extBridge == null && params.has("module")) {
            return extBridgeApi.handleAction(activity, appId, apiName, params, responseCallback)
        }

        // 3. extOnBridge / extOffBridge：apiName 格式为 "${module}_${event}"
        val matchedModule = if (extBridge == null) {
            extModules.keys.firstOrNull { apiName.startsWith("${it}_") }
        } else {
            null
        }
        if (matchedModule != null) {
            val event = apiName.removePrefix("${matchedModule}_")
            val successId = params.optString("success", "")
            return if (successId.isNotEmpty()) {
                handleExtOnBridge(
                    appId,
                    matchedModule,
                    event,
                    apiName,
                    params,
                    successId,
                    responseCallback,
                )
            } else {
                handleExtOffBridge(appId, apiName)
                NoneResult()
            }
        }

        LogUtils.e(tag, "API not found: $apiName")
        onUnhandled?.invoke()
        return NoneResult()
    }

    /**
     * 处理 extOnBridge：启动持续订阅，保存取消函数
     */
    private fun handleExtOnBridge(
        appId: String,
        module: String,
        event: String,
        eventKey: String,
        params: JSONObject,
        successCallbackId: String,
        responseCallback: (String) -> Unit,
    ): APIResult {
        val handler = extModules[module] ?: return NoneResult()
        val subscriptionKey = ExtSubscriptionKey(appId, eventKey)

        // 若已有相同订阅，先取消旧的
        extSubscriptions.remove(subscriptionKey)?.run()

        val callback = object : com.didi.dimina.api.ext.ExtCallback {
            override fun onSuccess(result: JSONObject) {
                responseCallback(ApiUtils.createCallbackResponse(successCallbackId, result))
            }

            override fun onFail(error: JSONObject) {
                LogUtils.e(tag, "extOnBridge error ($eventKey): $error")
            }
        }

        val unsubscribe = handler.handle(event, JSONObject(), callback)
        if (unsubscribe != null) {
            extSubscriptions[subscriptionKey] = unsubscribe
        }
        return NoneResult()
    }

    /**
     * 处理 extOffBridge：取消持续订阅
     */
    private fun handleExtOffBridge(appId: String, eventKey: String) {
        extSubscriptions.remove(ExtSubscriptionKey(appId, eventKey))?.run()
        LogUtils.d(tag, "extOffBridge: cancelled subscription for $eventKey")
    }

    /** 取消指定小程序的持续订阅，不影响仍在返回栈中的 opener。 */
    fun clearExtSubscriptions(appId: String) {
        val owned = extSubscriptions.filterKeys { it.appId == appId }
        owned.keys.forEach(extSubscriptions::remove)
        owned.values.forEach { it.run() }
    }
    
    /**
     * Clears all API handlers
     */
    fun clear() {
        extSubscriptions.values.forEach { it.run() }
        extSubscriptions.clear()
        apiHandlers.clear()
    }
    
    /**
     * Gets a set of all registered API names
     * 
     * @return Set of all registered API names
     */
    fun getRegisteredApiNames(): Set<String> {
        return apiHandlers.keys
    }

    internal fun getAvailableApiNames(): Set<String> =
        apiHandlers.filterValues { (it as? BaseApiHandler)?.isAvailable() != false }.keys

    internal fun isApiAvailable(name: String): Boolean {
        val handler = apiHandlers[name] ?: return false
        return (handler as? BaseApiHandler)?.isAvailable() != false
    }
}
