package com.didi.dimina.common

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okio.buffer
import okio.source
import java.io.File
import java.net.URI
import java.util.concurrent.TimeUnit

object MediaFileUtils {
    data class ResolvedFile(val file: File, val publicPath: String)

    private val httpClient = OkHttpClient()

    internal suspend fun loadMapOverlayImage(context: Context, appId: String, source: String): Bitmap =
        withContext(Dispatchers.IO) {
            val uri = runCatching { URI(source) }.getOrNull()
            val http = uri?.scheme.equals("http", true) || uri?.scheme.equals("https", true)
            val appAsset = uri?.host.equals(PathUtils.WEBVIEW_ASSET_DOMAIN, true)
            val bytes = if (http && !appAsset) {
                val call = httpClient.newCall(Request.Builder().url(source).build())
                call.timeout().timeout(10, TimeUnit.SECONDS)
                call.execute().use { response ->
                    check(response.isSuccessful) { "image download failed (${response.code})" }
                    val body = requireNotNull(response.body) { "empty image response" }
                    require(body.contentLength() <= MAX_IMAGE_BYTES && !body.source().request(MAX_IMAGE_BYTES + 1)) {
                        "overlay image is too large"
                    }
                    body.bytes()
                }
            } else {
                val path = if (appAsset) {
                    val ownerPrefix = "/jsapp/$appId/"
                    val packaged = uri?.path.orEmpty()
                    require(packaged.startsWith(ownerPrefix)) { "image is outside mini program storage" }
                    packaged.removePrefix(ownerPrefix)
                } else source
                val file = if (PathUtils.isLegalPath(path) && !appAsset) {
                    File(PathUtils.pathToReal(context, path, appId))
                } else {
                    val relative = path.substringBefore('?').substringBefore('#').trimStart('/').removePrefix("$appId/")
                    packageFile(context, appId, relative)
                }
                file.source().buffer().use { image ->
                    require(!image.request(MAX_IMAGE_BYTES + 1)) { "overlay image is too large" }
                    image.readByteArray()
                }
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            require(bounds.outWidth > 0 && bounds.outHeight > 0) { "unsupported overlay image" }
            var sampleSize = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sampleSize > MAX_IMAGE_EDGE) sampleSize *= 2
            val options = BitmapFactory.Options().apply { inSampleSize = sampleSize }
            requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)) { "could not decode overlay image" }
        }

    suspend fun resolve(context: Context, appId: String, source: String): ResolvedFile =
        withContext(Dispatchers.IO) {
            if (PathUtils.isLegalPath(source)) {
                val file = File(PathUtils.pathToReal(context, source, appId))
                require(file.isFile) { "file does not exist" }
                return@withContext ResolvedFile(file, source)
            }

            val uri = runCatching { URI(source) }.getOrNull()
            val isHttp = uri?.scheme.equals("http", ignoreCase = true) ||
                uri?.scheme.equals("https", ignoreCase = true)
            if (!isHttp || uri?.host.equals(PathUtils.WEBVIEW_ASSET_DOMAIN, ignoreCase = true)) {
                val relativePath = if (uri?.host.equals(PathUtils.WEBVIEW_ASSET_DOMAIN, ignoreCase = true)) {
                    uri?.path.orEmpty().removePrefix("/jsapp/")
                } else {
                    source.substringBefore('?').substringBefore('#').trimStart('/')
                }.removePrefix("$appId/")
                return@withContext ResolvedFile(packageFile(context, appId, relativePath), source)
            }

            val response = httpClient.newCall(Request.Builder().url(source).build()).execute()
            response.use {
                require(it.isSuccessful) { "http status ${it.code}" }
                val body = requireNotNull(it.body) { "empty response" }
                val contentType = body.contentType()?.subtype?.substringBefore('+')?.takeIf(String::isNotBlank)
                val urlExtension = source.substringBefore('?').substringAfterLast('.', "").takeIf { ext ->
                    ext.isNotBlank() && ext.length <= 10
                }
                val extension = contentType ?: urlExtension ?: "tmp"
                val file = File.createTempFile("MEDIA_${System.currentTimeMillis()}", ".$extension", PathUtils.appTempRoot(context, appId))
                file.outputStream().use { output -> body.byteStream().copyTo(output) }
                ResolvedFile(file, PathUtils.pathToVirtual(file))
            }
        }

    private fun packageFile(context: Context, appId: String, relativePath: String): File {
        val packageRoot = File(context.filesDir, "jsapp/$appId").canonicalFile
        return listOf(relativePath, "main/$relativePath")
            .map { File(packageRoot, it).canonicalFile }
            .firstOrNull { it.path.startsWith(packageRoot.path + File.separator) && it.isFile }
            ?: error("file does not exist")
    }

    private const val MAX_IMAGE_BYTES = 32L * 1024 * 1024
    private const val MAX_IMAGE_EDGE = 4_096
}
