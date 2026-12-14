package com.didi.dimina.ui.view

import android.webkit.WebView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.didi.dimina.common.LogUtils
import com.didi.dimina.common.PathUtils
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URI

internal fun supportsIsolatedRenderBridge(): Boolean =
    WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

internal fun isTrustedRenderBridgeSource(origin: String, isMainFrame: Boolean): Boolean = try {
    val uri = URI(origin)
    isMainFrame && uri.scheme == "https" && uri.host == PathUtils.WEBVIEW_ASSET_DOMAIN &&
        (uri.port == -1 || uri.port == 443)
} catch (_: Exception) { false }

private class RenderMessage(val method: String, val json: String) {
    val payload = JSONObject(json)
}

private fun decodeRenderMessage(data: String): RenderMessage {
    // The document script prefixes the existing JSON with a method line. Also
    // accept the previous envelope for callers using the transport directly.
    if (data.firstOrNull { !it.isWhitespace() } == '{') {
        val envelope = JSONObject(data)
        return RenderMessage(envelope.getString("method"), envelope.getString("message"))
    }
    val separator = data.indexOf('\n')
    require(separator > 0)
    return RenderMessage(data.substring(0, separator), data.substring(separator + 1))
}

/** A native interface scoped to the trusted main frame, unavailable to H5 children. */
internal fun installIsolatedRenderBridge(
    view: WebView,
    invoke: (JSONObject) -> Unit,
    publish: (JSONObject, String, String?) -> Unit,
    touch: (JSONObject) -> Unit,
    resourceLoadId: () -> String? = { null },
): () -> Unit {
    val name = "DiminaRenderMessageBridge"
    val origins = setOf("https://${PathUtils.WEBVIEW_ASSET_DOMAIN}")
    // One consumer per WebView keeps publications, API calls and touches in
    // order. Service publications can stay on the worker all the way to JsCore.
    val inbox = Channel<Pair<String, String?>>(Channel.UNLIMITED)
    val worker = CoroutineScope(Dispatchers.Default).launch {
        for ((data, loadId) in inbox) {
            try {
                val packet = decodeRenderMessage(data)
                val toService = packet.method == "publish" && packet.payload.optString("target") == "service"
                withContext(if (toService) Dispatchers.Default else Dispatchers.Main) {
                    // redirectTo can reuse the bridge while decoding is in flight.
                    if (loadId != resourceLoadId()) return@withContext
                    when (packet.method) {
                        "invoke" -> invoke(packet.payload)
                        "publish" -> publish(packet.payload, packet.json, loadId)
                        "touch" -> touch(packet.payload)
                    }
                }
            } catch (error: Exception) {
                ensureActive()
                LogUtils.e(name, "Invalid render bridge message: ${error.javaClass.simpleName}")
            }
        }
    }
    WebViewCompat.addWebMessageListener(view, name, origins) { _, message, origin, mainFrame, _ ->
        if (message.type != WebMessageCompat.TYPE_STRING || !isTrustedRenderBridgeSource(origin.toString(), mainFrame)) {
            return@addWebMessageListener
        }
        val data = message.data ?: return@addWebMessageListener
        inbox.trySend(data to resourceLoadId())
    }
    val script = WebViewCompat.addDocumentStartJavaScript(view, """
        (function () {
            if (window !== window.top) return;
            var transport = window.$name;
            function send(method, message) {
                transport.postMessage(method + '\n' + (typeof message === 'string' ? message : JSON.stringify(message)));
            }
            window.DiminaRenderBridge = {
                invoke:function(message){send('invoke',message)},
                publish:function(message){send('publish',message)},
                supportsEmbeddedWebView:function(){return true},
                localMediaUrl:'$LOCAL_MEDIA_URL'
            };
            window.DiminaNativeComponentBridge = {dispatchTouch:function(message){send('touch',message)}};
        })();
    """.trimIndent(), origins)
    var disposed = false
    return {
        if (!disposed) {
            disposed = true
            inbox.cancel()
            worker.cancel()
            script.remove()
            WebViewCompat.removeWebMessageListener(view, name)
        }
    }
}
