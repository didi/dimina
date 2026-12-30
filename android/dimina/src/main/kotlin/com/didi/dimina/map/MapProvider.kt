package com.didi.dimina.map

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import androidx.annotation.MainThread
import androidx.lifecycle.LifecycleOwner
import com.didi.dimina.ui.container.DiminaPage
import org.json.JSONObject

/** Page-scoped capabilities for providers in an ordinary host Activity. */
class EmbeddedMapHost internal constructor(private val page: DiminaPage) : LifecycleOwner by page {
    val activity: Activity get() = page.hostActivity
    val container: ViewGroup get() = checkNotNull(page.embedded?.surfaceFor(page)) { "Map page closed" }

    @MainThread
    fun requestLocationPermission(callback: (Boolean) -> Unit) {
        if (page.isFinishing || page.isDestroyed) return callback(false)
        page.handleAuthorization(arrayOf(
            android.Manifest.permission.ACCESS_COARSE_LOCATION,
            android.Manifest.permission.ACCESS_FINE_LOCATION,
        ), callback)
    }

    suspend fun loadMapOverlayImage(source: String): Bitmap = page.loadMapOverlayImage(source)
}

/** Vendor-independent native map contract. All methods and callbacks run on the UI thread. */
interface MapProvider {
    fun create(activity: Activity, events: MapEvents): MapInstance
    fun createEmbedded(host: EmbeddedMapHost, events: MapEvents): MapInstance = create(host.activity, events)
}

data class LocationCoordinate(val latitude: Double, val longitude: Double) {
    init {
        require(latitude in -90.0..90.0 && longitude in -180.0..180.0) { "invalid latitude or longitude" }
    }
}

data class LocationSelection(
    val coordinate: LocationCoordinate,
    val name: String = "",
    val address: String = "",
)

/** Optional GCJ-02 location picker for the selected native map provider. */
interface LocationPickerProvider : MapProvider {
    /** Opens the picker and returns a handle that dismisses it. Call and complete on the UI thread. */
    fun chooseLocation(
        activity: Activity,
        initialLocation: LocationCoordinate?,
        completion: (Result<LocationSelection>) -> Unit,
    ): Runnable

    fun chooseLocationEmbedded(
        host: EmbeddedMapHost,
        initialLocation: LocationCoordinate?,
        completion: (Result<LocationSelection>) -> Unit,
    ): Runnable = chooseLocation(host.activity, initialLocation, completion)
}

/** Optional conversion of system WGS-84 coordinates to the provider's GCJ-02 map coordinates. */
interface Gcj02LocationProvider : MapProvider {
    fun createLocationConverter(context: Context): (LocationCoordinate) -> LocationCoordinate
}

interface MapEvents {
    fun ready()
    fun event(name: String, detail: JSONObject = JSONObject())
    fun error(message: String)
}
interface MapInstance {
    val view: View
    fun update(props: JSONObject)
    fun invoke(command: String, args: JSONObject, result: (Result<JSONObject>) -> Unit)
    fun resume()
    fun pause()
    fun destroy()
}

/** Host-selected providers; registry never imports a vendor SDK or receives a key from JS. */
object MapProviders {
    private val providers = mutableMapOf<String, MapProvider>()
    private var selected: String? = null
    @Volatile
    private var activeProvider: MapProvider? = null

    @MainThread
    fun register(name: String, provider: MapProvider, select: Boolean = true) {
        require(name.isNotBlank())
        providers[name] = provider
        if (select || selected == name) select(name)
    }

    @MainThread
    fun select(name: String) {
        activeProvider = requireNotNull(providers[name]) { "Map provider is not registered: $name" }
        selected = name
    }

    @MainThread
    fun create(activity: Activity, events: MapEvents): MapInstance =
        (activeProvider ?: error("Native map provider is not configured")).create(activity, events)

    @MainThread
    internal fun create(page: DiminaPage, events: MapEvents): MapInstance {
        if (page.embedded == null) return create(page.hostActivity, events)
        return (activeProvider ?: error("Native map provider is not configured"))
            .createEmbedded(EmbeddedMapHost(page), events)
    }

    internal fun locationPicker(): LocationPickerProvider? = activeProvider as? LocationPickerProvider

    internal fun isConfigured(): Boolean = activeProvider != null

    internal fun hasLocationConverter(): Boolean = activeProvider is Gcj02LocationProvider

    internal fun locationConverter(context: Context): (LocationCoordinate) -> LocationCoordinate =
        (activeProvider as? Gcj02LocationProvider)?.createLocationConverter(context)
            ?: error("GCJ-02 location provider is not configured")
}
