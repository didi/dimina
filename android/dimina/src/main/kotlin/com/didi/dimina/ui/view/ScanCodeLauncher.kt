package com.didi.dimina.ui.view

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.ActivityResultCaller
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.didi.dimina.api.device.ScanCodeFormats
import com.didi.dimina.api.device.ScanCodeOptions
import com.didi.dimina.ui.container.DiminaPage
import com.didi.dimina.ui.container.ScanCodeActivity
import com.didi.dimina.ui.container.ScanCodePanel
import org.json.JSONObject

class ScanCodeLauncher internal constructor(private val activity: ComponentActivity, private val caller: ActivityResultCaller) {
    constructor(activity: ComponentActivity) : this(activity, activity)

    private lateinit var cameraPermissionLauncher: ActivityResultLauncher<String>
    private lateinit var scannerLauncher: ActivityResultLauncher<Intent>

    private var pendingOptions: ScanCodeOptions? = null
    private var scanCodeCallback: ((Boolean, JSONObject) -> Unit)? = null
    private val embeddedPage = (caller as? DiminaPage)?.takeIf { it.embedded != null }
    private var panel: ScanCodePanel? = null
    private var permissionPending = false

    init {
        cameraPermissionLauncher = caller.registerForActivityResult(
            ActivityResultContracts.RequestPermission(),
        ) { granted ->
            permissionPending = false
            if (granted) {
                pendingOptions?.let { launchScanner(it) }
            } else {
                dispatch(false, JSONObject().put("errMsg", "auth denied"))
            }
        }

        scannerLauncher = caller.registerForActivityResult(
            ActivityResultContracts.StartActivityForResult(),
        ) { result ->
            if (result.resultCode == Activity.RESULT_OK) {
                val resultJson = result.data?.getStringExtra(ScanCodeActivity.EXTRA_RESULT_JSON)
                dispatch(true, JSONObject(resultJson ?: "{}"))
            } else {
                val errMsg = result.data?.getStringExtra(ScanCodeActivity.EXTRA_ERROR_MESSAGE) ?: "cancel"
                dispatch(false, JSONObject().put("errMsg", errMsg))
            }
        }
    }

    fun launch(options: ScanCodeOptions, callback: (Boolean, JSONObject) -> Unit) {
        if (permissionPending || scanCodeCallback != null) {
            callback(false, JSONObject().put("errMsg", "scan in progress"))
            return
        }
        scanCodeCallback = callback
        pendingOptions = options

        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchScanner(options)
        } else {
            permissionPending = true
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun launchScanner(options: ScanCodeOptions) {
        val page = embeddedPage
        if (page == null) {
            scannerLauncher.launch(ScanCodeActivity.createIntent(activity, options))
            return
        }
        val host = page.embedded
        val surface = host?.surfaceFor(page)
        if (surface == null || !host.isActive(page)) {
            dispatch(false, JSONObject().put("errMsg", "cancel"))
            return
        }
        val formats = ScanCodeFormats.zxingFormatNamesFor(options.scanTypes)
        val scanner = ScanCodePanel(activity, page, formats, 0) { success, result ->
            panel?.let { surface.removeView(it) }
            panel = null
            dispatch(success, result)
        }
        panel = scanner
        surface.addView(scanner)
        page.overlayShown(DiminaPage.NativeOverlay.SCANNER)
    }

    internal fun dismissPanel(): Boolean {
        val scanner = panel ?: return false
        scanner.cancel()
        return true
    }

    internal fun releasePage() {
        if (embeddedPage != null && !dismissPanel() && pendingOptions != null) {
            dispatch(false, JSONObject().put("errMsg", "cancel"))
        }
    }

    private fun dispatch(success: Boolean, result: JSONObject) {
        val callback = scanCodeCallback
        scanCodeCallback = null
        pendingOptions = null
        callback?.invoke(success, result)
    }
}
