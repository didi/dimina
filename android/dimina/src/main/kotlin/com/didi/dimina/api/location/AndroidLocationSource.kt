package com.didi.dimina.api.location

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat

internal val foregroundLocationPermissions = arrayOf(
    Manifest.permission.ACCESS_COARSE_LOCATION,
    Manifest.permission.ACCESS_FINE_LOCATION,
)

internal fun Context.hasPreciseLocation() =
    checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

internal fun Context.hasApproximateLocation() =
    checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

/** Uses Android's GPS/network providers directly, so their coordinates are WGS-84. */
internal object AndroidLocationSource {
    @SuppressLint("MissingPermission") // The controller checks the permission before starting each observation.
    fun observe(
        context: Context,
        highAccuracy: Boolean,
        approximateOnly: Boolean,
        onLocation: (Location) -> Unit,
        onError: (String) -> Unit,
    ): Runnable {
        val manager = checkNotNull(context.getSystemService(LocationManager::class.java)) {
            "Location service is unavailable"
        }
        val precise = context.hasPreciseLocation()
        check(!approximateOnly || !precise) { "Android cannot provide approximate-only location with precise permission" }
        val enabled = manager.getProviders(true)
        val providers = if (LocationManager.FUSED_PROVIDER in enabled) {
            listOf(LocationManager.FUSED_PROVIDER)
        } else {
            listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).filter { name ->
                name in enabled && (name != LocationManager.GPS_PROVIDER || precise)
            }
        }
        check(providers.isNotEmpty()) { "Location services are disabled or unavailable" }

        val request = LocationRequestCompat.Builder(1_000L)
            .setQuality(if (highAccuracy && precise) LocationRequestCompat.QUALITY_HIGH_ACCURACY
                else LocationRequestCompat.QUALITY_BALANCED_POWER_ACCURACY)
            .build()
        val executor = ContextCompat.getMainExecutor(context)
        val listener = object : LocationListenerCompat {
            private var available = true

            override fun onLocationChanged(location: Location) = onLocation(location)

            override fun onProviderEnabled(provider: String) { available = true }

            override fun onProviderDisabled(provider: String) {
                if (available && providers.none(manager::isProviderEnabled)) {
                    available = false
                    onError("Location services are disabled")
                }
            }
        }
        try {
            for (provider in providers) LocationManagerCompat.requestLocationUpdates(manager, provider, request, executor, listener)
        } catch (error: Exception) {
            LocationManagerCompat.removeUpdates(manager, listener)
            throw error
        }
        return Runnable { LocationManagerCompat.removeUpdates(manager, listener) }
    }
}
