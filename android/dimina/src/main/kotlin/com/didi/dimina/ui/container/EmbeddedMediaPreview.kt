package com.didi.dimina.ui.container

import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.view.Surface
import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.didi.dimina.api.media.saveImageInCard
import com.skydoves.landscapist.ImageOptions
import com.skydoves.landscapist.coil.CoilImage
import kotlinx.coroutines.delay

/** One presentation per page. A new request always starts at its own requested item. */
internal sealed class EmbeddedMediaPreview {
    class Images(val urls: List<String>, val current: Int, val showMenu: Boolean) : EmbeddedMediaPreview()
    class Media(val items: List<MediaPreviewActivity.Item>, val current: Int) : EmbeddedMediaPreview()

    @Composable
    fun Content(page: DiminaPage, close: () -> Unit) = key(this) {
        Box(Modifier.fillMaxSize().clipToBounds()) {
            when (val request = this@EmbeddedMediaPreview) {
                is Images -> ImagePreviewContent(request.urls, request.urls[request.current], request.showMenu, close) { _, url ->
                    page.showActionSheet(listOf("保存图片")) { index ->
                        if (index == 0 && page.embeddedPreview.value === request) page.saveImageInCard(url)
                    }
                }
                is Media -> MediaPreviewContent(request.items, request.current, close) { item, active ->
                    EmbeddedVideo(item, active, page)
                }
            }
            IconButton(onClick = close, modifier = Modifier.align(Alignment.TopEnd)) {
                Icon(Icons.Filled.Close, contentDescription = "关闭预览", tint = Color.White)
            }
        }
    }
}

// VideoView uses a separate SurfaceView and MediaController window. Keep both
// the pixels and controls inside the clipped card, even during a host animation.
@Composable
private fun EmbeddedVideo(item: MediaPreviewActivity.Item, active: Boolean, owner: LifecycleOwner) {
    val video = remember(item.url) { PreviewPlayer(item.url) }
    DisposableEffect(video, owner) {
        owner.lifecycle.addObserver(video)
        onDispose {
            owner.lifecycle.removeObserver(video)
            video.release()
        }
    }
    SideEffect { video.selected = active }
    Box(Modifier.fillMaxSize().clickable { video.toggle() }, contentAlignment = Alignment.Center) {
        AndroidView(
            factory = { TextureView(it).apply { surfaceTextureListener = video } },
            modifier = if (video.aspectRatio > 0f) Modifier.aspectRatio(video.aspectRatio) else Modifier.fillMaxSize(),
        )
        if (video.failed) {
            Text("视频加载失败", color = Color.White)
        } else if (!video.ready && item.poster.isNotBlank()) {
            CoilImage(
                imageModel = { item.poster },
                imageOptions = ImageOptions(contentScale = ContentScale.Fit, alignment = Alignment.Center),
                modifier = Modifier.fillMaxSize(),
            )
        } else if (video.ready) {
            var progress by remember(video) { mutableFloatStateOf(0f) }
            var dragging by remember(video) { mutableStateOf(false) }
            LaunchedEffect(video.playing, dragging) {
                while (!dragging) {
                    progress = video.progress()
                    if (!video.playing) break
                    delay(250)
                }
            }
            Row(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x99000000)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(if (video.playing) "暂停" else "播放", color = Color.White,
                    modifier = Modifier.clickable { video.toggle() }.padding(12.dp))
                Slider(
                    value = progress,
                    onValueChange = { dragging = true; progress = it },
                    onValueChangeFinished = { video.seek(progress); dragging = false },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

private class PreviewPlayer(private val url: String) : TextureView.SurfaceTextureListener, DefaultLifecycleObserver {
    private var player: MediaPlayer? = null
    private var surface: Surface? = null
    private var started = false
    private var wantsPlayback = true
    var selected = false
        set(value) {
            field = value
            syncPlayback()
        }
    var playing by mutableStateOf(false)
        private set
    var ready by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    var aspectRatio by mutableFloatStateOf(0f)
        private set

    override fun onStart(owner: LifecycleOwner) { started = true; syncPlayback() }
    override fun onStop(owner: LifecycleOwner) { started = false; syncPlayback() }
    override fun onDestroy(owner: LifecycleOwner) = release()

    fun toggle() {
        if (!ready) return
        wantsPlayback = !wantsPlayback
        syncPlayback()
    }

    fun progress(): Float {
        val current = player?.takeIf { ready } ?: return 0f
        return (current.currentPosition.toFloat() / current.duration.coerceAtLeast(1)).coerceIn(0f, 1f)
    }

    fun seek(progress: Float) {
        player?.takeIf { ready }?.let { it.seekTo((progress * it.duration.coerceAtLeast(0)).toInt()) }
    }

    private fun syncPlayback() {
        val current = player ?: return
        val play = ready && selected && started && wantsPlayback
        if (playing == play) return
        if (play) current.start() else current.pause()
        playing = play
    }

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        failed = false
        try {
            surface = Surface(texture)
            val current = MediaPlayer()
            player = current
            current.setSurface(surface)
            current.setOnPreparedListener {
                if (it === player) {
                    ready = true
                    syncPlayback()
                }
            }
            current.setOnVideoSizeChangedListener { source, w, h ->
                if (source === player && w > 0 && h > 0) aspectRatio = w.toFloat() / h
            }
            current.setOnCompletionListener {
                if (it === player) {
                    wantsPlayback = false
                    playing = false
                }
            }
            current.setOnErrorListener { source, _, _ ->
                if (source === player) fail()
                true
            }
            current.setDataSource(url)
            current.prepareAsync()
        } catch (_: Exception) {
            fail()
        }
    }

    private fun fail() {
        release()
        failed = true
    }

    fun release() {
        val old = player
        player = null
        old?.release()
        surface?.release()
        surface = null
        playing = false
        ready = false
    }

    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        release()
        return true
    }
    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
}
