package com.didi.dimina.map.amap

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.amap.api.location.AMapLocationClient
import com.amap.api.location.AMapLocationClientOption
import com.amap.api.maps.AMap
import com.amap.api.maps.CameraUpdateFactory
import com.amap.api.maps.TextureMapView
import com.amap.api.maps.model.LatLng
import com.amap.api.maps.model.Marker
import com.amap.api.maps.model.MarkerOptions
import com.amap.api.services.core.AMapException
import com.amap.api.services.core.LatLonPoint
import com.amap.api.services.geocoder.GeocodeResult
import com.amap.api.services.geocoder.GeocodeSearch
import com.amap.api.services.geocoder.RegeocodeAddress
import com.amap.api.services.geocoder.RegeocodeQuery
import com.amap.api.services.geocoder.RegeocodeResult
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.EmbeddedMapHost
import com.didi.dimina.map.LocationSelection
import com.didi.dimina.ui.container.DiminaActivity
import kotlin.math.roundToInt

internal class AMapLocationPicker(
    private val activity: Activity,
    private val initialLocation: LocationCoordinate?,
    private val completion: (Result<LocationSelection>) -> Unit,
    private val embeddedHost: EmbeddedMapHost?,
) : DefaultLifecycleObserver {
    private var embeddedContent: LinearLayout? = null
    private val dialog = Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar)
    private val mapView = TextureMapView(dialog.context)
    private val confirmButton = Button(dialog.context).apply { setText(R.string.dimina_picker_confirm) }
    private val locateButton = Button(dialog.context).apply { setText(R.string.dimina_picker_my_location) }
    private val description = TextView(dialog.context).apply {
        setText(R.string.dimina_picker_tap_map)
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
    }
    private val handler = Handler(Looper.getMainLooper())
    private val lifecycle = embeddedHost?.lifecycle ?: (activity as? LifecycleOwner)?.lifecycle
    private val loadTimeout = Runnable { finish(Result.failure(IllegalStateException("map load timed out"))) }
    private lateinit var map: AMap
    private var mapCreated = false
    private var mapReady = false
    private var resumed = false
    private var disposed = false

    private var marker: Marker? = null
    private var selection: LocationSelection? = null
    private var confirming = false
    private var search: GeocodeSearch? = null
    private var searchTimeout: Runnable? = null
    private var locationClient: AMapLocationClient? = null
    private var requestingLocation = false

    fun show(): Runnable {
        try {
            mapView.onCreate(Bundle())
            mapCreated = true
            map = mapView.map
            configureMap()
            configureDialog()
            handler.postDelayed(loadTimeout, MAP_LOAD_TIMEOUT_MS)
            if (embeddedHost == null) {
                dialog.show()
                dialog.window?.setLayout(MATCH_PARENT, MATCH_PARENT)
            }
            if (lifecycle == null) resumeMap() else lifecycle.addObserver(this)
            return Runnable { cancel() }
        } catch (error: Exception) {
            dispose()
            dialog.dismiss()
            throw error
        }
    }

    private fun configureMap() {
        map.uiSettings.isZoomControlsEnabled = false
        map.setOnMapClickListener { select(it) }
        map.setOnPOIClickListener { select(it.coordinate, it.name.orEmpty()) }
        map.setOnMapLoadedListener {
            if (disposed) return@setOnMapLoadedListener
            handler.removeCallbacks(loadTimeout)
            mapReady = true
            updateButtons()
            val initial = initialLocation
            if (initial != null) {
                select(LatLng(initial.latitude, initial.longitude), moveCamera = true)
            } else if (hasLocationPermission()) {
                locate(reportFailure = false)
            }
        }
    }

    private fun configureDialog() {
        val context = dialog.context
        dialog.setTitle(R.string.dimina_picker_title)
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnDismissListener { cancel() }

        val cancelButton = Button(context).apply {
            setText(android.R.string.cancel)
            setOnClickListener { cancel() }
        }
        val buttons = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            addView(cancelButton, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(confirmButton, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        }
        confirmButton.setOnClickListener {
            if (search == null) confirmSelection()
            else {
                confirming = true
                updateButtons()
            }
        }
        locateButton.setOnClickListener { requestLocation() }
        updateButtons()

        val padding = (16 * context.resources.displayMetrics.density).roundToInt()
        val title = TextView(context).apply {
            setText(R.string.dimina_picker_title)
            textSize = 20f
            setPadding(padding, padding, padding, padding)
            ViewCompat.setAccessibilityHeading(this, true)
        }
        val footer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padding, padding / 2, padding, padding / 2)
            addView(description, MATCH_PARENT, WRAP_CONTENT)
            addView(locateButton, MATCH_PARENT, WRAP_CONTENT)
            addView(buttons, MATCH_PARENT, WRAP_CONTENT)
        }
        val content = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(title, MATCH_PARENT, WRAP_CONTENT)
            addView(mapView, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            addView(footer, MATCH_PARENT, WRAP_CONTENT)
        }
        if (embeddedHost != null) {
            embeddedContent = content
            content.isClickable = true
            content.setBackgroundColor(android.graphics.Color.WHITE)
            embeddedHost.container.addView(content, MATCH_PARENT, MATCH_PARENT)
            return
        }
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        dialog.setContentView(content)
    }

    private fun select(point: LatLng, poiName: String = "", moveCamera: Boolean = false) {
        if (disposed || confirming || !mapReady) return
        stopLocation()
        clearSearch()
        val coordinate = LocationCoordinate(point.latitude, point.longitude)
        selection = LocationSelection(coordinate, name = poiName)
        val pin = marker
        if (pin == null) marker = map.addMarker(MarkerOptions().position(point))
        else pin.position = point
        if (moveCamera) map.moveCamera(CameraUpdateFactory.newLatLngZoom(point, INITIAL_ZOOM))
        updateDescription()
        updateButtons()
        reverseGeocode(coordinate)
    }

    private fun reverseGeocode(point: LocationCoordinate) {
        try {
            val geocoder = GeocodeSearch(activity.applicationContext)
            search = geocoder
            val timeout = Runnable { finishSearch(geocoder, null) }
            searchTimeout = timeout
            geocoder.setOnGeocodeSearchListener(object : GeocodeSearch.OnGeocodeSearchListener {
                override fun onGeocodeSearched(result: GeocodeResult?, code: Int) = Unit

                override fun onRegeocodeSearched(result: RegeocodeResult?, code: Int) {
                    val address = result?.regeocodeAddress.takeIf { code == AMapException.CODE_AMAP_SUCCESS }
                    activity.runOnUiThread { finishSearch(geocoder, address) }
                }
            })
            handler.postDelayed(timeout, ADDRESS_TIMEOUT_MS)
            val query = RegeocodeQuery(LatLonPoint(point.latitude, point.longitude), 100f, GeocodeSearch.AMAP)
            query.extensions = GeocodeSearch.EXTENSIONS_ALL
            geocoder.getFromLocationAsyn(query)
        } catch (_: Exception) {
            search?.let { finishSearch(it, null) }
        }
    }

    private fun finishSearch(geocoder: GeocodeSearch, address: RegeocodeAddress?) {
        if (disposed || search !== geocoder) return
        clearSearch()
        if (address != null) {
            selection = selection?.let { selected ->
                val name = selected.name.ifEmpty {
                    address.pois?.minByOrNull { it.distance }?.title.orEmpty().ifEmpty { address.building.orEmpty() }
                }
                selected.copy(name = name, address = address.formatAddress.orEmpty())
            }
            updateDescription()
        }
        if (confirming) confirmSelection()
    }

    private fun clearSearch() {
        searchTimeout?.let(handler::removeCallbacks)
        searchTimeout = null
        search?.setOnGeocodeSearchListener(null)
        search = null
    }

    private fun updateDescription() {
        val selected = selection ?: return
        val details = listOf(selected.name, selected.address).filter(String::isNotBlank).distinct()
        description.text = details.joinToString("\n").ifBlank {
            activity.getString(
                R.string.dimina_picker_coordinates,
                selected.coordinate.latitude,
                selected.coordinate.longitude,
            )
        }
    }

    private fun updateButtons() {
        confirmButton.isEnabled = mapReady && selection != null && !confirming
        locateButton.isEnabled = mapReady && !requestingLocation && locationClient == null && !confirming
    }

    private fun hasLocationPermission() = locationPermissions.any {
        activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
    }

    private fun requestLocation() {
        if (hasLocationPermission()) {
            locate(reportFailure = true)
            return
        }
        val host = activity as? DiminaActivity
        if (host == null && embeddedHost == null) {
            locationUnavailable()
            return
        }
        requestingLocation = true
        updateButtons()
        val onResult: (Boolean) -> Unit = {
            if (!disposed) {
                requestingLocation = false
                updateButtons()
                if (hasLocationPermission()) locate(reportFailure = true)
                else locationUnavailable()
            }
        }
        if (embeddedHost != null) embeddedHost.requestLocationPermission(onResult)
        else host?.handleAuthorization(locationPermissions, onResult)
    }

    private fun locate(reportFailure: Boolean) {
        try {
            val client = AMapLocationClient(activity.applicationContext)
            locationClient = client
            client.setLocationOption(
                AMapLocationClientOption()
                    .setOnceLocation(true)
                    .setNeedAddress(false)
                    .setOffset(true)
                    .setHttpTimeOut(LOCATION_TIMEOUT_MS),
            )
            client.setLocationListener { location ->
                activity.runOnUiThread {
                    if (disposed || locationClient !== client) return@runOnUiThread
                    stopLocation()
                    if (location != null && location.errorCode == 0) {
                        select(LatLng(location.latitude, location.longitude), moveCamera = true)
                    } else if (reportFailure) locationUnavailable()
                    updateButtons()
                }
            }
            updateButtons()
            client.startLocation()
        } catch (_: Exception) {
            stopLocation()
            updateButtons()
            if (reportFailure) locationUnavailable()
        }
    }

    private fun locationUnavailable() {
        Toast.makeText(activity, R.string.dimina_picker_location_unavailable, Toast.LENGTH_SHORT).show()
    }

    private fun stopLocation() {
        val client = locationClient ?: return
        locationClient = null
        client.onDestroy()
    }

    private fun confirmSelection() {
        selection?.let { finish(Result.success(it)) }
    }

    private fun cancel() {
        finish(Result.failure(IllegalStateException("cancel")))
    }

    private fun finish(result: Result<LocationSelection>) {
        if (disposed) return
        dispose()
        dialog.dismiss()
        completion(result)
    }

    private fun dispose() {
        disposed = true
        embeddedContent?.let { (it.parent as? android.view.ViewGroup)?.removeView(it) }
        embeddedContent = null
        lifecycle?.removeObserver(this)
        handler.removeCallbacks(loadTimeout)
        clearSearch()
        stopLocation()
        pauseMap()
        if (mapCreated) mapView.onDestroy()
    }

    private fun resumeMap() {
        if (resumed || disposed) return
        resumed = true
        mapView.onResume()
    }

    private fun pauseMap() {
        if (!resumed) return
        resumed = false
        mapView.onPause()
    }

    override fun onResume(owner: LifecycleOwner) = resumeMap()
    override fun onPause(owner: LifecycleOwner) {
        pauseMap()
        stopLocation()
        updateButtons()
    }
    override fun onDestroy(owner: LifecycleOwner) = cancel()

    private companion object {
        const val INITIAL_ZOOM = 16f
        const val MAP_LOAD_TIMEOUT_MS = 15_000L
        const val ADDRESS_TIMEOUT_MS = 4_000L
        const val LOCATION_TIMEOUT_MS = 8_000L
        val locationPermissions = arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
    }
}
