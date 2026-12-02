package com.didi.dimina.api.location

import android.app.Activity
import android.content.Context
import com.didi.dimina.map.Gcj02LocationProvider
import com.didi.dimina.map.LocationCoordinate
import com.didi.dimina.map.MapEvents
import com.didi.dimina.map.MapInstance
import com.didi.dimina.map.MapProvider
import com.didi.dimina.map.MapProviders
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class LocationOptionsTest {
    @Test
    fun continuousLocationDefaultsToGcj02OnlyWithAConverter() {
        MapProviders.register("location-options-map-only", MapOnlyProvider)
        assertEquals("wgs84", coordinateType(JSONObject(), continuous = true))
        assertEquals("gcj02", coordinateType(JSONObject().put("type", "gcj02"), continuous = true))

        MapProviders.register("location-options-converter", CoordinateProvider)
        try {
            assertEquals("gcj02", coordinateType(JSONObject(), continuous = true))
            assertEquals("wgs84", coordinateType(JSONObject().put("type", "wgs84"), continuous = true))
            assertEquals("wgs84", coordinateType(JSONObject()))
        } finally {
            MapProviders.select("location-options-map-only")
        }
    }

    private object MapOnlyProvider : MapProvider {
        override fun create(activity: Activity, events: MapEvents): MapInstance =
            error("This test does not open maps")
    }

    private object CoordinateProvider : Gcj02LocationProvider, MapProvider by MapOnlyProvider {
        override fun createLocationConverter(context: Context): (LocationCoordinate) -> LocationCoordinate = { it }
    }
}
