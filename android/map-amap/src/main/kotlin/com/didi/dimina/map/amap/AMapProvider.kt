package com.didi.dimina.map.amap

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.graphics.Point
import android.view.animation.LinearInterpolator
import com.amap.api.maps.model.Polyline
import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import kotlin.math.hypot
import com.amap.api.maps.AMap
import com.amap.api.maps.CameraUpdate
import com.amap.api.maps.CameraUpdateFactory
import com.amap.api.maps.CoordinateConverter
import com.amap.api.maps.TextureMapView
import com.amap.api.maps.MapsInitializer
import com.amap.api.maps.model.AMapGestureListener
import com.amap.api.maps.model.CameraPosition
import com.amap.api.maps.model.LatLng
import com.amap.api.maps.model.LatLngBounds
import com.amap.api.maps.model.Marker
import com.amap.api.maps.model.MarkerOptions
import com.amap.api.maps.model.PolylineOptions
import com.amap.api.maps.model.PolygonOptions
import com.amap.api.maps.model.CircleOptions
import com.didi.dimina.ui.container.DiminaActivity
import com.amap.api.maps.model.MyLocationStyle
import com.amap.api.location.AMapLocationClient
import com.amap.api.services.core.ServiceSettings
import com.didi.dimina.map.Gcj02LocationProvider
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.EmbeddedMapHost
import com.didi.dimina.map.LocationPickerProvider
import com.didi.dimina.map.LocationSelection
import com.didi.dimina.map.MapEvents
import com.didi.dimina.map.MapInstance
import org.json.JSONArray
import org.json.JSONObject

/** Construct/register on the UI thread. Consent must include AMap's SDK disclosure. */
class AMapProvider(private val apiKey: String, private val hasPrivacyConsent: () -> Boolean) :
    LocationPickerProvider, Gcj02LocationProvider {
    override fun create(activity: Activity, events: MapEvents): MapInstance {
        initializeMap(activity)
        return AMapInstance(activity, events)
    }

    override fun createEmbedded(host: EmbeddedMapHost, events: MapEvents): MapInstance {
        initializeMap(host.activity)
        return AMapInstance(host.activity, events, host)
    }

    override fun chooseLocation(
        activity: Activity,
        initialLocation: LocationCoordinate?,
        completion: (Result<LocationSelection>) -> Unit,
    ): Runnable = openPicker(activity, null, initialLocation, completion)

    override fun chooseLocationEmbedded(
        host: EmbeddedMapHost,
        initialLocation: LocationCoordinate?,
        completion: (Result<LocationSelection>) -> Unit,
    ): Runnable = openPicker(host.activity, host, initialLocation, completion)

    private fun openPicker(
        activity: Activity,
        host: EmbeddedMapHost?,
        initialLocation: LocationCoordinate?,
        completion: (Result<LocationSelection>) -> Unit,
    ): Runnable {
        initializeMap(activity)
        ServiceSettings.updatePrivacyShow(activity, true, true)
        ServiceSettings.updatePrivacyAgree(activity, true)
        ServiceSettings.getInstance().setApiKey(apiKey)
        AMapLocationClient.updatePrivacyShow(activity, true, true)
        AMapLocationClient.updatePrivacyAgree(activity, true)
        AMapLocationClient.setApiKey(apiKey)
        return AMapLocationPicker(activity, initialLocation, completion, host).show()
    }

    override fun createLocationConverter(context: Context): (LocationCoordinate) -> LocationCoordinate {
        initializeMap(context)
        val converter = CoordinateConverter(context).from(CoordinateConverter.CoordType.GPS)
        return { coordinate ->
            check(hasPrivacyConsent()) { "Map privacy authorization denied" }
            val converted = checkNotNull(converter.coord(LatLng(coordinate.latitude, coordinate.longitude)).convert()) {
                "Could not convert location to GCJ-02"
            }
            LocationCoordinate(converted.latitude, converted.longitude)
        }
    }

    private fun initializeMap(context: Context) {
        check(hasPrivacyConsent()) { "Map privacy authorization denied" }
        require(apiKey.isNotBlank()) { "AMap Android key is required" }
        MapsInitializer.updatePrivacyShow(context, true, true)
        MapsInitializer.updatePrivacyAgree(context, true)
        MapsInitializer.setApiKey(apiKey)
    }
}

