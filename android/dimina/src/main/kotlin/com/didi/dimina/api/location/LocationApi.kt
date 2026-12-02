package com.didi.dimina.api.location

import android.content.Context
import android.location.Location
import android.os.Handler
import android.os.Looper
import androidx.annotation.MainThread
import com.didi.dimina.api.APIResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.core.Bridge
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.MapProviders
import com.didi.dimina.ui.container.DiminaActivity
import org.json.JSONObject

/** App-scoped location subscriptions. State and Android callbacks are serialized on the main thread. */
internal class LocationApi : BaseApiHandler() {
    override val apiNames = setOf(
        "getLocation", "getFuzzyLocation", "startLocationUpdate", "stopLocationUpdate",
        "onLocationChange", "offLocationChange", "onLocationChangeError", "offLocationChangeError",
    )

    private val main = Handler(Looper.getMainLooper())
    private val apps = mutableMapOf<String, AppLocation>()

    override fun handleAction(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        val owner = activity.currentBridgeCallContext
        activity.runOnUiThread {
            val reply = Reply(activity, owner?.bridge ?: activity.getActiveBridge(), apiName, params, responseCallback)
            // redirectTo starts a new resource load on the same Activity and bridge.
            if (owner != null && (owner.resourceLoadId == null || owner.bridge.resourceLoadId != owner.resourceLoadId)) {
                reply.fail("cancel")
                return@runOnUiThread
            }
            if (activity.isFinishing || activity.isDestroyed) {
                reply.fail("no active page")
                return@runOnUiThread
            }
            val app = apps.getOrPut(appId, ::AppLocation)
            val callbackId = params.opt("callbackId") as? String ?: params.opt("success") as? String
            try {
                when (apiName) {
                    "getLocation", "getFuzzyLocation" -> get(activity, app, params, reply, apiName == "getFuzzyLocation")
                    "startLocationUpdate" -> start(activity, app, params, reply)
                    "stopLocationUpdate" -> {
                        stopStream(app)
                        app.stream = null
                        cancelPendingStart(app, "cancel")
                        reply.success()
                    }
                    "onLocationChange", "onLocationChangeError" -> {
                        require(!callbackId.isNullOrBlank()) { "invalid callback" }
                        val listener = Listener(callbackId, responseCallback)
                        if (apiName == "onLocationChange") app.changeListener = listener else app.errorListener = listener
                    }
                    "offLocationChange" -> if (callbackId.isNullOrBlank() || callbackId == app.changeListener?.id) {
                        app.changeListener = null
                    }
                    "offLocationChangeError" -> if (callbackId.isNullOrBlank() || callbackId == app.errorListener?.id) {
                        app.errorListener = null
                    }
                }
            } catch (error: Exception) {
                reply.fail(error.message ?: "location is unavailable")
            }
        }
        return NoneResult()
    }

    @MainThread
    fun setForeground(appId: String, context: Context, foreground: Boolean) {
        val app = apps[appId] ?: return
        if (!foreground) {
            stopStream(app)
            cancelPendingStart(app, "app is in background")
            app.oneShots.toList().forEach { it.fail("app is in background") }
        } else if (app.stream != null && app.observation == null) {
            runCatching { observeStream(context.applicationContext, app) }.onFailure { streamError(app, it.message) }
        }
    }

    @MainThread
    fun releaseActivity(appId: String, activity: DiminaActivity) {
        releaseRequests(appId) { it.activity === activity }
    }

    @MainThread
    fun releaseBridge(appId: String, bridge: Bridge) {
        releaseRequests(appId) { it.bridge === bridge }
    }

    private fun releaseRequests(appId: String, matches: (Reply) -> Boolean) {
        val app = apps[appId] ?: return
        if (app.pendingStart?.let(matches) == true) cancelPendingStart(app, "cancel")
        app.oneShots.filter { matches(it.reply) }.forEach { it.fail("cancel") }
    }

    @MainThread
    fun clearApp(appId: String) {
        val app = apps.remove(appId) ?: return
        app.pendingStart = null
        stopStream(app)
        app.oneShots.toList().forEach(OneShot::dispose)
    }

    @MainThread
    fun clearAll() = apps.keys.toList().forEach(::clearApp)

