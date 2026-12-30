package com.didi.dimina.map.amap

import android.app.Activity
import com.amap.api.maps.AMap
import com.amap.api.maps.model.BitmapDescriptor
import com.amap.api.maps.model.BitmapDescriptorFactory
import com.amap.api.maps.model.GroundOverlay
import com.amap.api.maps.model.GroundOverlayOptions
import com.amap.api.maps.model.LatLng
import com.amap.api.maps.model.LatLngBounds
import com.amap.api.maps.model.MyLocationStyle
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.EmbeddedMapHost
import com.didi.dimina.ui.container.DiminaActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Owns loaded images and their jobs for one map. All vendor mutations run on the main thread. */
internal class AMapMapImages(
    private val activity: Activity,
    private val map: AMap,
    private val embeddedHost: EmbeddedMapHost?,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val overlays = mutableMapOf<Long, Entry>()
    private val pending = mutableMapOf<Long, Pending>()
    private var locationIcon: BitmapDescriptor? = null
    private var pendingIcon: Pending? = null

    fun invoke(command: String, args: JSONObject, complete: (Result<JSONObject>) -> Unit) {
        if (command == "setLocMarkerIcon") {
            setLocationMarkerIcon(args, complete)
            return
        }
        val id = runCatching { groundOverlayId(args) }.getOrElse { return complete(Result.failure(it)) }
        if (command == "removeGroundOverlay") {
            complete(runCatching { remove(id); JSONObject() })
            return
        }
        val old = overlays[id]
        val next = runCatching {
            check(id !in pending) { "ground overlay is already loading" }
            if (command == "addGroundOverlay") require(old == null) { "ground overlay already exists" }
            else requireNotNull(old) { "ground overlay not found" }
            GroundOverlayState.parse(args, old?.state)
        }.getOrElse { return complete(Result.failure(it)) }
        if (old != null && old.state.src == next.src) {
            complete(runCatching {
                update(old.overlay, next)
                overlays[id] = old.copy(state = next)
                JSONObject()
            })
            return
        }
        val request = Pending(complete)
        request.job = scope.launch(start = CoroutineStart.LAZY) {
            val result = runCatching {
                val image = loadDescriptor(next.src)
                try {
                    check(pending[id] === request) { "ground overlay load was cancelled" }
                    val overlay = checkNotNull(map.addGroundOverlay(GroundOverlayOptions()
                        .image(image).positionFromBounds(next.bounds).zIndex(next.zIndex)
                        .visible(next.visible).transparency(next.transparency))) { "could not add ground overlay" }
                    overlays[id] = Entry(overlay, image, next)
                } catch (error: Exception) {
                    image.recycle()
                    throw error
                }
                old?.let { runCatching(it::dispose) }
                JSONObject()
            }
            if (pending[id] === request) {
                pending.remove(id)
                request.complete(result)
            }
        }
        pending[id] = request
        request.job.start()
    }

    fun destroy() {
        (pending.keys + overlays.keys).forEach { runCatching { remove(it) } }
        val iconRequest = pendingIcon
        pendingIcon = null
        iconRequest?.job?.cancel()
        scope.cancel()
        locationIcon?.recycle()
        locationIcon = null
        iconRequest?.complete?.invoke(Result.failure(IllegalStateException("map was destroyed")))
    }

    private fun setLocationMarkerIcon(args: JSONObject, complete: (Result<JSONObject>) -> Unit) {
        val path = runCatching {
            check(pendingIcon == null) { "location icon is already loading" }
            if (args.has("iconPath")) requireNotNull(args.opt("iconPath") as? String) { "invalid location icon" } else ""
        }.getOrElse { return complete(Result.failure(it)) }
        if (path.isEmpty()) {
            complete(runCatching { applyLocationIcon(null); JSONObject() })
            return
        }
        val request = Pending(complete)
        request.job = scope.launch(start = CoroutineStart.LAZY) {
            val result = runCatching {
                val icon = loadDescriptor(path)
                try {
                    check(pendingIcon === request) { "location icon load was cancelled" }
                    applyLocationIcon(icon)
                } catch (error: Exception) {
                    icon.recycle()
                    throw error
                }
                JSONObject()
            }
            if (pendingIcon === request) {
                pendingIcon = null
                request.complete(result)
            }
        }
        pendingIcon = request
        request.job.start()
    }

    private fun applyLocationIcon(icon: BitmapDescriptor?) {
        val style = MyLocationStyle().myLocationType(MyLocationStyle.LOCATION_TYPE_SHOW)
        if (icon != null) style.myLocationIcon(icon)
        map.myLocationStyle = style
        val previous = locationIcon
        locationIcon = icon
        previous?.recycle()
    }

    private suspend fun loadDescriptor(source: String): BitmapDescriptor {
        val bitmap = embeddedHost?.loadMapOverlayImage(source)
            ?: (activity as? DiminaActivity)?.loadMapOverlayImage(source)
            ?: error("map images require a mini program page")
        try {
            return checkNotNull(BitmapDescriptorFactory.fromBitmap(bitmap)) { "could not create map image" }
        } finally {
            bitmap.recycle() // The pinned AMap SDK copies the input bitmap into its descriptor.
        }
    }

    private fun remove(id: Long) {
        val request = pending.remove(id)
        request?.job?.cancel()
        try {
            overlays.remove(id)?.dispose()
        } finally {
            request?.complete?.invoke(Result.failure(IllegalStateException("ground overlay load was cancelled")))
        }
    }

    private fun update(overlay: GroundOverlay, state: GroundOverlayState) {
        overlay.setPositionFromBounds(state.bounds)
        overlay.transparency = state.transparency
        overlay.isVisible = state.visible
        overlay.zIndex = state.zIndex
    }

    private data class Entry(val overlay: GroundOverlay, val image: BitmapDescriptor, val state: GroundOverlayState) {
        fun dispose() {
            try { overlay.remove() } finally { image.recycle() }
        }
    }
    private class Pending(val complete: (Result<JSONObject>) -> Unit) {
        lateinit var job: Job
    }
}

