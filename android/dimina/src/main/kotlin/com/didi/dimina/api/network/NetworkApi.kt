package com.didi.dimina.api.network

import android.webkit.MimeTypeMap
import com.didi.dimina.api.APIResult
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.common.PathUtils
import com.didi.dimina.ui.container.DiminaActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSink
import okio.ForwardingSink
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Network API implementation
 * Author: Doslin
 *
 * Handles network operations like HTTP requests, file downloads, and uploads
 */
class NetworkApi : BaseApiHandler() {
    companion object {
        private const val REQUEST = "request"
        private const val DOWNLOAD_FILE = "downloadFile"
        private const val UPLOAD = "uploadFile"
        private const val ABORT_UPLOAD = "uploadFileTaskAbort"
        private const val ABORT_NETWORK_TASK = "abortNetworkTask"
        private const val TASK_ID = "__diminaTaskId"

        /** Only app-owned HTTP calls can run without a loaded page. */
        internal fun canInvokeDuringReload(body: JSONObject): Boolean {
            if (body.optBoolean("extBridge")) return false
            val params = body.optJSONObject("params")
            return when (body.optString("name")) {
                // Legacy extBridge sends {module, data} without an explicit marker.
                // A normal request can also have a module option, but its URL is top-level.
                REQUEST -> {
                    val legacyExtension = !body.has("extBridge") && params?.has("module") == true &&
                        params.has("data") && !params.has("url") && !params.has(TASK_ID)
                    !legacyExtension
                }
                ABORT_NETWORK_TASK -> !params?.optString(TASK_ID).isNullOrEmpty()
                else -> false
            }
        }

        // 单例 OkHttpClient
        private val client: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(60_000, TimeUnit.MILLISECONDS) // 默认超时时间
                .readTimeout(60_000, TimeUnit.MILLISECONDS)
                .writeTimeout(60_000, TimeUnit.MILLISECONDS)
                .build()
        }

        internal fun parseResponseData(
            bodyString: String,
            dataType: String,
            responseType: String,
        ): Any {
            if (responseType.equals("arraybuffer", ignoreCase = true)) {
                return JSONObject().put("__diminaArrayBufferBase64",
                    java.util.Base64.getEncoder().encodeToString(bodyString.toByteArray(Charsets.UTF_8)))
            }

            val shouldParseJson = dataType.equals("json", ignoreCase = true) ||
                    responseType.equals("json", ignoreCase = true)
            if (!shouldParseJson || bodyString.isEmpty()) {
                return bodyString
            }

            return try {
                when (val value = JSONTokener(bodyString).nextValue()) {
                    is JSONObject -> value
                    is JSONArray -> value
                    else -> value
                }
            } catch (_: Exception) {
                bodyString
            }
        }


        internal fun buildHttpRequest(params: JSONObject): Request {
            val method = params.optString("method", "GET").uppercase()
            val header = params.optJSONObject("header")
            val builder = Request.Builder().url(params.optString("url"))
            var contentType = "application/json; charset=utf-8"
            header?.keys()?.forEach { key ->
                val value = header.optString(key)
                builder.addHeader(key, value)
                if (key.equals("content-type", true)) contentType = value
            }
            val data = params.opt("data")
            val encoded = (data as? JSONObject)?.optString("__diminaArrayBufferBase64")
            val body = if (encoded != null && data.has("__diminaArrayBufferBase64")) {
                java.util.Base64.getDecoder().decode(encoded).toRequestBody(contentType.toMediaTypeOrNull())
            } else {
                params.optString("data", "").toRequestBody(contentType.toMediaTypeOrNull())
            }
            when (method) {
                "GET", "HEAD" -> builder.method(method, null)
                "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE" ->
                    builder.method(method, if (params.has("data") || method in setOf("POST", "PUT", "PATCH")) body else null)
                else -> throw IllegalArgumentException("unsupported method $method")
            }
            return builder.build()
        }

        private fun clientFor(params: JSONObject): OkHttpClient {
            val timeout = params.optLong("timeout", 60_000).takeIf { it > 0 } ?: 60_000
            return if (timeout == 60_000L) client else client.newBuilder()
                .connectTimeout(timeout, TimeUnit.MILLISECONDS)
                .readTimeout(timeout, TimeUnit.MILLISECONDS)
                .writeTimeout(timeout, TimeUnit.MILLISECONDS).build()
        }

