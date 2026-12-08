package com.didi.dimina.ui.view

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeWebViewPolicyTest {
    @Test
    fun `registers web-view as a native component`() {
        assertTrue(NativeWebViewPolicy.TYPE in NativeWebViewPolicy.supportedComponentTypes)
    }

    @Test
    fun `accepts web sources without allowing executable schemes`() {
        assertTrue(NativeWebViewPolicy.isSupportedSource("https://www.baidu.com/"))
        assertTrue(NativeWebViewPolicy.isSupportedSource("http://localhost:8080/page"))
        assertFalse(NativeWebViewPolicy.isSupportedSource("javascript:alert(1)"))
        assertFalse(NativeWebViewPolicy.isSupportedSource("file:///data/local/tmp/page.html"))
        assertFalse(NativeWebViewPolicy.isSupportedSource(""))
    }

    @Test
    fun `serializes bridge metadata without interpolating executable values`() {
        val script = NativeWebViewPolicy.bootstrapScript(
            bridgeId = "bridge_'quoted'",
            attributes = JSONObject().apply {
                put("moduleId", "module-1")
                put("attrs", JSONObject().apply { put("message", "bindMessage") })
                put("javascript", "window.componentSdkLoaded = true;")
            },
        )

        assertTrue(script.contains("window.embed_webviewId = \"bridge_'quoted'\";"))
        assertTrue(script.contains("\"parentWebViewId\":\"bridge_'quoted'\""))
        assertTrue(script.contains("window.componentSdkLoaded = true;"))
    }

    @Test
    fun `uses native component metadata for postMessage and preserves its params`() {
        val message = sdkAction("h5postMessage")
        val body = message.getJSONObject("body")
        val params = body.getJSONObject("params")
        val attributes = attributes().put("nativeMountToken", "mount-1")
        val mountToken = NativeWebViewPolicy.mountToken(attributes)

        assertSame(message, NativeWebViewPolicy.routeEmbeddedMessage(message, "page-1", "view-1", attributes, mountToken))
        assertEquals("page-1", body.getString("parentWebViewId"))
        assertEquals("view-1", body.getString("nativeWebViewId"))
        assertEquals("mount-1", body.getString("nativeWebViewMountToken"))
        assertEquals("module-1", body.getString("moduleId"))
        assertEquals("onMessage", body.getJSONObject("attrs").getString("message"))
        assertSame(params, body.getJSONObject("params"))
    }

    @Test
    fun `requires a real parent route and module for postMessage`() {
        assertNull(NativeWebViewPolicy.routeEmbeddedMessage(sdkAction("h5postMessage"), "", "view-1", attributes()))
        assertNull(NativeWebViewPolicy.routeEmbeddedMessage(sdkAction("h5postMessage"), "page-1", "view-1", null))
        assertNull(NativeWebViewPolicy.routeEmbeddedMessage(
            sdkAction("h5postMessage").put("target", "container"), "page-1", "view-1", attributes(),
        ))
    }

    @Test
    fun `keeps the post route when the binding is absent from the saved attributes`() {
        val message = sdkAction("h5postMessage")
        val body = message.getJSONObject("body")
        body.remove("parentWebViewId")
        val attributes = JSONObject().put("moduleId", "module-1")

        assertSame(message, NativeWebViewPolicy.routeEmbeddedMessage(message, "page-1", "view-1", attributes))
        assertEquals("page-1", body.getString("parentWebViewId"))
        assertEquals("view-1", body.getString("nativeWebViewId"))
        assertFalse(body.has("nativeWebViewMountToken"))
        assertEquals("module-1", body.getString("moduleId"))
        assertFalse(body.getJSONObject("attrs").has("message"))
    }

    @Test
    fun `passes navigation through without a native WebView identity`() {
        val message = sdkAction("H5navigateTo")
        val body = message.getJSONObject("body")
        val params = body.getJSONObject("params")

        assertSame(message, NativeWebViewPolicy.routeEmbeddedMessage(message, "page-1", "view-1", attributes()))
        assertFalse(body.has("nativeWebViewId"))
        assertFalse(body.has("nativeWebViewMountToken"))
        assertEquals("H5navigateTo", body.getString("name"))
        assertSame(params, body.getJSONObject("params"))
    }

    private fun attributes() = JSONObject()
        .put("moduleId", "module-1")
        .put("attrs", JSONObject().put("message", "onMessage"))

    private fun sdkAction(name: String) = JSONObject()
        .put("type", "h5SdkAction")
        .put("target", "service")
        .put("body", JSONObject()
            .put("name", name)
            .put("parentWebViewId", "page-placeholder")
            .put("nativeWebViewId", "view-placeholder")
            .put("nativeWebViewMountToken", "mount-placeholder")
            .put("moduleId", "module-placeholder")
            .put("attrs", JSONObject().put("message", "onPlaceholder"))
            .put("params", JSONObject().put("data", JSONObject().put("key", "value")).put("success", "callback")))
}
