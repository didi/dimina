package com.didi.dimina.ui.container

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.didi.dimina.api.device.ScanCodeFormats
import com.didi.dimina.api.device.ScanCodeOptions
import com.didi.dimina.api.device.ScanCodePayload
import com.google.zxing.BarcodeFormat
import com.google.zxing.ResultPoint
import com.journeyapps.barcodescanner.BarcodeView
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.CameraPreview
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import org.json.JSONObject
import kotlin.math.roundToInt

class ScanCodeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val formats = intent.getStringArrayListExtra(EXTRA_FORMAT_NAMES).orEmpty()
        val inset = ViewCompat.getRootWindowInsets(window.decorView)
            ?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0
        setContentView(ScanCodePanel(this, this, formats, inset) { success, result ->
            if (success) {
                setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_RESULT_JSON, result.toString()))
            } else {
                setResult(Activity.RESULT_CANCELED, Intent().putExtra(EXTRA_ERROR_MESSAGE, result.optString("errMsg")))
            }
            finish()
        })
    }

    companion object {
        const val EXTRA_FORMAT_NAMES = "com.didi.dimina.extra.SCAN_FORMAT_NAMES"
        const val EXTRA_RESULT_JSON = "com.didi.dimina.extra.SCAN_RESULT_JSON"
        const val EXTRA_ERROR_MESSAGE = "com.didi.dimina.extra.SCAN_ERROR_MESSAGE"

        fun createIntent(context: Context, options: ScanCodeOptions): Intent {
            return Intent(context, ScanCodeActivity::class.java).putStringArrayListExtra(
                EXTRA_FORMAT_NAMES,
                ArrayList(ScanCodeFormats.zxingFormatNamesFor(options.scanTypes).sorted()),
            )
        }
    }
}

/** A single camera surface, owned by either a page or the full-screen scanner. */
internal class ScanCodePanel(
    context: Context,
    private val owner: LifecycleOwner,
    formatNames: Collection<String>,
    topInset: Int,
    private val complete: (Boolean, JSONObject) -> Unit,
) : FrameLayout(context), DefaultLifecycleObserver {
    private val formats = formatNames.mapNotNull { runCatching { BarcodeFormat.valueOf(it) }.getOrNull() }
    private val camera = BarcodeView(context)
    private var finished = false

    init {
        setBackgroundColor(Color.BLACK)
        keepScreenOn = true
        isClickable = true
        // A SurfaceView can draw outside the clipped card during a transition.
        camera.isUseTextureView = true
        camera.decoderFactory = DefaultDecoderFactory(formats)
        camera.decodeContinuous(object : BarcodeCallback {
            override fun barcodeResult(result: BarcodeResult?) {
                if (result == null || result.text.isNullOrEmpty() || !owner.lifecycle.currentState
                        .isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) return
                finish(true, ScanCodePayload.fromText(
                    text = result.text, scanType = result.barcodeFormat.name, rawBytes = result.rawBytes,
                ).toJson("scanCode"))
            }
            override fun possibleResultPoints(resultPoints: List<ResultPoint>) = Unit
        })
        camera.addStateListener(object : CameraPreview.StateListener {
            override fun previewSized() = Unit
            override fun previewStarted() = Unit
            override fun previewStopped() = Unit
            override fun cameraClosed() = Unit
            override fun cameraError(error: Exception) = cancel("camera unavailable")
        })
        addView(camera, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        addView(CloseButtonView(context).apply {
            contentDescription = "关闭扫码"
            setOnClickListener { cancel() }
        }, LayoutParams(44.dp(), 44.dp(), Gravity.TOP or Gravity.START).apply {
            leftMargin = 16.dp()
            topMargin = topInset + (if (owner is DiminaPage) 12 else 32).dp()
        })
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        owner.lifecycle.addObserver(this)
    }

    override fun onDetachedFromWindow() {
        owner.lifecycle.removeObserver(this)
        camera.pause()
        super.onDetachedFromWindow()
    }

    override fun onResume(owner: LifecycleOwner) {
        if (finished) return
        if (formats.isEmpty()) cancel("invalid scanType") else camera.resume()
    }

    override fun onPause(owner: LifecycleOwner) = camera.pause()

    fun cancel(message: String = "cancel") = finish(false, JSONObject().put("errMsg", message))

    private fun finish(success: Boolean, result: JSONObject) {
        if (finished) return
        finished = true
        camera.pause()
        complete(success, result)
    }

    private fun Int.dp() = (this * resources.displayMetrics.density).roundToInt()
}

private class CloseButtonView(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        strokeCap = Paint.Cap.ROUND
        strokeWidth = 2f * resources.displayMetrics.density
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val iconSize = 14f * resources.displayMetrics.density
        val centerX = width / 2f
        val centerY = height / 2f
        val half = iconSize / 2f
        canvas.drawLine(centerX - half, centerY - half, centerX + half, centerY + half, paint)
        canvas.drawLine(centerX + half, centerY - half, centerX - half, centerY + half, paint)
    }
}