        internal fun requestResult(
            response: Response,
            dataType: String,
            responseType: String,
            onChunk: ((ByteArray) -> Unit)? = null,
        ): JSONObject =
            JSONObject().apply {
                put("errMsg", "$REQUEST:ok")
                put("statusCode", response.code)
                val collectedBytes = onChunk?.let { listener ->
                    val collected = Buffer()
                    val chunk = Buffer()
                    val source = response.body.source()
                    while (source.read(chunk, 8192) != -1L) {
                        val data = chunk.readByteArray()
                        listener(data)
                        collected.write(data)
                    }
                    collected.readByteArray()
                }
                put("data", if (responseType.equals("arraybuffer", true)) {
                    encodeNetworkBytes(collectedBytes ?: response.body.bytes())
                } else {
                    val body = collectedBytes?.toResponseBody(response.body.contentType()) ?: response.body
                    parseResponseData(body.string(), dataType, responseType)
                })
                put("header", networkHeaders(response))
                put("cookies", JSONArray(response.headers.values("set-cookie")))
            }

        internal fun deliverNetworkResult(
            params: JSONObject, result: JSONObject, success: Boolean, responseCallback: (String) -> Unit,
        ) {
            if (success) ApiUtils.invokeSuccess(params, result, responseCallback)
            else ApiUtils.invokeFail(params, result, responseCallback)
            ApiUtils.invokeComplete(params, responseCallback, result)
        }

        internal fun performRequest(params: JSONObject, responseCallback: (String) -> Unit) {
            try {
                val operation = NetworkOperation(REQUEST, params, clientFor(params).newCall(buildHttpRequest(params)), responseCallback)
                runRequest(operation, params)
            } catch (error: Exception) {
                deliverNetworkResult(params,
                    JSONObject().put("errMsg", "$REQUEST:fail ${error.message}"), false, responseCallback)
            }
        }

        private fun runRequest(operation: NetworkOperation, params: JSONObject) {
            operation.run { response ->
                val chunkListener = if (params.optBoolean("enableChunked", false) && operation.hasEvents) operation::emitChunk else null
                val result = requestResult(response, params.optString("dataType", "json"),
                    params.optString("responseType", "text"), chunkListener)
                operation.finish({ result })
            }
        }

        internal fun uploadFormData(params: JSONObject): JSONObject? = params.optJSONObject("formData")

        internal fun buildUploadMultipartBody(
            file: File,
            name: String,
            formData: JSONObject?,
            mimeType: String = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
                ?: "application/octet-stream",
        ): MultipartBody {
            val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
                .addFormDataPart(name, file.name, file.asRequestBody(mimeType.toMediaTypeOrNull()))
            formData?.keys()?.forEach { key ->
                builder.addFormDataPart(key, formData.optString(key))
            }
            return builder.build()
        }

