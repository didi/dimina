package com.didi.dimina.api.location

import androidx.annotation.MainThread
import com.didi.dimina.api.APIResult
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.common.LogUtils
import com.didi.dimina.map.EmbeddedMapHost
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.LocationSelection
import com.didi.dimina.map.MapProviders
import com.didi.dimina.ui.container.DiminaPage
import org.json.JSONObject

internal class ChooseLocationApi : BaseApiHandler() {
    private companion object {
        const val NAME = "chooseLocation"
    }

    override val apiNames = setOf(NAME)

    override fun isAvailable() = MapProviders.locationPicker() != null

    override fun handleAction(
        activity: DiminaPage,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        val initialLocation = try {
            chooseLocationInitialCoordinate(params)
        } catch (error: IllegalArgumentException) {
            return AsyncResult(failure(error.message.orEmpty()), completeCarriesResult = true)
        }

        activity.runOnUiThread {
            activity.locationPicker.open(initialLocation) { result ->
                val response = result.fold(
                    onSuccess = { selection ->
                        JSONObject().put("errMsg", "$NAME:ok")
                            .put("latitude", selection.coordinate.latitude)
                            .put("longitude", selection.coordinate.longitude)
                            .put("name", selection.name)
                            .put("address", selection.address)
                    },
                    onFailure = { failure(it.message ?: "operation failed") },
                )
                if (result.isSuccess) ApiUtils.invokeSuccess(params, response, responseCallback)
                else ApiUtils.invokeFail(params, response, responseCallback)
                ApiUtils.invokeComplete(params, responseCallback, response)
            }
        }
        return NoneResult()
    }

    private fun failure(reason: String) = JSONObject().put("errMsg", "$NAME:fail $reason")
}

internal fun chooseLocationInitialCoordinate(params: JSONObject): LocationCoordinate? {
    if (!params.has("latitude") && !params.has("longitude")) return null
    val latitude = (params.opt("latitude") as? Number)?.toDouble()
    val longitude = (params.opt("longitude") as? Number)?.toDouble()
    require(latitude != null && longitude != null) { "invalid latitude or longitude" }
    return LocationCoordinate(latitude, longitude)
}

/** Owns one request per Activity. Losing the Activity invalidates all later provider results. */
internal class LocationPickerHost(private val activity: DiminaPage) {
    private class Request(val completion: (Result<LocationSelection>) -> Unit) {
        var dismiss: Runnable? = null
    }

    private var active: Request? = null
    private var closed = false
    val isOpen get() = active != null

    @MainThread
    fun open(initialLocation: LocationCoordinate?, completion: (Result<LocationSelection>) -> Unit) {
        val unavailableReason = when {
            closed || activity.isFinishing || activity.isDestroyed -> "picker unavailable"
            isOpen || activity.locationViewer.isOpen -> "picker already open"
            else -> null
        }
        if (unavailableReason != null) {
            completion(Result.failure(IllegalStateException(unavailableReason)))
            return
        }
        val provider = MapProviders.locationPicker()
        if (provider == null) {
            completion(Result.failure(IllegalStateException("location picker provider is not configured")))
            return
        }

        val request = Request(completion)
        active = request
        activity.overlayShown(DiminaPage.NativeOverlay.MAP)
        fun finish(result: Result<LocationSelection>) {
            if (active !== request) return
            active = null
            request.completion(result)
        }

        try {
            request.dismiss = if (activity.embedded == null) {
                provider.chooseLocation(activity.hostActivity, initialLocation, ::finish)
            } else {
                provider.chooseLocationEmbedded(EmbeddedMapHost(activity), initialLocation, ::finish)
            }
        } catch (error: Exception) {
            finish(Result.failure(error))
        }
    }

    @MainThread
    fun cancel() {
        val request = active ?: return
        active = null
        try {
            request.dismiss?.run()
        } catch (error: Exception) {
            LogUtils.e("LocationPickerHost", "Failed to dismiss location picker: ${error.message}")
        }
        request.completion(Result.failure(IllegalStateException("cancel")))
    }

    @MainThread
    fun close() {
        closed = true
        cancel()
    }
}
