package com.didi.dimina.map

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.annotation.MainThread
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import org.json.JSONObject
import java.net.URLEncoder

internal object MapAppNavigation {
    private const val TENCENT_MAP_URI_KEY = "com.didi.dimina.TENCENT_MAP_URI_KEY"

    @MainThread
    fun open(activity: Activity, args: JSONObject) {
        val destination = MapAppDestination.parse(args)
        val lifecycle = (activity as? LifecycleOwner)?.lifecycle
        check(!activity.isFinishing && !activity.isDestroyed &&
            (lifecycle == null || lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))) {
            "No active page to open a map application"
        }
        val source = activity.applicationInfo.loadLabel(activity.packageManager).toString()
            .ifBlank { activity.packageName }
        val available = destination.routes(source, activity.packageName, activity.tencentUriKey()).filter { route ->
            route.intent().resolveActivity(activity.packageManager) != null
        }
        openAvailableMapRoutes(destination.preferredApplication, available) { routes ->
            val first = routes.first().intent()
            val target = if (routes.size == 1) first else Intent.createChooser(first, null).apply {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, routes.drop(1).map { it.intent() }.toTypedArray())
            }
            try {
                activity.startActivity(target)
                true
            } catch (_: ActivityNotFoundException) {
                false
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun Activity.tencentUriKey(): String? =
        packageManager.getApplicationInfo(packageName, PackageManager.GET_META_DATA)
            .metaData?.getString(TENCENT_MAP_URI_KEY)

    private fun MapAppRoute.intent(): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(packageName)
}

internal data class MapAppRoute(val application: String, val packageName: String, val uri: String)

internal fun openAvailableMapRoutes(
    preferredApplication: String?,
    available: List<MapAppRoute>,
    launch: (List<MapAppRoute>) -> Boolean,
) {
    check(available.isNotEmpty()) { "No supported map application is installed" }
    val preferred = available.firstOrNull { it.application == preferredApplication }
    if (preferred != null && launch(listOf(preferred))) return
    val alternatives = if (preferred == null) available else available - preferred
    check(alternatives.isNotEmpty() && launch(alternatives)) { "No supported map application is available" }
}

internal class MapAppDestination private constructor(
    private val coordinate: LocationCoordinate,
    private val name: String,
    val preferredApplication: String?,
    private val poiIds: Map<String, String>,
) {
    fun routes(source: String, sourcePackage: String, tencentUriKey: String? = null): List<MapAppRoute> {
        val coordinates = "${coordinate.latitude},${coordinate.longitude}"
        // Baidu uses `|` to delimit fields in its destination value.
        val baiduDestination = if ('|' in name) coordinates else "name:$name|latlng:$coordinates"
        return buildList {
            add(MapAppRoute("amap", "com.autonavi.minimap", uri("amapuri://route/plan/",
                "sourceApplication" to source,
                "dlat" to coordinate.latitude.toString(),
                "dlon" to coordinate.longitude.toString(),
                "dname" to name,
                "did" to poiIds["amap"],
                "dev" to "0", // The coordinates are already GCJ-02.
                "t" to "0",
                "m" to "0",
            )))
            add(MapAppRoute("baidu", "com.baidu.BaiduMap", uri("baidumap://map/direction",
                "origin" to "我的位置",
                "destination" to baiduDestination,
                "destination_uid" to poiIds["baidu"],
                "coord_type" to "gcj02",
                "mode" to "driving",
                "src" to "andr.$sourcePackage",
            )))
            val key = tencentUriKey?.trim()
            if (!key.isNullOrEmpty()) {
                add(MapAppRoute("tencent", "com.tencent.map", uri("qqmap://map/routeplan",
                    "type" to "drive",
                    "fromcoord" to "CurrentLocation",
                    "to" to name,
                    "tocoord" to coordinates,
                    "touid" to poiIds["tencent"],
                    "referer" to key,
                )))
            }
        }
    }

    companion object {
        private val applicationNames = setOf("amap", "baidu", "tencent", "apple", "google", "petal")

        fun parse(args: JSONObject): MapAppDestination {
            val latitude = args.opt("latitude") as? Number
            val longitude = args.opt("longitude") as? Number
            require(latitude != null && longitude != null) { "Invalid destination coordinates" }
            val coordinate = LocationCoordinate(latitude.toDouble(), longitude.toDouble())
            val destination = args.opt("destination") as? String
            require(!destination.isNullOrBlank()) { "Invalid destination name" }
            val preferred = args.opt("preferApplication")
            require(preferred == null || (preferred is String && preferred in applicationNames)) {
                "Invalid preferred map application"
            }
            val poi = args.opt("poiId")
            require(poi == null || poi is JSONObject) { "Invalid POI identifiers" }
            val poiIds = poi?.let { values ->
                applicationNames.mapNotNull { name ->
                    val value = values.opt(name) ?: return@mapNotNull null
                    require(value is String) { "Invalid POI identifier" }
                    value.takeIf(String::isNotBlank)?.let { name to it }
                }.toMap()
            }.orEmpty()
            return MapAppDestination(coordinate, destination, preferred, poiIds)
        }

        private fun uri(base: String, vararg params: Pair<String, String?>): String = params.mapNotNull { (key, value) ->
            value?.let { "$key=${URLEncoder.encode(it, Charsets.UTF_8.name()).replace("+", "%20")}" }
        }.joinToString("&", prefix = "$base?")
    }
}