        internal fun uploadProgress(totalBytes: Long, sentBytes: Long): JSONObject = JSONObject().apply {
            val progress = if (totalBytes > 0) ((sentBytes * 100) / totalBytes).coerceIn(0, 100) else 0
            put("progress", progress)
            put("totalBytesSent", sentBytes)
            put("totalBytesExpectedToSend", totalBytes.coerceAtLeast(0))
        }
    }

    private data class TaskKey(val appId: String, val id: String)

    private val uploadCalls = ConcurrentHashMap<String, Call>()
    private val operations = ConcurrentHashMap<TaskKey, NetworkOperation>()

    override val apiNames = setOf(REQUEST, DOWNLOAD_FILE, UPLOAD, ABORT_UPLOAD, ABORT_NETWORK_TASK)

    internal fun clearApp(appId: String) {
        operations.forEach { (key, operation) ->
            if (key.appId == appId && operations.remove(key, operation)) operation.dispose()
        }
    }

    internal fun clearAll() {
        operations.forEach { (key, operation) ->
            if (operations.remove(key, operation)) operation.dispose()
        }
    }

    internal fun abortNetworkTask(appId: String, taskId: String) {
        if (taskId.isNotEmpty()) operations[TaskKey(appId, taskId)]?.abort()
    }

    internal fun startRequest(appId: String, params: JSONObject, responseCallback: (String) -> Unit) {
        startOperation(appId, REQUEST, params, responseCallback, { buildHttpRequest(params) }) { operation ->
            runRequest(operation, params)
        }
    }

    private fun startOperation(
        appId: String,
        name: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
        buildRequest: () -> Request,
        execute: (NetworkOperation) -> Unit,
    ) {
        val taskId = params.optString(TASK_ID)
        val key = TaskKey(appId, taskId.ifEmpty { UUID.randomUUID().toString() })
        val operation = try {
            NetworkOperation(name, params, clientFor(params).newCall(buildRequest()), responseCallback)
        } catch (error: Exception) {
            deliverNetworkResult(params, JSONObject().put("errMsg", "$name:fail ${error.message}"), false, responseCallback)
            return
        }
        if (operations.putIfAbsent(key, operation) != null) {
            deliverNetworkResult(params, JSONObject().put("errMsg", "$name:fail duplicate task"), false, responseCallback)
            return
        }
        CoroutineScope(Dispatchers.IO).launch {
            try {
                execute(operation)
            } finally {
                operations.remove(key, operation)
            }
        }
    }

    internal fun startDownload(
        appId: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
        destination: (Response) -> File,
    ) {
        val filePath = params.optString("filePath")
        val tracked = params.optString(TASK_ID).isNotEmpty()
        startOperation(appId, DOWNLOAD_FILE, params, responseCallback, {
            val builder = Request.Builder().url(params.optString("url"))
            params.optJSONObject("header")?.let { headers ->
                headers.keys().forEach { key -> builder.addHeader(key, headers.optString(key)) }
            }
            builder.build()
        }) { operation ->
            operation.run { response ->
                if (!tracked && !response.isSuccessful) throw IOException("HTTP ${response.code}")
                val output = destination(response)
                operation.saveDownload(response, output, if (tracked) MAX_DOWNLOAD_BYTES else null) {
                    JSONObject().apply {
                        if (filePath.isEmpty() || !tracked) put("tempFilePath", PathUtils.pathToVirtual(output))
                        if (filePath.isNotEmpty() || !tracked) put("filePath", filePath)
                        put("statusCode", response.code)
                        put("errMsg", "$DOWNLOAD_FILE:ok")
                    }
                }
            }
        }
    }

    override fun handleAction(
        activity: DiminaActivity,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        return when (apiName) {
            REQUEST -> {
                val url = params.optString("url")

                if (url.isEmpty()) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$REQUEST:fail url is required")
                    })
                }

                startRequest(appId, params, responseCallback)

                NoneResult()
            }

            DOWNLOAD_FILE -> {
                val url = params.optString("url")

                if (url.isEmpty()) {
                    return AsyncResult(JSONObject().apply {
                        put("errMsg", "$DOWNLOAD_FILE:fail url is required")
                    })
                }

                val filePath = params.optString("filePath")
                val tracked = params.optString(TASK_ID).isNotEmpty()
                val context = activity.applicationContext
                startDownload(appId, params, responseCallback) { response ->
                    when {
                        filePath.isEmpty() -> {
                            val contentType = response.body.contentType()?.let { "${it.type}/${it.subtype}" }
                            val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(contentType) ?: "tmp"
                            File(PathUtils.appTempRoot(context, appId), "download_${UUID.randomUUID()}.$extension")
                        }
                        tracked -> {
                            val output = File(PathUtils.pathToReal(context, filePath, appId))
                            require(!output.isDirectory) { "invalid filePath" }
                            output
                        }
                        else -> PathUtils.appTempFile(context, appId, filePath)
                    }
                }

                NoneResult()
            }

            UPLOAD -> {
                val url = params.optString("url")
                val header = params.optJSONObject("header")
                val timeout = params.optInt("timeout", 60_000).takeIf { it > 0 } ?: 60_000
                val filePath = params.optString("filePath")
                val name = params.optString("name")
                val formData = uploadFormData(params)
                val taskId = params.optString("taskId").ifEmpty { UUID.randomUUID().toString() }
                val progressCallbackId = params.optString("progressCallback")
                val headersCallbackId = params.optString("headersCallback")

                fun failImmediately(message: String): APIResult {
                    val result = JSONObject().put("errMsg", "$UPLOAD:fail $message")
                    ApiUtils.invokeFail(params, result, responseCallback)
                    ApiUtils.invokeComplete(params, responseCallback, result)
                    return NoneResult()
                }

                if (url.isEmpty() || filePath.isEmpty() || name.isEmpty()) {
                    return failImmediately("missing required parameters")
                }

                val adjustedClient = if (timeout != 60_000) {
                    client.newBuilder()
                        .connectTimeout(timeout.toLong(), TimeUnit.MILLISECONDS)
                        .readTimeout(timeout.toLong(), TimeUnit.MILLISECONDS)
                        .writeTimeout(timeout.toLong(), TimeUnit.MILLISECONDS)
                        .build()
                } else {
                    client
                }

                val call = try {
                    val file = File(PathUtils.pathToReal(activity, filePath, appId))
                    if (!file.isFile) return failImmediately("file does not exist")
                    val multipart = buildUploadMultipartBody(file, name, formData)
                    val requestBody: RequestBody = ProgressRequestBody(multipart) { sent, total ->
                        if (progressCallbackId.isNotEmpty() && uploadCalls.containsKey(taskId)) {
                            responseCallback(
                                ApiUtils.createCallbackResponse(
                                    progressCallbackId,
                                    uploadProgress(total, sent),
                                )
                            )
                        }
                    }
                    val requestBuilder = Request.Builder().url(url).post(requestBody)
                    header?.keys()?.forEach { key ->
                        requestBuilder.addHeader(key, header.optString(key))
                    }
                    adjustedClient.newCall(requestBuilder.build())
                } catch (e: Exception) {
                    return failImmediately(e.message ?: "invalid parameters")
                }

                uploadCalls[taskId] = call
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        call.execute().use { response ->
                            if (headersCallbackId.isNotEmpty()) {
                                val headerResult = JSONObject().put(
                                    "header",
                                    JSONObject(mergeResponseHeaders(response.headers)),
                                )
                                responseCallback(ApiUtils.createCallbackResponse(headersCallbackId, headerResult))
                            }
                            val result = JSONObject().apply {
                                put("statusCode", response.code)
                                put("data", response.body?.string() ?: "")
                                put("errMsg", "$UPLOAD:ok")
                            }
                            ApiUtils.invokeSuccess(params, result, responseCallback)
                            ApiUtils.invokeComplete(params, responseCallback, result)
                        }
                    } catch (e: Exception) {
                        val message = if (call.isCanceled()) "abort" else (e.message ?: "network error")
                        val result = JSONObject().put("errMsg", "$UPLOAD:fail $message")
                        ApiUtils.invokeFail(params, result, responseCallback)
                        ApiUtils.invokeComplete(params, responseCallback, result)
                    } finally {
                        uploadCalls.remove(taskId, call)
                    }
                }
                NoneResult()
            }

            ABORT_UPLOAD -> {
                uploadCalls.remove(params.optString("taskId"))?.cancel()
                NoneResult()
            }

            ABORT_NETWORK_TASK -> {
                abortNetworkTask(appId, params.optString(TASK_ID))
                NoneResult()
            }

            else ->
                super.handleAction(activity, appId, apiName, params, responseCallback)
        }
    }
}