    private fun get(activity: DiminaActivity, app: AppLocation, params: JSONObject, reply: Reply, fuzzy: Boolean) {
        check(activity.isMiniProgramForeground()) { "app is in background" }
        val type = coordinateType(params)
        val highAccuracy = !fuzzy && params.optBoolean("isHighAccuracy")
        val wantsAltitude = !fuzzy && params.optBoolean("altitude")
        val expire = (params.opt("highAccuracyExpireTime") as? Number)?.toLong()
        val waitForBest = highAccuracy && expire != null && expire >= MIN_HIGH_ACCURACY_MS
        val timeoutMs = if (waitForBest) requireNotNull(expire).coerceAtMost(MAX_LOCATION_TIMEOUT_MS)
            else DEFAULT_LOCATION_TIMEOUT_MS
        val shot = OneShot(app, reply)
        app.oneShots.add(shot)
        requirePermission(activity, fuzzy) { error ->
            if (!shot.active) return@requirePermission
            if (error != null) {
                shot.fail(error)
                return@requirePermission
            }
            if (!activity.isMiniProgramForeground()) {
                shot.fail("app is in background")
                return@requirePermission
            }
            val context = activity.applicationContext
            try {
                val convert = converter(context, type)
                var best: Location? = null
                fun complete(location: Location) {
                    try {
                        check(!fuzzy || !context.hasPreciseLocation()) {
                            "Android cannot provide approximate-only location with precise permission"
                        }
                        val result = locationPayload(location, convert, wantsAltitude, fuzzy)
                        shot.succeed(result)
                    } catch (failure: Exception) {
                        shot.fail(failure.message ?: "location is unavailable")
                    }
                }
                val timeout = Runnable {
                    val candidate = best
                    if (candidate == null) shot.fail("location request timed out") else complete(candidate)
                }
                shot.timeout = timeout
                main.postDelayed(timeout, timeoutMs)
                val cancel = AndroidLocationSource.observe(context, highAccuracy || wantsAltitude, fuzzy, { location ->
                    if (shot.active) {
                        if (waitForBest && context.hasPreciseLocation()) {
                            val previous = best
                            if (previous == null || !previous.hasAccuracy() ||
                                (location.hasAccuracy() && location.accuracy <= previous.accuracy)) best = location
                        } else complete(location)
                    }
                }, shot::fail)
                if (shot.active) shot.cancel = cancel else runCatching(cancel::run)
            } catch (failure: Exception) {
                shot.fail(failure.message ?: "location is unavailable")
            }
        }
    }

    private fun start(activity: DiminaActivity, app: AppLocation, params: JSONObject, reply: Reply) {
        val type = coordinateType(params, continuous = true)
        check(activity.isMiniProgramForeground()) { "app is in background" }
        check(app.pendingStart == null) { "location update is already starting" }
        if (app.stream?.type == type && app.observation != null) {
            reply.success()
            return
        }
        app.pendingStart = reply
        requirePermission(activity, fuzzy = false) { error ->
            if (app.pendingStart !== reply) return@requirePermission
            app.pendingStart = null
            if (error != null || !activity.isMiniProgramForeground()) {
                reply.fail(error ?: "app is in background")
                return@requirePermission
            }
            val context = activity.applicationContext
            try {
                // The host can select a different provider while the system permission sheet is open.
                val streamType = coordinateType(params, continuous = true)
                val newStream = Stream(streamType, converter(context, streamType))
                replaceStream(context, app, newStream)
                reply.success()
            } catch (failure: Exception) {
                reply.fail(failure.message ?: "location is unavailable")
            }
        }
    }

    private fun replaceStream(context: Context, app: AppLocation, newStream: Stream) {
        val oldStream = app.stream
        val oldObservation = app.observation
        app.stream = newStream
        try {
            observeStream(context, app)
        } catch (error: Exception) {
            app.stream = oldStream
            app.observation = oldObservation
            throw error
        }
        oldObservation?.cancel?.let { runCatching(it::run) }
    }

    private fun cancelPendingStart(app: AppLocation, message: String) {
        val pending = app.pendingStart ?: return
        app.pendingStart = null
        pending.fail(message)
    }

    private fun observeStream(context: Context, app: AppLocation) {
        val stream = requireNotNull(app.stream)
        check(context.hasApproximateLocation() || context.hasPreciseLocation()) { "location permission denied" }
        val observation = Observation()
        app.observation = observation
        try {
            observation.cancel = AndroidLocationSource.observe(context, false, false, { location ->
                if (app.observation === observation) {
                    val result = runCatching { locationPayload(location, stream.convert, includeAltitude = true) }
                    result.onSuccess { app.changeListener?.call(it) }
                        .onFailure { streamError(app, it.message) }
                }
            }, { message ->
                if (app.observation === observation) streamError(app, message)
            })
        } catch (error: Exception) {
            app.observation = null
            throw error
        }
    }

    private fun stopStream(app: AppLocation) {
        val previous = app.observation
        app.observation = null
        previous?.cancel?.let { runCatching(it::run) }
    }