private class AMapInstance(
    private val activity: Activity,
    private val events: MapEvents,
    private val embeddedHost: EmbeddedMapHost? = null,
) : MapInstance {
    private val regionChanges = AMapRegionChanges()
    // TextureView participates in the host/WebView composition and ancestor clipping.
    private val mapView = object : TextureMapView(activity) {
        private val touchSlop = ViewConfiguration.get(activity).scaledTouchSlop.toFloat()
        private var activePointerId = MotionEvent.INVALID_POINTER_ID
        private var downX = 0f
        private var downY = 0f

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            // AMap's OnMapTouchListener posts only the latest event to its handler.
            // Observe touch boundaries before the SDK handles them.
            val sdkMap = this@AMapInstance.map
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    activePointerId = event.getPointerId(0)
                    downX = event.x
                    downY = event.y
                    regionChanges.touchStarted(sdkMap.cameraPosition?.zoom)
                }
                MotionEvent.ACTION_MOVE -> {
                    val index = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                    val x = event.getX(index)
                    val y = event.getY(index)
                    if (sdkMap.uiSettings.isScrollGesturesEnabled && hypot(x - downX, y - downY) >= touchSlop) {
                        regionChanges.gestureRecognized()
                    }
                }
                MotionEvent.ACTION_POINTER_DOWN -> {
                    val settings = sdkMap.uiSettings
                    if (settings.isZoomGesturesEnabled || settings.isRotateGesturesEnabled || settings.isTiltGesturesEnabled) {
                        regionChanges.gestureRecognized()
                    }
                }
                MotionEvent.ACTION_POINTER_UP -> {
                    val liftedIndex = event.actionIndex
                    if (event.getPointerId(liftedIndex) == activePointerId && event.pointerCount > 1) {
                        val nextIndex = if (liftedIndex == 0) 1 else 0
                        activePointerId = event.getPointerId(nextIndex)
                        downX = event.getX(nextIndex)
                        downY = event.getY(nextIndex)
                    }
                }
            }
            try {
                return super.dispatchTouchEvent(event)
            } finally {
                when (event.actionMasked) {
                    MotionEvent.ACTION_UP -> {
                        activePointerId = MotionEvent.INVALID_POINTER_ID
                        regionChanges.touchEnded()
                    }
                    MotionEvent.ACTION_CANCEL -> {
                        activePointerId = MotionEvent.INVALID_POINTER_ID
                        regionChanges.touchEnded(cancelled = true)
                    }
                }
            }
        }
    }
    private val map: AMap
    private val images: AMapMapImages
    private var previous = JSONObject()
    private val markers = mutableMapOf<Int, Marker>()
    private val anonymousMarkers = mutableListOf<Marker>()
    private var overlays = mutableMapOf<String, List<() -> Unit>>()
    private val arcs = mutableMapOf<Int, Polyline>()
    private val animations = mutableMapOf<Int, ValueAnimator>()
    private var centerOffset = doubleArrayOf(0.5, 0.5)
    private var destroyed = false
    private var resumed = false
    private var wantsLocation = false
    private val pendingLocations = mutableListOf<(LatLng) -> Unit>()
    override val view: View get() = mapView

    init {
        mapView.onCreate(Bundle())
        map = mapView.map
        images = AMapMapImages(activity, map, embeddedHost)
        mapView.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
            val width = right - left
            val height = bottom - top
            if (width <= 0 || height <= 0) return@addOnLayoutChangeListener
            if (width == oldRight - oldLeft && height == oldBottom - oldTop) return@addOnLayoutChangeListener
            markCameraUpdate()
            map.setPointToCenter((width * centerOffset[0]).toInt(), (height * centerOffset[1]).toInt())
        }
        map.myLocationStyle = MyLocationStyle().myLocationType(MyLocationStyle.LOCATION_TYPE_SHOW)
        map.setOnMyLocationChangeListener { location ->
            if (!destroyed && location != null) {
                val callbacks = pendingLocations.toList()
                pendingLocations.clear()
                callbacks.forEach { it(LatLng(location.latitude, location.longitude)) }
                if (!wantsLocation) map.isMyLocationEnabled = false
            }
        }
        map.setOnMapLoadedListener { if (!destroyed) events.ready() }
        map.setOnMapClickListener { events.event("tap", coordinate(it)) }
        map.setOnMarkerClickListener { marker ->
            // The SDK may center the selected marker after the click listener returns.
            markCameraUpdate()
            markerEvent("markertap", marker)
            false
        }
        map.setOnInfoWindowClickListener { marker ->
            markerEvent("callouttap", marker)
        }
        map.setAMapGestureListener(object : AMapGestureListener {
            override fun onDoubleTap(x: Float, y: Float) {
                if (map.uiSettings.isZoomGesturesEnabled) regionChanges.gestureRecognized()
            }
            override fun onSingleTap(x: Float, y: Float) = Unit
            override fun onFling(velocityX: Float, velocityY: Float) {
                if (map.uiSettings.isScrollGesturesEnabled) regionChanges.gestureRecognized()
            }
            override fun onScroll(distanceX: Float, distanceY: Float) {
                if (map.uiSettings.isScrollGesturesEnabled) regionChanges.gestureRecognized()
            }
            override fun onLongPress(x: Float, y: Float) = Unit
            override fun onDown(x: Float, y: Float) = Unit
            override fun onUp(x: Float, y: Float) = Unit
            override fun onMapStable() = Unit
        })
        map.setOnCameraChangeListener(object : AMap.OnCameraChangeListener {
            override fun onCameraChange(position: CameraPosition) {
                regionChanges.change(position.zoom)?.let { region("begin", position, it) }
            }
            override fun onCameraChangeFinish(position: CameraPosition) {
                region("end", position, regionChanges.end(position.zoom))
            }
        })
    }
    private fun region(type: String, position: CameraPosition, cause: String) {
        if (destroyed) return
        events.event("regionchange", JSONObject().put("type", type).put("causedBy", cause)
            .put("centerLocation", coordinate(position.target)).put("scale", position.zoom))
    }
    private fun markCameraUpdate(position: CameraPosition? = map.cameraPosition) {
        regionChanges.cameraUpdate(position?.zoom)
    }
    private fun moveCamera(update: CameraUpdate) {
        markCameraUpdate()
        map.moveCamera(update)
    }

    override fun update(props: JSONObject) {
        check(!destroyed) { "Map destroyed" }
        fun changed(key: String) = props.opt(key)?.toString() != previous.opt(key)?.toString()
        resolveZoomBounds(previous, props)?.let { (min, max) ->
            map.cameraPosition?.let { position ->
                if (position.zoom !in min..max) markCameraUpdate(position)
            }
            applyZoomBounds(previous, props, { map.maxZoomLevel }, map::setMinZoomLevel, map::setMaxZoomLevel)
            map.cameraPosition?.let { position ->
                if (position.zoom !in map.minZoomLevel..map.maxZoomLevel) markCameraUpdate(position)
            }
        }
        map.uiSettings.isScrollGesturesEnabled = props.optBoolean("enableScroll", true)
        map.uiSettings.isZoomGesturesEnabled = props.optBoolean("enableZoom", true)
        map.uiSettings.isRotateGesturesEnabled = props.optBoolean("enableRotate", false)
        map.uiSettings.isTiltGesturesEnabled = props.optBoolean("enableOverlooking", false)
        map.uiSettings.isScaleControlsEnabled = props.optBoolean("showScale", false)
        map.uiSettings.isCompassEnabled = props.optBoolean("showCompass", false)
        map.uiSettings.isZoomControlsEnabled = false
        val currentCamera = map.cameraPosition
        resolveCameraState(previous, props, AMapCameraState(currentCamera.target.latitude,
            currentCamera.target.longitude, currentCamera.zoom, currentCamera.tilt, currentCamera.bearing))?.let { camera ->
            val center = point(JSONObject().put("latitude", camera.latitude).put("longitude", camera.longitude))
            moveCamera(CameraUpdateFactory.newCameraPosition(
                CameraPosition(center, camera.scale, camera.skew, camera.rotate)))
        }
        if (changed("markers")) addMarkers(props.optJSONArray("markers") ?: JSONArray(), true)
        for (kind in listOf("polyline", "polygons", "circles")) {
            if (changed(kind)) replaceGeometry(kind, props.optJSONArray(kind) ?: JSONArray())
        }
        if (changed("includePoints")) props.optJSONArray("includePoints")?.takeIf { it.length() > 0 }?.let { fit(it, JSONArray()) }
        if (changed("showLocation")) {
            wantsLocation = props.optBoolean("showLocation")
            if (wantsLocation) ensureLocationPermission { allowed ->
                if (!destroyed && wantsLocation) {
                    if (allowed) map.isMyLocationEnabled = resumed else events.error("Location permission denied")
                }
            } else map.isMyLocationEnabled = false
        }
        previous = JSONObject(props.toString())
    }
    private fun hasLocationPermission() = listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
        .any { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun ensureLocationPermission(callback: (Boolean) -> Unit) {
        if (hasLocationPermission()) { callback(true); return }
        if (embeddedHost != null) {
            embeddedHost.requestLocationPermission { callback(hasLocationPermission()) }
            return
        }
        val host = activity as? DiminaActivity
        if (host == null) { callback(false); return }
        host.handleAuthorization(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)) {
            callback(hasLocationPermission())
        }
    }

    override fun invoke(command: String, args: JSONObject, result: (Result<JSONObject>) -> Unit) {
        if (command == "addGroundOverlay" || command == "updateGroundOverlay" || command == "removeGroundOverlay" ||
            command == "setLocMarkerIcon") {
            if (destroyed) result(Result.failure(IllegalStateException("Map destroyed")))
            else images.invoke(command, args, result)
            return
        }
        if (command == "translateMarker" || command == "moveAlong") {
            try { check(!destroyed) { "Map destroyed" }; animateMarker(command, args, result) }
            catch (error: Exception) { result(Result.failure(error)) }
            return
        }
        if (command == "moveToLocation" && !args.has("longitude") && !args.has("latitude")) {
            ensureLocationPermission { allowed ->
                if (destroyed) return@ensureLocationPermission
                if (!allowed) { result(Result.failure(IllegalStateException("Location permission denied"))); return@ensureLocationPermission }
                pendingLocations.add { target ->
                    moveCamera(CameraUpdateFactory.changeLatLng(target))
                    result(Result.success(JSONObject()))
                }
                map.isMyLocationEnabled = resumed
            }
            return
        }
        result(runCatching {
            check(!destroyed) { "Map destroyed" }
            when (command) {
                "getCenterLocation" -> coordinate(map.cameraPosition.target)
                "getRotate" -> JSONObject().put("rotate", map.cameraPosition.bearing)
                "getSkew" -> JSONObject().put("skew", map.cameraPosition.tilt)
                "setCenterOffset" -> {
                    val offset = args.getJSONArray("offset")
                    require(offset.length() == 2) { "Offset requires two values" }
                    val values = DoubleArray(2) { offset.getDouble(it) }
                    require(values.all { it.isFinite() && it in 0.25..0.75 }) { "Invalid offset" }
                    centerOffset = values
                    markCameraUpdate()
                    map.setPointToCenter((mapView.width * values[0]).toInt(), (mapView.height * values[1]).toInt()); JSONObject()
                }
                "toScreenLocation" -> {
                    val pixel = map.projection.toScreenLocation(point(args))
                    val viewport = args.getJSONObject("viewport")
                    check(mapView.width > 0 && mapView.height > 0) { "Map has no size" }
                    JSONObject().put("x", pixel.x * viewport.getDouble("width") / mapView.width)
                        .put("y", pixel.y * viewport.getDouble("height") / mapView.height)
                }
                "fromScreenLocation" -> {
                    val viewport = args.getJSONObject("viewport")
                    require(viewport.getDouble("width") > 0 && viewport.getDouble("height") > 0) { "Map has no size" }
                    coordinate(map.projection.fromScreenLocation(Point(
                        (args.getDouble("x") * mapView.width / viewport.getDouble("width")).toInt(),
                        (args.getDouble("y") * mapView.height / viewport.getDouble("height")).toInt())))
                }
                "setBoundary" -> {
                    val bounds = LatLngBounds(point(args.getJSONObject("southwest")), point(args.getJSONObject("northeast")))
                    markCameraUpdate()
                    map.setMapStatusLimits(bounds)
                    JSONObject()
                }
                "addArc" -> {
                    val id = args.getInt("id")
                    val overlay = map.addPolyline(PolylineOptions().addAll(points(args.getJSONArray("arcPoints")))
                        .color(color(args.optString("color", "#000000"))).width((args.optDouble("width", 5.0) * activity.resources.displayMetrics.density).toFloat()))
                    arcs.put(id, overlay)?.remove(); JSONObject()
                }
                "removeArc" -> { arcs.remove(args.getInt("id"))?.remove(); JSONObject() }
                "getScale" -> JSONObject().put("scale", map.cameraPosition.zoom)
                "getRegion" -> map.projection.visibleRegion.latLngBounds.let {
                    JSONObject().put("southwest", coordinate(it.southwest)).put("northeast", coordinate(it.northeast))
                }
                "addMarkers" -> { addMarkers(args.getJSONArray("markers"), args.optBoolean("clear")); JSONObject() }
                "removeMarkers" -> {
                    val ids = args.getJSONArray("markerIds")
                    for (i in 0 until ids.length()) { val id = ids.getInt(i); animations.remove(id)?.cancel(); markers.remove(id)?.remove() }
                    JSONObject()
                }
                "includePoints" -> { fit(args.getJSONArray("points"), args.optJSONArray("padding") ?: JSONArray()); JSONObject() }
                "moveToLocation" -> {
                    val target = if (args.has("longitude") || args.has("latitude")) point(args) else {
                        check(hasLocationPermission()) { "Location permission denied" }
                        val location = map.myLocation ?: error("Location is not ready; enable show-location first")
                        LatLng(location.latitude, location.longitude)
                    }
                    moveCamera(CameraUpdateFactory.changeLatLng(target)); JSONObject()
                }
                else -> error("AMap Android provider does not support $command")
            }
        })
    }
    private fun animateMarker(command: String, args: JSONObject, result: (Result<JSONObject>) -> Unit) {
        val id = args.getInt("markerId")
        val marker = markers[id] ?: error("Marker not found")
        val route = if (command == "translateMarker") listOf(marker.position, point(args.getJSONObject("destination"))) else points(args.getJSONArray("path"))
        val separate = command == "translateMarker" && !args.optBoolean("moveWithRotate") && !args.optBoolean("autoRotate")
        val duration = args.optDouble("duration", 1000.0) * if (separate) 2 else 1
        require(duration.isFinite() && duration >= 0 && duration < Long.MAX_VALUE) { "Invalid duration" }
        val motion = MarkerMotion(route.map { MotionPoint(it.longitude, it.latitude) }, -marker.rotateAngle.toDouble(),
            args.optDouble("rotate", -marker.rotateAngle.toDouble()), args.optBoolean("autoRotate"), separate)
        animations.remove(id)?.cancel()
        var lastDistance = 0.0
        var emittedComplete = false
        val precision = args.optDouble("precision", 0.0)
        fun apply(progress: Double) {
            val sample = motion.sample(progress)
            marker.position = LatLng(sample.point.latitude, sample.point.longitude)
            // AMap Android angles are counter-clockwise; mini-program angles are clockwise.
            marker.rotateAngle = -sample.rotate.toFloat()
            if (precision > 0 && !emittedComplete && (progress == 1.0 || sample.distance - lastDistance >= precision)) {
                emittedComplete = progress == 1.0
                lastDistance = sample.distance
                events.event("interpolatepoint", coordinate(marker.position).put("markerId", id).put("animationStatus", if (progress == 1.0) "complete" else "interpolating"))
            }
        }
        if (duration == 0.0) { apply(1.0); result(Result.success(JSONObject())); return }
        val animator = ValueAnimator.ofFloat(0f, 1f)
        animator.duration = duration.toLong(); animator.interpolator = LinearInterpolator()
        animator.addUpdateListener { apply((it.animatedValue as Float).toDouble()) }
        animator.addListener(object : AnimatorListenerAdapter() {
            private var cancelled = false
            override fun onAnimationCancel(animation: Animator) { cancelled = true }
            override fun onAnimationEnd(animation: Animator) {
                if (animations[id] === animator) animations.remove(id)
                if (cancelled) result(Result.failure(IllegalStateException("Marker animation cancelled")))
                else { apply(1.0); result(Result.success(JSONObject())) }
            }
        })
        animations[id] = animator; apply(0.0); animator.start()
    }
    private fun addMarkers(data: JSONArray, clear: Boolean) {
        val options = mutableMapOf<Int, MarkerOptions>()
        val anonymousOptions = mutableListOf<MarkerOptions>()
        for (i in 0 until data.length()) {
            val item = data.getJSONObject(i)
            val option = MarkerOptions().position(point(item)).title(item.optString("title"))
                .snippet(item.optJSONObject("callout")?.optString("content"))
                .rotateAngle(-item.optDouble("rotate", 0.0).toFloat()).zIndex(item.optDouble("zIndex", 0.0).toFloat())
            if (item.has("id")) {
                val rawId = item.getDouble("id")
                require(rawId.isFinite() && rawId == rawId.toInt().toDouble()) { "Marker id must be an integer" }
                val id = rawId.toInt()
                require(!options.containsKey(id)) { "Duplicate marker id" }
                options[id] = option
            } else {
                anonymousOptions.add(option)
            }
        }
        if (clear) {
            animations.values.toList().forEach { it.cancel() }; animations.clear()
            markers.values.forEach { it.remove() }; markers.clear()
            anonymousMarkers.forEach { it.remove() }; anonymousMarkers.clear()
        }
        options.forEach { (id, option) -> animations.remove(id)?.cancel(); markers.remove(id)?.remove(); markers[id] = map.addMarker(option) }
        anonymousOptions.forEach { anonymousMarkers.add(map.addMarker(it)) }
    }
    private fun markerEvent(type: String, marker: Marker) {
        val id = markers.entries.firstOrNull { it.value == marker }?.key
        if (id != null) events.event(type, JSONObject().put("markerId", id))
        else if (anonymousMarkers.contains(marker)) events.event(type)
    }
    private fun replaceGeometry(kind: String, data: JSONArray) {
        val creates: List<() -> (() -> Unit)> = (0 until data.length()).map { index ->
            val item = data.getJSONObject(index)
            val stroke = color(item.optString("color", item.optString("strokeColor", "#000000")))
            val width = item.optDouble("width", item.optDouble("strokeWidth", 1.0)).toFloat()
            val fill = color(item.optString("fillColor", "#00000000"))
            when (kind) {
                "circles" -> {
                    val center = point(item); val radius = item.getDouble("radius")
                    require(radius.isFinite() && radius >= 0) { "Invalid radius" }
                    val options = CircleOptions().center(center).radius(radius).strokeColor(stroke).strokeWidth(width).fillColor(fill)
                    val create: () -> (() -> Unit) = { map.addCircle(options).let { circle -> { circle.remove() } } }
                    create
                }
                "polyline" -> {
                    val options = PolylineOptions().addAll(points(item.getJSONArray("points"))).color(stroke).width(width).setDottedLine(item.optBoolean("dottedLine"))
                    val create: () -> (() -> Unit) = { map.addPolyline(options).let { line -> { line.remove() } } }
                    create
                }
                else -> {
                    val options = PolygonOptions().addAll(points(item.getJSONArray("points"))).strokeColor(stroke).strokeWidth(width).fillColor(fill)
                    val create: () -> (() -> Unit) = { map.addPolygon(options).let { polygon -> { polygon.remove() } } }
                    create
                }
            }
        }
        overlays.remove(kind)?.forEach { it() }
        overlays[kind] = creates.map { it() }
    }
    private fun fit(data: JSONArray, padding: JSONArray) {
        val points = points(data)
        require(points.isNotEmpty()) { "Points cannot be empty" }
        require(padding.length() == 0 || padding.length() == 4) { "Padding requires four values" }
        val inset = (0 until padding.length()).map { padding.getDouble(it).also { n -> require(n.isFinite() && n >= 0) } }.maxOrNull() ?: 0.0
        val density = activity.resources.displayMetrics.density
        val bounds = LatLngBounds.builder().also { builder -> points.forEach { builder.include(it) } }.build()
        // Android camera API uses a symmetric inset; retain the largest requested edge.
        moveCamera(CameraUpdateFactory.newLatLngBounds(bounds, (inset * density).toInt()))
    }
    override fun resume() {
        if (destroyed) return
        resumed = true
        mapView.onResume()
        if ((wantsLocation || pendingLocations.isNotEmpty()) && hasLocationPermission()) map.isMyLocationEnabled = true
    }
    override fun pause() {
        if (destroyed) return
        resumed = false
        regionChanges.reset()
        animations.values.toList().forEach { it.cancel() }
        map.isMyLocationEnabled = false
        mapView.onPause()
    }
    override fun destroy() {
        if (destroyed) return
        destroyed = true
        regionChanges.reset()
        map.isMyLocationEnabled = false
        images.destroy()
        animations.values.toList().forEach { it.cancel() }
        animations.clear()
        arcs.clear()
        pendingLocations.clear()
        mapView.onPause()
        mapView.onDestroy()
        markers.clear()
        anonymousMarkers.clear()
    }
}
private fun coordinate(point: LatLng) = JSONObject().put("longitude", point.longitude).put("latitude", point.latitude)
private fun point(value: JSONObject): LatLng {
    val longitude = value.getDouble("longitude"); val latitude = value.getDouble("latitude")
    require(longitude.isFinite() && latitude.isFinite() && longitude in -180.0..180.0 && latitude in -90.0..90.0) { "Invalid coordinate" }
    return LatLng(latitude, longitude)
}
private fun points(values: JSONArray) = (0 until values.length()).map { point(values.getJSONObject(it)) }
private fun color(value: String): Int {
    // Mini-program uses #RRGGBBAA; Android uses #AARRGGBB.
    val normalized = if (value.length == 9 && value.startsWith("#")) "#" + value.takeLast(2) + value.substring(1, 7) else value
    return Color.parseColor(normalized)
}
