package com.didi.dimina.map.amap

import org.json.JSONObject

internal data class AMapCameraState(
    val latitude: Double, val longitude: Double, val scale: Float, val skew: Float, val rotate: Float,
)

// Camera commands are asynchronous. Merge changed props against one SDK snapshot
// and submit once, so later commands cannot restore a stale center or zoom.
internal fun resolveCameraState(previous: JSONObject, props: JSONObject, current: AMapCameraState): AMapCameraState? {
    fun changed(key: String) = props.opt(key)?.toString() != previous.opt(key)?.toString()
    val centerChanged = changed("latitude") || changed("longitude")
    if (!centerChanged && !changed("scale") && !changed("skew") && !changed("rotate")) return null
    return AMapCameraState(
        if (centerChanged) props.getDouble("latitude") else current.latitude,
        if (centerChanged) props.getDouble("longitude") else current.longitude,
        if (changed("scale")) props.optDouble("scale", 16.0).toFloat() else current.scale,
        if (changed("skew")) props.optDouble("skew", 0.0).toFloat() else current.skew,
        if (changed("rotate")) props.optDouble("rotate", 0.0).toFloat() else current.rotate,
    )
}

internal fun applyZoomBounds(
    previous: JSONObject,
    props: JSONObject,
    currentMax: () -> Float,
    setMin: (Float) -> Unit,
    setMax: (Float) -> Unit,
): Boolean {
    fun bound(key: String, fallback: Float) = props.optDouble(key, fallback.toDouble()).toFloat()
        .takeIf(Float::isFinite) ?: fallback
    if (props.opt("minScale")?.toString() == previous.opt("minScale")?.toString() &&
        props.opt("maxScale")?.toString() == previous.opt("maxScale")?.toString()) return false

    val min = bound("minScale", 3f)
    val max = bound("maxScale", 22f).coerceAtLeast(min)
    // AMap clamps each limit against the other one at setter time.
    if (min > currentMax()) {
        setMax(max)
        setMin(min)
    } else {
        setMin(min)
        setMax(max)
    }
    return true
}

internal class AMapRegionChanges {
    private var touchZoom: Float? = null
    private var pendingGestureZoom: Float? = null
    private var changing = false
    private var gestureZoom: Float? = null
    private var gestureScaled = false

    fun touchStarted(zoom: Float?) {
        touchZoom = zoom
        if (!changing) pendingGestureZoom = null
    }

    fun gestureRecognized() {
        if (pendingGestureZoom == null) pendingGestureZoom = touchZoom
    }

    fun touchEnded(cancelled: Boolean = false) {
        touchZoom = null
        // Keep a camera gesture through the SDK's asynchronous settle callback.
        // A canceled touch with no observed camera movement has no gesture to settle.
        if (cancelled && !changing) pendingGestureZoom = null
    }

    fun cameraUpdate(zoom: Float?) {
        if (touchZoom != null) touchZoom = zoom
        pendingGestureZoom = null
        gestureZoom = null
        gestureScaled = false
    }

    fun change(zoom: Float): String? {
        val beginning = !changing
        if (beginning) {
            changing = true
            gestureZoom = pendingGestureZoom
        }
        gestureZoom?.let { if (it != zoom) gestureScaled = true }
        if (!beginning) return null
        return if (gestureZoom == null) "update" else "gesture"
    }

    fun end(zoom: Float): String {
        val start = if (changing) gestureZoom else pendingGestureZoom
        val cause = if (start == null) "update" else gestureResult(start, zoom)
        changing = false
        gestureZoom = null
        gestureScaled = false
        pendingGestureZoom = null
        // The SDK can finish a camera change while the finger remains down.
        if (touchZoom != null) touchZoom = zoom
        return cause
    }

    fun reset() {
        touchZoom = null
        pendingGestureZoom = null
        changing = false
        gestureZoom = null
        gestureScaled = false
    }

    private fun gestureResult(start: Float, zoom: Float) = if (gestureScaled || start != zoom) "scale" else "drag"
}
