package com.didi.dimina.api

import com.didi.dimina.common.ApiUtils
import com.didi.dimina.engine.qjs.JSValue
import com.didi.dimina.ui.container.DiminaActivity
import com.didi.dimina.ui.container.DiminaPage
import org.json.JSONObject


sealed class APIResult
data class SyncResult(val value: JSValue) : APIResult()
data class AsyncResult @JvmOverloads constructor(
    val value: JSONObject,
    /**
     * App/container lifecycle work that must run only after success/fail and complete have been
     * queued back to the service runtime. This keeps exit/restart from destroying the caller's
     * JsCore before those callbacks are delivered.
     */
    val afterComplete: (() -> Unit)? = null,
    /**
     * Whether `complete` receives the same result object as success/fail. This is the mini-program
     * callback contract; callers may opt out only for a deliberately different internal protocol.
     */
    val completeCarriesResult: Boolean = true,
) : APIResult()
data class NoneResult(val value: Any? = null) : APIResult()

/**
 * Base interface for all API handlers
 * Author: Doslin
 */
interface ApiHandler {
    /**
     * Handles an API call
     * 
     * @param params Parameters for the API call
     * @return True if API was successfully handled, false otherwise
     */
    fun handleAction(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult
    
}

/**
 * Abstract base class for API handlers
 */
abstract class BaseApiHandler : ApiHandler {

    /**
     * Set of API names that this handler can process
     */
    protected open val apiNames: Set<String> = emptySet()
    internal open fun isAvailable(): Boolean = true

    
    override fun handleAction(activity: DiminaActivity, appId: String, apiName: String, params: JSONObject, responseCallback: (String) -> Unit): APIResult {
        return handleAction(activity.page, appId, apiName, params, responseCallback)
    }

    internal open fun handleAction(
        activity: DiminaPage,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        return ApiUtils.createUnsupportedErrorResponse(apiName)
    }

    /**
     * Registers all API names with the registry
     */
    fun registerWith(registry: ApiRegistry) {
        // Register each API name
        apiNames.forEach { apiName ->
            registry.register(apiName, this)
        }
    }
}
