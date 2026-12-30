package com.didi.dimina.api.location

import android.app.Dialog
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.didi.dimina.R
import com.didi.dimina.api.APIResult
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.map.MapEvents
import com.didi.dimina.map.MapInstance
import com.didi.dimina.map.MapProviders
import com.didi.dimina.ui.container.DiminaPage
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

internal class OpenLocationApi : BaseApiHandler() {
    override val apiNames = setOf("openLocation")
    override fun isAvailable() = MapProviders.isConfigured()

    override fun handleAction(
        activity: DiminaPage,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        val props = try {
            openLocationProps(params)
        } catch (error: IllegalArgumentException) {
            return AsyncResult(JSONObject().put("errMsg", "openLocation:fail ${error.message}"))
        }
        activity.runOnUiThread {
            val name = (params.opt("name") as? String).orEmpty()
            val address = (params.opt("address") as? String).orEmpty()
            activity.locationViewer.open(props, name, address) { error ->
                val value = JSONObject().put("errMsg", if (error == null) "openLocation:ok" else "openLocation:fail $error")
                if (error == null) ApiUtils.invokeSuccess(params, value, responseCallback)
                else ApiUtils.invokeFail(params, value, responseCallback)
                ApiUtils.invokeComplete(params, responseCallback, value)
            }
        }
        return NoneResult()
    }
}

internal fun openLocationProps(params: JSONObject): JSONObject {
    val coordinate = requireNotNull(chooseLocationInitialCoordinate(params)) { "latitude and longitude are required" }
    val scale = if (params.has("scale")) (params.opt("scale") as? Number)?.toDouble() else 18.0
    require(scale != null && scale in 5.0..18.0) { "invalid scale" }
    val marker = JSONObject().put("id", 1).put("latitude", coordinate.latitude).put("longitude", coordinate.longitude)
    (params.opt("name") as? String)?.let { marker.put("title", it) }
    return JSONObject().put("latitude", coordinate.latitude).put("longitude", coordinate.longitude)
        .put("scale", scale).put("markers", JSONArray().put(marker))
}

internal class LocationViewer(private val activity: DiminaPage) {
    private var active: MapDialog? = null
    val isOpen get() = active != null

    fun open(props: JSONObject, name: String, address: String, completed: (String?) -> Unit) {
        if (activity.isFinishing || activity.isDestroyed || !activity.isMiniProgramForeground()) {
            completed("no active page")
            return
        }
        if (isOpen || activity.locationPicker.isOpen) {
            completed("map view is already open")
            return
        }
        val view = try {
            MapDialog(activity, name, address, completed) { active = null }
        } catch (error: Exception) {
            completed(error.message ?: "could not open map")
            return
        }
        active = view
        activity.overlayShown(DiminaPage.NativeOverlay.MAP)
        view.show(props)
    }

    fun dismiss() { active?.close() }
}

private class MapDialog(
    private val activity: DiminaPage,
    private val name: String,
    private val address: String,
    completed: (String?) -> Unit,
    private val closed: () -> Unit,
) : DefaultLifecycleObserver, MapEvents {
    private val dialog = Dialog(activity.hostActivity, android.R.style.Theme_Material_Light_NoActionBar)
    private var embeddedContent: LinearLayout? = null
    private val main = Handler(Looper.getMainLooper())
    private val timeout = Runnable { error("map load timed out") }
    private var complete: ((String?) -> Unit)? = completed
    private var map: MapInstance? = null
    private var shown = false
    private var ready = false
    private var destroyed = false

    fun show(props: JSONObject) {
        try {
            val instance = MapProviders.create(activity, this)
            if (destroyed) {
                instance.destroy()
                return
            }
            map = instance
            instance.update(props)
            if (destroyed) return
            val content = content(instance)
            if (activity.embedded != null) {
                embeddedContent = content
                checkNotNull(activity.embedded.surfaceFor(activity)).addView(content, MATCH_PARENT, MATCH_PARENT)
            } else {
                dialog.setContentView(content)
                dialog.setOnDismissListener { close() }
                dialog.show()
                dialog.window?.setLayout(MATCH_PARENT, MATCH_PARENT)
            }
            activity.lifecycle.addObserver(this)
            if (destroyed) return
            shown = true
            if (ready) reportReady() else main.postDelayed(timeout, 15_000L)
        } catch (error: Exception) {
            close(error.message ?: "could not open map")
        }
    }

    private fun content(instance: MapInstance): LinearLayout {
        val context = dialog.context
        val padding = (16 * context.resources.displayMetrics.density).roundToInt()
        val title = TextView(context).apply {
            text = name.ifBlank { context.getString(R.string.dimina_open_location_title) }
            textSize = 20f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setPadding(padding, padding, padding, padding)
            ViewCompat.setAccessibilityHeading(this, true)
        }
        val close = Button(context).apply {
            setText(R.string.dimina_open_location_close)
            setOnClickListener { this@MapDialog.close() }
        }
        val footer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(padding, padding / 2, padding, padding / 2)
            if (address.isNotBlank()) addView(TextView(context).apply {
                text = address
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
            }, MATCH_PARENT, WRAP_CONTENT)
            addView(close, MATCH_PARENT, WRAP_CONTENT)
        }
        return LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(title, MATCH_PARENT, WRAP_CONTENT)
            addView(instance.view, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            addView(footer, MATCH_PARENT, WRAP_CONTENT)
            if (activity.embedded != null) {
                isClickable = true
                setBackgroundColor(android.graphics.Color.WHITE)
            } else ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                insets
            }
        }
    }

    override fun ready() {
        ready = true
        reportReady()
    }

    private fun reportReady() {
        if (destroyed || !shown) return
        main.removeCallbacks(timeout)
        val callback = complete
        complete = null
        callback?.invoke(null)
    }

    override fun event(name: String, detail: JSONObject) = Unit
    override fun error(message: String) = close(message)

    fun close(message: String = "cancel") {
        if (destroyed) return
        destroyed = true
        main.removeCallbacks(timeout)
        activity.lifecycle.removeObserver(this)
        runCatching { map?.pause() }
        runCatching { map?.destroy() }
        map = null
        embeddedContent?.let { (it.parent as? android.view.ViewGroup)?.removeView(it) }
        embeddedContent = null
        if (dialog.isShowing) runCatching { dialog.dismiss() }
        closed()
        val callback = complete
        complete = null
        callback?.invoke(message)
    }

    override fun onResume(owner: LifecycleOwner) { map?.resume() }
    override fun onPause(owner: LifecycleOwner) { map?.pause() }
    override fun onDestroy(owner: LifecycleOwner) { close() }
}
