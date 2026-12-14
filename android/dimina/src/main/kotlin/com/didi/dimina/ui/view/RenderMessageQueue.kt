package com.didi.dimina.ui.view

import com.didi.dimina.common.LogUtils
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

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

/**
 * Both WebViews enter on the UI thread. A guest callback must observe earlier
 * WXML publications and component unmounts, even while a large packet is decoding.
 */
internal class RenderMessageQueue(
    private val invoke: (JSONObject) -> Unit,
    private val publish: (JSONObject, String, String?) -> Unit,
    private val touch: (JSONObject) -> Unit,
    private val resourceLoadId: () -> String?,
    private val background: CoroutineDispatcher = Dispatchers.Default,
    private val main: CoroutineDispatcher = Dispatchers.Main,
) {
    private val inbox = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private val worker = CoroutineScope(background).launch {
        for (dispatch in inbox) {
            try {
                dispatch()
            } catch (error: Exception) {
                ensureActive()
                LogUtils.e("DiminaRenderMessageBridge", "Invalid bridge message: ${error.javaClass.simpleName}")
            }
        }
    }

    fun postRender(data: String) {
        val loadId = resourceLoadId()
        inbox.trySend {
            val packet = decodeRenderMessage(data)
            val toService = packet.method == "publish" && packet.payload.optString("target") == "service"
            withContext(if (toService) background else main) {
                if (loadId != resourceLoadId()) return@withContext
                when (packet.method) {
                    "invoke" -> invoke(packet.payload)
                    "publish" -> publish(packet.payload, packet.json, loadId)
                    "touch" -> touch(packet.payload)
                }
            }
        }
    }

    fun postEmbedded(deliver: () -> Unit) {
        val loadId = resourceLoadId()
        inbox.trySend {
            withContext(main) {
                if (loadId == resourceLoadId()) deliver()
            }
        }
    }

    fun close() {
        inbox.cancel()
        worker.cancel()
    }
}
