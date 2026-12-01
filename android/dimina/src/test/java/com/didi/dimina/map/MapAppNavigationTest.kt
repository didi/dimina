package com.didi.dimina.map

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.URI
import java.net.URLDecoder

class MapAppNavigationTest {
    @Test
    fun `vendor routes preserve GCJ coordinates and encode destination and POIs`() {
        val options = destinationOptions("店名 & 楼+1").put("preferApplication", "baidu")
            .put("poiId", JSONObject().put("amap", "amap=42").put("baidu", "baidu&42").put("tencent", "qq+42"))
        val destination = MapAppDestination.parse(options)
        val routes = destination.routes("宿主 + 名称", "com.example.host", " android-test-key ")
            .associateBy(MapAppRoute::application)

        assertEquals("baidu", destination.preferredApplication)
        val amap = routes.getValue("amap")
        assertEquals("com.autonavi.minimap", amap.packageName)
        assertEquals(URI("amapuri://route/plan/"), URI(amap.uri.substringBefore('?')))
        assertEquals(mapOf(
            "sourceApplication" to "宿主 + 名称", "dlat" to "0.0", "dlon" to "116.4", "dname" to "店名 & 楼+1",
            "did" to "amap=42", "dev" to "0", "t" to "0", "m" to "0",
        ), query(amap))

        val baidu = routes.getValue("baidu")
        assertEquals("com.baidu.BaiduMap", baidu.packageName)
        assertEquals(mapOf(
            "origin" to "我的位置", "destination" to "name:店名 & 楼+1|latlng:0.0,116.4", "destination_uid" to "baidu&42",
            "coord_type" to "gcj02", "mode" to "driving", "src" to "andr.com.example.host",
        ), query(baidu))

        val tencent = routes.getValue("tencent")
        assertEquals("com.tencent.map", tencent.packageName)
        assertEquals(mapOf(
            "type" to "drive", "fromcoord" to "CurrentLocation", "to" to "店名 & 楼+1",
            "tocoord" to "0.0,116.4", "touid" to "qq+42", "referer" to "android-test-key",
        ), query(tencent))
    }

    @Test
    fun `unsupported preference is retained without generating a mismatched native route`() {
        val destination = MapAppDestination.parse(destinationOptions("A|B").put("preferApplication", "google"))
        val routes = destination.routes("Host", "com.example.host").associateBy(MapAppRoute::application)

        assertEquals("google", destination.preferredApplication)
        assertEquals(setOf("amap", "baidu"), routes.keys)
        assertEquals("0.0,116.4", query(routes.getValue("baidu")).getValue("destination"))
        assertFalse(query(routes.getValue("baidu")).containsKey("destination_uid"))
    }

    @Test
    fun `tencent is offered only with a configured URI key`() {
        val destination = MapAppDestination.parse(destinationOptions().put("preferApplication", "tencent"))
        val available = destination.routes("Host", "com.example.host", " \n ")
        assertEquals(listOf("amap", "baidu"), available.map(MapAppRoute::application))
        val selected = mutableListOf<String>()
        openAvailableMapRoutes(destination.preferredApplication, available.take(1)) { routes ->
            selected.addAll(routes.map(MapAppRoute::application))
            true
        }
        assertEquals(listOf("amap"), selected)
    }

    @Test
    fun `invalid coordinates names and optional fields fail before navigation`() {
        listOf(
            destinationOptions().put("latitude", "0"),
            destinationOptions().put("longitude", 181),
            destinationOptions(" "),
            destinationOptions().put("preferApplication", "untrusted-app"),
            destinationOptions().put("poiId", "unknown"),
            destinationOptions().put("poiId", JSONObject().put("amap", 123)),
        ).forEach { args ->
            assertThrows(IllegalArgumentException::class.java) { MapAppDestination.parse(args) }
        }
    }

    @Test
    fun `launcher uses the installed preferred app and falls back to the remaining choices`() {
        val routes = MapAppDestination.parse(destinationOptions()).routes("Host", "com.example.host", "android-test-key")
        val launches = mutableListOf<List<String>>()
        openAvailableMapRoutes("tencent", routes) { options ->
            launches.add(options.map(MapAppRoute::application))
            true
        }
        assertEquals(listOf(listOf("tencent")), launches)

        launches.clear()
        openAvailableMapRoutes("tencent", routes) { options ->
            launches.add(options.map(MapAppRoute::application))
            options.size > 1
        }
        assertEquals(listOf(listOf("tencent"), listOf("amap", "baidu")), launches)

        launches.clear()
        openAvailableMapRoutes("google", routes.take(2)) { options ->
            launches.add(options.map(MapAppRoute::application))
            true
        }
        assertEquals(listOf(listOf("amap", "baidu")), launches)
    }

    @Test
    fun `launcher fails when no map app can accept the route`() {
        val map = MapAppDestination.parse(destinationOptions()).routes("Host", "com.example.host").first()
        val noInstalledApps = assertThrows(IllegalStateException::class.java) {
            openAvailableMapRoutes(null, emptyList()) { error("must not launch") }
        }
        assertEquals("No supported map application is installed", noInstalledApps.message)
        val unableToOpen = assertThrows(IllegalStateException::class.java) {
            openAvailableMapRoutes(map.application, listOf(map)) { false }
        }
        assertEquals("No supported map application is available", unableToOpen.message)
    }

    private fun destinationOptions(name: String = "Place"): JSONObject = JSONObject()
        .put("latitude", 0).put("longitude", 116.4).put("destination", name)

    private fun query(route: MapAppRoute): Map<String, String> = URI(route.uri).rawQuery.split('&')
        .associate { entry -> entry.substringBefore('=') to URLDecoder.decode(entry.substringAfter('='), "UTF-8") }
}
