package com.didi.dimina.api.ui

import com.didi.dimina.api.APIResult
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.ui.container.DiminaActivity
import org.json.JSONObject

internal fun isValidNavigationBarFrontColor(frontColor: String): Boolean =
    frontColor.lowercase() in setOf("#ffffff", "#000000")

internal fun parseAlertBeforeUnloadMessage(params: JSONObject): Result<String> {
    val raw = params.opt("message")
    if (raw !is String || raw.isEmpty()) {
        return Result.failure(IllegalArgumentException("parameter.message should be String"))
    }
    return Result.success(raw)
}

/**
 * Author: Doslin
 */
class NavigationBarApi : BaseApiHandler() {
    private companion object {
        const val SET_NAVIGATION_BAR_TITLE = "setNavigationBarTitle"
        const val SET_NAVIGATION_BAR_COLOR = "setNavigationBarColor"
        const val SHOW_NAVIGATION_BAR_LOADING = "showNavigationBarLoading"
        const val HIDE_NAVIGATION_BAR_LOADING = "hideNavigationBarLoading"
        const val HIDE_HOME_BUTTON = "hideHomeButton"
        const val HIDE_STATUS_BAR = "miniapp.hideStatusBar"
        const val SHOW_STATUS_BAR = "miniapp.showStatusBar"
        const val ENABLE_ALERT_BEFORE_UNLOAD = "enableAlertBeforeUnload"
        const val DISABLE_ALERT_BEFORE_UNLOAD = "disableAlertBeforeUnload"
    }

    override val apiNames = setOf(
        SET_NAVIGATION_BAR_TITLE,
        SET_NAVIGATION_BAR_COLOR,
        SHOW_NAVIGATION_BAR_LOADING,
        HIDE_NAVIGATION_BAR_LOADING,
        HIDE_HOME_BUTTON,
        HIDE_STATUS_BAR,
        SHOW_STATUS_BAR,
        ENABLE_ALERT_BEFORE_UNLOAD,
        DISABLE_ALERT_BEFORE_UNLOAD,
    )

    override fun handleAction(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        return when (apiName) {
            HIDE_STATUS_BAR, SHOW_STATUS_BAR -> {
                val caller = activity.currentBridgeCallContext
                activity.runOnUiThread {
                    val error = try {
                        if (caller != null && activity.setPageStatusBarVisible(caller, apiName == SHOW_STATUS_BAR)) {
                            null
                        } else "page not found"
                    } catch (e: RuntimeException) {
                        e.message ?: "window unavailable"
                    }
                    val result = JSONObject().put("errMsg", if (error == null) "$apiName:ok" else "$apiName:fail $error")
                    if (error == null) ApiUtils.invokeSuccess(params, result, responseCallback)
                    else ApiUtils.invokeFail(params, result, responseCallback)
                    ApiUtils.invokeComplete(params, responseCallback, result)
                }
                NoneResult()
            }

            SET_NAVIGATION_BAR_TITLE -> {
                val title = params.optString("title")
                if (title.isEmpty()) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$SET_NAVIGATION_BAR_TITLE:fail title is required")
                    })
                }
                activity.setNavigationBarTitle(title)
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$SET_NAVIGATION_BAR_TITLE:ok")
                })
            }

            SET_NAVIGATION_BAR_COLOR -> {
                val frontColor = params.optString("frontColor")
                if (frontColor.isEmpty()) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$SET_NAVIGATION_BAR_COLOR:fail frontColor is required")
                    })
                }
                if (!isValidNavigationBarFrontColor(frontColor)) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$SET_NAVIGATION_BAR_COLOR:fail invalid frontColor")
                    })
                }
                val backgroundColor = params.optString("backgroundColor")
                if (backgroundColor.isEmpty()) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$SET_NAVIGATION_BAR_COLOR:fail backgroundColor is required")
                    })
                }
                activity.setNavigationBarColor(frontColor, backgroundColor)
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$SET_NAVIGATION_BAR_COLOR:ok")
                })
            }

            SHOW_NAVIGATION_BAR_LOADING -> {
                activity.showNavigationBarLoading()
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$SHOW_NAVIGATION_BAR_LOADING:ok")
                })
            }

            HIDE_NAVIGATION_BAR_LOADING -> {
                activity.hideNavigationBarLoading()
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$HIDE_NAVIGATION_BAR_LOADING:ok")
                })
            }

            HIDE_HOME_BUTTON -> {
                activity.hideHomeButton()
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$HIDE_HOME_BUTTON:ok")
                })
            }

            ENABLE_ALERT_BEFORE_UNLOAD -> {
                val message = parseAlertBeforeUnloadMessage(params).getOrElse { error ->
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$ENABLE_ALERT_BEFORE_UNLOAD:fail ${error.message}")
                    })
                }
                activity.enableAlertBeforeUnload(message)
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$ENABLE_ALERT_BEFORE_UNLOAD:ok")
                })
            }

            DISABLE_ALERT_BEFORE_UNLOAD -> {
                activity.disableAlertBeforeUnload()
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$DISABLE_ALERT_BEFORE_UNLOAD:ok")
                })
            }

            else -> super.handleAction(activity, appId, apiName, params, responseCallback)
        }
    }
}