    private fun streamError(app: AppLocation, message: String?) = app.errorListener?.call(
        JSONObject().put("errCode", POSITION_UNAVAILABLE)
            .put("errMsg", "onLocationChangeError:fail ${message ?: "location is unavailable"}"),
    )

    private fun requirePermission(activity: DiminaActivity, fuzzy: Boolean, completion: (String?) -> Unit) {
        fun permissionError(): String? = when {
            fuzzy && activity.hasPreciseLocation() -> "Android cannot provide approximate-only location with precise permission"
            activity.hasApproximateLocation() || (!fuzzy && activity.hasPreciseLocation()) -> null
            else -> "location permission denied"
        }
        if (activity.hasPreciseLocation() || activity.hasApproximateLocation()) {
            completion(permissionError())
            return
        }
        try {
            activity.handleAuthorization(if (fuzzy) arrayOf(foregroundLocationPermissions.first()) else foregroundLocationPermissions) {
                completion(permissionError())
            }
        } catch (error: Exception) {
            completion(error.message ?: "location permission is unavailable")
        }
    }

    private fun converter(context: Context, type: String): (LocationCoordinate) -> LocationCoordinate =
        if (type == "gcj02") MapProviders.locationConverter(context) else { coordinate -> coordinate }

    private class AppLocation {
        var pendingStart: Reply? = null
        var stream: Stream? = null
        var observation: Observation? = null
        var changeListener: Listener? = null
        var errorListener: Listener? = null
        val oneShots = mutableSetOf<OneShot>()
    }

    private class Observation(var cancel: Runnable? = null)
    private class Stream(val type: String, val convert: (LocationCoordinate) -> LocationCoordinate)
    private class Listener(val id: String, val deliver: (String) -> Unit) {
        fun call(data: JSONObject) = deliver(ApiUtils.createCallbackResponse(id, data))
    }

    private inner class OneShot(private val app: AppLocation, val reply: Reply) {
        val active get() = this in app.oneShots
        var timeout: Runnable? = null
        var cancel: Runnable? = null

        fun succeed(data: JSONObject) { if (dispose()) reply.success(data) }
        fun fail(message: String) { if (dispose()) reply.fail(message) }

        fun dispose(): Boolean {
            if (!app.oneShots.remove(this)) return false
            timeout?.let(main::removeCallbacks)
            cancel?.let { runCatching(it::run) }
            return true
        }
    }

    private class Reply(
        val activity: DiminaActivity,
        val bridge: Bridge?,
        val name: String,
        val params: JSONObject,
        val deliver: (String) -> Unit,
    ) {
        fun success(data: JSONObject = JSONObject()) {
            data.put("errMsg", "$name:ok")
            ApiUtils.invokeSuccess(params, data, deliver)
            ApiUtils.invokeComplete(params, deliver, data)
        }

        fun fail(message: String) {
            val data = JSONObject().put("errMsg", "$name:fail $message")
            ApiUtils.invokeFail(params, data, deliver)
            ApiUtils.invokeComplete(params, deliver, data)
        }
    }

    private companion object {
        const val DEFAULT_LOCATION_TIMEOUT_MS = 15_000L
        const val MIN_HIGH_ACCURACY_MS = 3_000L
        const val MAX_LOCATION_TIMEOUT_MS = 60_000L
        const val POSITION_UNAVAILABLE = 2
    }
}

internal fun coordinateType(params: JSONObject, continuous: Boolean = false): String {
    if (!params.has("type")) {
        return if (continuous && MapProviders.hasLocationConverter()) "gcj02" else "wgs84"
    }
    val type = params.opt("type") as? String
    require(type == "wgs84" || type == "gcj02") { "invalid location type" }
    return type
}

private fun locationPayload(
    location: Location,
    convert: (LocationCoordinate) -> LocationCoordinate,
    includeAltitude: Boolean,
    fuzzy: Boolean = false,
): JSONObject {
    val coordinate = convert(LocationCoordinate(location.latitude, location.longitude))
    return JSONObject().put("latitude", coordinate.latitude).put("longitude", coordinate.longitude).apply {
        if (!fuzzy) {
            val accuracy = location.accuracy.toDouble().takeIf { location.hasAccuracy() && it.isFinite() } ?: 0.0
            put("accuracy", accuracy)
            put("horizontalAccuracy", accuracy)
            put("verticalAccuracy", 0)
            put("speed", location.speed.toDouble().takeIf { location.hasSpeed() && it.isFinite() } ?: -1.0)
            if (includeAltitude) put("altitude", location.altitude.takeIf { location.hasAltitude() && it.isFinite() } ?: 0.0)
        }
    }
}
