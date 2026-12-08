package com.didi.dimina.ui.view

import org.json.JSONObject
import java.net.URI

internal object NativeWebViewPolicy {
    const val TYPE = "native/webview"
    private val h5Prefix = Regex("h5", RegexOption.IGNORE_CASE)

    val supportedComponentTypes = setOf(
        "native/video",
        "native/cover-view",
        "native/cover-image",
        TYPE,
    )

    fun isSupportedSource(rawUrl: String): Boolean {
        if (rawUrl.isBlank()) return false
        return try {
            val uri = URI(rawUrl)
            uri.isAbsolute && (uri.scheme.equals("http", true) || uri.scheme.equals("https", true))
        } catch (_: Exception) {
            false
        }
    }

    fun bootstrapScript(bridgeId: String, attributes: JSONObject?): String {
        val metadata = JSONObject().apply {
            put("moduleId", attributes?.optString("moduleId").orEmpty())
            put("attrs", attributes?.optJSONObject("attrs") ?: JSONObject())
            put("parentWebViewId", bridgeId)
        }
        val componentScript = attributes?.optString("javascript").orEmpty()
        return """
            window.DiminaRenderBridge = window.DiminaRenderBridge || {};
            window.DiminaRenderBridge.invoke = function(message) {
                return DiminaEmbeddedWebViewBridge.invoke(JSON.stringify(message));
            };
            window.embed_webviewId = ${JSONObject.quote(bridgeId)};
            window.embed_webview_data = $metadata;
            $componentScript
        """.trimIndent()
    }

    fun mountToken(attributes: JSONObject?): String? =
        (attributes?.opt("nativeMountToken") as? String)?.takeIf { it.isNotEmpty() }

    fun routeEmbeddedMessage(
        message: JSONObject,
        bridgeId: String,
        id: String,
        attributes: JSONObject?,
        nativeMountToken: String? = null,
    ): JSONObject? {
        val body = message.optJSONObject("body") ?: return null
        body.remove("nativeWebViewId")
        body.remove("nativeWebViewMountToken")
        if (message.optString("type") != "h5SdkAction" ||
            h5Prefix.replaceFirst(body.optString("name"), "") != "postMessage"
        ) return message

        val moduleId = attributes?.opt("moduleId") as? String
        val method = attributes?.optJSONObject("attrs")?.opt("message") as? String
        if (message.optString("target") != "service" || bridgeId.isEmpty() || id.isEmpty() ||
            moduleId.isNullOrEmpty()
        ) return null

        body.put("nativeWebViewId", id)
        if (nativeMountToken != null) body.put("nativeWebViewMountToken", nativeMountToken)
        body.put("parentWebViewId", bridgeId)
        body.put("moduleId", moduleId)
        body.put("attrs", JSONObject().apply {
            if (!method.isNullOrEmpty()) put("message", method)
        })
        return message
    }
}
