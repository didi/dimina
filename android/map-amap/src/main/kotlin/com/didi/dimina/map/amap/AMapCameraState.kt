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

internal fun resolveZoomBounds(previous: JSONObject, props: JSONObject): Pair<Float, Float>? {
    fun bound(key: String, fallback: Float) = props.optDouble(key, fallback.toDouble()).toFloat()
        .takeIf(Float::isFinite) ?: fallback
    if (props.opt("minScale")?.toString() == previous.opt("minScale")?.toString() &&
        props.opt("maxScale")?.toString() == previous.opt("maxScale")?.toString()) return null

    val min = bound("minScale", 3f)
    val max = bound("maxScale", 22f).coerceAtLeast(min)
    return min to max
}

internal fun applyZoomBounds(
    previous: JSONObject,
    props: JSONObject,
    currentMax: () -> Float,
    setMin: (Float) -> Unit,
    setMax: (Float) -> Unit,
): Boolean {
    val (min, max) = resolveZoomBounds(previous, props) ?: return false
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
    private var touchActive = false
    private var lastTouchZoom: Float? = null
    private var pendingGestureZoom: Float? = null
    private var changing = false
    private var gestureZoom: Float? = null
    private var gestureScaled = false

    @Synchronized fun touchStarted(zoom: Float?) {
        touchActive = true
        lastTouchZoom = zoom
        if (!changing) pendingGestureZoom = null
    }

    @Synchronized fun gestureRecognized() {
        if (pendingGestureZoom == null) pendingGestureZoom = lastTouchZoom
    }

    @Synchronized fun touchEnded(cancelled: Boolean = false) {
        touchActive = false
        // Keep lastTouchZoom for asynchronous AMapGestureListener callbacks (e.g. onDoubleTap/onFling)
        // that arrive on GLThread right after ACTION_UP, and keep a recognized gesture until settle.
        if (cancelled && !changing) {
            pendingGestureZoom = null
            lastTouchZoom = null
        }
    }

    @Synchronized fun cameraUpdate(zoom: Float?) {
        lastTouchZoom = if (touchActive) zoom else null
        pendingGestureZoom = null
        gestureZoom = null
        gestureScaled = false
    }

    @Synchronized fun change(zoom: Float): String? {
        val beginning = !changing
        if (beginning) {
            changing = true
            gestureZoom = pendingGestureZoom
        } else if (gestureZoom == null && pendingGestureZoom != null) {
            // A user gesture interrupted an in-flight programmatic camera update.
            gestureZoom = pendingGestureZoom
        }
        gestureZoom?.let { if (it != zoom) gestureScaled = true }
        if (!beginning) return null
        return if (gestureZoom == null) "update" else "gesture"
    }

    @Synchronized fun end(zoom: Float): String {
        val start = if (changing) gestureZoom else pendingGestureZoom
        val cause = if (start == null) "update" else gestureResult(start, zoom)
        changing = false
        gestureZoom = null
        gestureScaled = false
        pendingGestureZoom = null
        // The SDK can finish a camera change while the finger remains down.
        lastTouchZoom = if (touchActive) zoom else null
        return cause
    }

    @Synchronized fun reset() {
        touchActive = false
        lastTouchZoom = null
        pendingGestureZoom = null
        changing = false
        gestureZoom = null
        gestureScaled = false
    }

    private fun gestureResult(start: Float, zoom: Float) = if (gestureScaled || start != zoom) "scale" else "drag"
}