private const val MAX_DOWNLOAD_BYTES = 200L * 1024 * 1024

private fun encodeNetworkBytes(data: ByteArray): JSONObject =
    JSONObject().put("__diminaArrayBufferBase64", Base64.getEncoder().encodeToString(data))

private fun networkHeaders(response: Response): JSONObject = JSONObject().apply {
    response.headers.toMultimap().forEach { (key, values) -> put(key, values.joinToString(",")) }
}

private class NetworkOperation(
    private val name: String,
    private val params: JSONObject,
    private val call: Call,
    private val responseCallback: (String) -> Unit,
) {
    private enum class State { RUNNING, ABORTED, FINISHED, DISPOSED }

    private var state = State.RUNNING
    private val eventCallback = params.optString("__diminaTaskEvent")
    val hasEvents: Boolean get() = eventCallback.isNotEmpty()

    fun abort() {
        synchronized(this) {
            if (state != State.RUNNING) return
            state = State.ABORTED
        }
        call.cancel()
    }

    fun dispose() {
        synchronized(this) {
            if (state == State.FINISHED) return
            state = State.DISPOSED
        }
        call.cancel()
    }

    fun run(receive: (Response) -> Unit) {
        try {
            call.execute().use { response ->
                if (hasEvents) {
                    emit(JSONObject().put("type", "headers").put("header", networkHeaders(response))
                        .put("statusCode", response.code).put("cookies", JSONArray(response.headers.values("set-cookie"))))
                }
                receive(response)
            }
        } catch (error: Exception) {
            finish({ throw error })
        }
    }

    fun emitChunk(data: ByteArray) {
        emit(JSONObject().put("type", "chunk").put("data", encodeNetworkBytes(data)))
    }

    private fun emit(payload: JSONObject) {
        synchronized(this) {
            if (state == State.RUNNING && hasEvents) {
                responseCallback(ApiUtils.createCallbackResponse(eventCallback, payload))
            }
        }
    }

    fun saveDownload(response: Response, destination: File, limit: Long?, result: () -> JSONObject) {
        val body = response.body
        val expectedBytes = body.contentLength()
        check(limit == null || expectedBytes <= limit) { "file too large" }
        val staging = File.createTempFile(".download-", ".part", destination.parentFile)
        try {
            staging.outputStream().use { output ->
                val input = body.byteStream()
                val buffer = ByteArray(8192)
                var written = 0L
                var lastReported: Long = -1L
                var lastPercent: Long = -1L
                fun reportProgress(finished: Boolean) {
                    if (!hasEvents) return
                    val percent = when {
                        finished -> 100L
                        expectedBytes > 0 -> ((written * 100) / expectedBytes).coerceIn(0, 99)
                        else -> 0L
                    }
                    if (percent == lastPercent && (expectedBytes > 0 || written - lastReported < 64 * 1024)) return
                    lastReported = written
                    lastPercent = percent
                    val total = if (finished) written else expectedBytes.coerceAtLeast(0)
                    emit(JSONObject().put("type", "progress").put("progress", percent)
                        .put("totalBytesWritten", written).put("totalBytesExpectedToWrite", total))
                }
                while (true) {
                    val count = input.read(buffer)
                    if (count == -1) break
                    written += count
                    check(limit == null || written <= limit) { "file too large" }
                    output.write(buffer, 0, count)
                    reportProgress(false)
                }
                reportProgress(true)
            }
            finish({
                Files.move(staging.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                result()
            }, { staging.delete() })
        } finally {
            staging.delete()
        }
    }

    fun finish(result: () -> JSONObject, cleanup: () -> Unit = {}) {
        val outcome = try {
            synchronized(this) {
                when (state) {
                    State.RUNNING -> {
                        state = State.FINISHED
                        runCatching(result)
                    }
                    State.ABORTED -> {
                        state = State.FINISHED
                        Result.failure(IOException("abort"))
                    }
                    else -> return
                }
            }
        } finally {
            cleanup()
        }
        val payload = outcome.getOrElse { error -> JSONObject().put("errMsg", "$name:fail ${error.message ?: "network error"}") }
        NetworkApi.deliverNetworkResult(params, payload, outcome.isSuccess, responseCallback)
    }
}

private class ProgressRequestBody(
    private val delegate: RequestBody,
    private val onProgress: (sentBytes: Long, totalBytes: Long) -> Unit,
) : RequestBody() {
    override fun contentType() = delegate.contentType()

    override fun contentLength() = delegate.contentLength()

    override fun writeTo(sink: BufferedSink) {
        val total = contentLength()
        var sent = 0L
        val countingSink = object : ForwardingSink(sink) {
            override fun write(source: Buffer, byteCount: Long) {
                super.write(source, byteCount)
                sent += byteCount
                onProgress(sent, total)
            }
        }.buffer()
        delegate.writeTo(countingSink)
        countingSink.flush()
    }
}
