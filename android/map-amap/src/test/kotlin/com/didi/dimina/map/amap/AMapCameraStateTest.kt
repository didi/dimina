package com.didi.dimina.map.amap

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AMapCameraStateTest {
    private val beijing = AMapCameraState(39.92, 116.46, 10f, 0f, 0f)
    private fun props() = JSONObject("""{"latitude":23.099994,"longitude":113.324520,"scale":16,"rotate":0,"skew":0}""")

    @Test fun initialCenterAndZoomAreNotOverwrittenByDefaultRotation() {
        assertEquals(AMapCameraState(23.099994, 113.324520, 16f, 0f, 0f),
            resolveCameraState(JSONObject(), props(), beijing))
    }

    @Test fun aRotationUpdatePreservesTheUsersCurrentCenterAndZoom() {
        val current = AMapCameraState(30.0, 120.0, 12f, 20f, 0f)
        assertEquals(current.copy(rotate = 90f), resolveCameraState(props(), props().put("rotate", 90), current))
        assertNull(resolveCameraState(props(), props().put("markers", org.json.JSONArray()), current))
    }

    @Test fun changingZoomBoundsHandlesDisjointIntervalsAndRestoresDefaults() {
        var min = 3f
        var max = 8f
        fun bounds(lower: Int, upper: Int) = JSONObject().put("minScale", lower).put("maxScale", upper)
        fun update(previous: JSONObject, next: JSONObject) = applyZoomBounds(previous, next,
            { max }, { min = it.coerceIn(3f, max) }, { max = it.coerceIn(min, 20f) })

        val higher = bounds(12, 16)
        assertTrue(update(bounds(3, 8), higher))
        assertEquals(12f to 16f, min to max)
        val lower = bounds(4, 6)
        assertTrue(update(higher, lower))
        assertEquals(4f to 6f, min to max)
        assertTrue(update(lower, JSONObject()))
        assertEquals(3f to 20f, min to max)
        assertFalse(update(JSONObject(), JSONObject().put("scale", 14)))
    }

    @Test fun gestureCauseSurvivesTouchEndUntilCameraStops() {
        val changes = AMapRegionChanges()
        changes.touchStarted(10f)
        changes.gestureRecognized()
        assertEquals("gesture", changes.change(10f))
        changes.touchEnded()
        assertNull(changes.change(10f))
        assertEquals("drag", changes.end(10f))

        changes.touchStarted(10f)
        changes.gestureRecognized()
        changes.touchEnded()
        assertEquals("gesture", changes.change(11f))
        assertNull(changes.change(10f))
        assertEquals("scale", changes.end(10f))
        assertEquals("update", changes.change(10f))
        assertEquals("update", changes.end(12f))
    }

    @Test fun cameraCommandTakesOverAnOpenRegionAndKeepsTheCurrentTouch() {
        val changes = AMapRegionChanges()
        changes.touchStarted(10f)
        changes.gestureRecognized()
        assertEquals("gesture", changes.change(10f))
        changes.cameraUpdate(10f)
        assertNull(changes.change(11f))
        assertEquals("update", changes.end(11f))

        changes.gestureRecognized()
        assertEquals("gesture", changes.change(11f))
        changes.touchEnded()
        assertEquals("drag", changes.end(11f))
    }

    @Test fun markerRecenteringClearsUnconfirmedTouchMovement() {
        val changes = AMapRegionChanges()
        changes.touchStarted(11f)
        changes.gestureRecognized()
        changes.touchEnded()
        changes.cameraUpdate(11f)
        assertEquals("update", changes.change(11f))
        assertEquals("update", changes.end(12f))
    }

    @Test fun cancelClearsAnUnconfirmedGestureButKeepsAnExistingCameraChange() {
        val changes = AMapRegionChanges()
        changes.touchStarted(11f)
        changes.gestureRecognized()
        changes.touchEnded(cancelled = true)
        assertEquals("update", changes.change(11f))
        assertEquals("update", changes.end(11f))

        changes.touchStarted(11f)
        changes.gestureRecognized()
        assertEquals("gesture", changes.change(12f))
        changes.touchEnded(cancelled = true)
        assertEquals("scale", changes.end(12f))
    }

    @Test fun touchingWithoutAGestureDoesNotMarkCameraUpdatesAsGestures() {
        val changes = AMapRegionChanges()
        changes.touchStarted(10f)
        changes.touchEnded()
        assertEquals("update", changes.change(10f))
        assertEquals("update", changes.end(12f))

        changes.touchStarted(12f)
        changes.gestureRecognized()
        changes.touchEnded()
        changes.touchStarted(12f)
        assertEquals("update", changes.change(12f))
    }

    @Test fun asyncDoubleTapAfterTouchEndRetainsGestureAttribution() {
        val changes = AMapRegionChanges()
        changes.touchStarted(10f)
        changes.touchEnded()
        // AMapGestureListener.onDoubleTap / onFling can arrive after ACTION_UP finishes.
        changes.gestureRecognized()
        assertEquals("gesture", changes.change(11f))
        assertEquals("scale", changes.end(11f))
    }

    @Test fun userGestureInterruptingProgrammaticUpdateReportsGestureOnEnd() {
        val changes = AMapRegionChanges()
        changes.cameraUpdate(10f)
        assertEquals("update", changes.change(10.5f))
        changes.touchStarted(10.5f)
        changes.gestureRecognized()
        assertNull(changes.change(12f))
        changes.touchEnded()
        assertEquals("scale", changes.end(12f))
    }
}