internal fun groundOverlayId(args: JSONObject): Long {
    val raw = (args.opt("id") as? Number)?.toDouble()
    require(raw != null && raw in -9_007_199_254_740_991.0..9_007_199_254_740_991.0 && raw == raw.toLong().toDouble()) {
        "ground overlay id must be an integer"
    }
    return raw.toLong()
}

private data class GroundOverlayState(val src: String, val bounds: LatLngBounds, val opacity: Float, val visible: Boolean, val zIndex: Float) {
    val transparency get() = 1f - opacity

    companion object {
        fun parse(args: JSONObject, old: GroundOverlayState?): GroundOverlayState {
            val src = if (args.has("src")) args.opt("src") as? String else old?.src
            require(!src.isNullOrBlank()) { "ground overlay image source is required" }
            val bounds = if (args.has("bounds")) {
                val value = args.getJSONObject("bounds")
                val southwest = point(value.getJSONObject("southwest"))
                val northeast = point(value.getJSONObject("northeast"))
                require(southwest.latitude < northeast.latitude && southwest.longitude < northeast.longitude) { "invalid overlay bounds" }
                LatLngBounds(southwest, northeast)
            } else requireNotNull(old?.bounds) { "ground overlay bounds are required" }
            val opacity = args.number("opacity", old?.opacity ?: 1f)
            require(opacity in 0f..1f) { "invalid overlay opacity" }
            val visible = if (args.has("visible")) args.opt("visible") as? Boolean
                ?: error("invalid overlay visibility") else old?.visible ?: true
            val zIndex = args.number("zIndex", old?.zIndex ?: 0f)
            return GroundOverlayState(src, bounds, opacity, visible, zIndex)
        }

        private fun JSONObject.number(key: String, defaultValue: Float): Float {
            if (!has(key)) return defaultValue
            val value = (opt(key) as? Number)?.toFloat()
            require(value != null && value.isFinite()) { "invalid overlay $key" }
            return value
        }

        private fun point(value: JSONObject): LatLng {
            val coordinate = LocationCoordinate(value.getDouble("latitude"), value.getDouble("longitude"))
            return LatLng(coordinate.latitude, coordinate.longitude)
        }
    }
}
