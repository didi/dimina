package com.didi.dimina.ui.container

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.result.ActivityResultCaller
import androidx.activity.result.ActivityResultCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContract
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.didi.dimina.ui.container.DiminaActivity.Companion.activityRegistry
import com.didi.dimina.ui.container.DiminaActivity.Companion.pendingLaunches
import com.didi.dimina.ui.container.DiminaActivity.Companion.returnTasks
import com.didi.dimina.ui.container.DiminaActivity.Companion.visibilityTracker
import android.content.Intent
import android.content.res.Resources
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.animation.AccelerateDecelerateInterpolator
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets as ComposeWindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.core.graphics.toColorInt
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.doOnLayout
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.didi.dimina.Dimina
import com.didi.dimina.R
import com.didi.dimina.api.device.ScanCodeOptions
import com.didi.dimina.api.ui.InteractionApi
import com.didi.dimina.api.ui.ModalContent
import com.didi.dimina.bean.AppConfig
import com.didi.dimina.bean.BridgeOptions
import com.didi.dimina.bean.MergedPageConfig
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.bean.PathInfo
import com.didi.dimina.bean.TabBarConfig
import com.didi.dimina.bean.TabBarItem
import com.didi.dimina.bean.hasRoutePage
import com.didi.dimina.common.BundledResourcePolicy
import com.didi.dimina.common.LogUtils
import com.didi.dimina.common.MenuButtonLayout
import com.didi.dimina.common.PathUtils
import com.didi.dimina.common.Utils
import com.didi.dimina.common.VersionUtils
import com.didi.dimina.core.Bridge
import com.didi.dimina.core.BridgeCallContext
import com.didi.dimina.core.MiniApp
import com.didi.dimina.core.PageStateTeardown
import com.didi.dimina.core.RemoteUpdateManager
import com.didi.dimina.core.RuntimeDiagnostics
import com.didi.dimina.ui.theme.DiminaAndroidTheme
import com.didi.dimina.ui.view.ActionSheet
import com.didi.dimina.ui.view.ContactPicker
import com.didi.dimina.ui.view.DiminaTabBar
import com.didi.dimina.ui.view.DiminaWebView
import com.didi.dimina.ui.view.MediaPickerRoot
import com.didi.dimina.ui.view.MediaType
import com.didi.dimina.ui.view.MiniProgramWebView
import com.didi.dimina.ui.view.VideoCaptureOptions
import com.didi.dimina.ui.view.NativeComponentHost
import com.didi.dimina.api.location.LocationPickerHost
import com.didi.dimina.api.location.LocationViewer
import com.didi.dimina.common.MediaFileUtils
import com.didi.dimina.ui.view.ScanCodeLauncher
import com.didi.dimina.ui.view.WebViewCacheManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import org.json.JSONObject
import java.io.File
import java.io.IOException
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** Owns one page (or tab group), independent of the native presentation surface. */
internal class DiminaPage(
    val hostActivity: ComponentActivity,
    val embedded: EmbeddedMiniProgram? = null,
) : ContextWrapper(hostActivity), LifecycleOwner, ActivityResultCaller by hostActivity {
    val embeddedInteractions = if (embedded != null) InteractionApi() else null
    val embeddedPreview = mutableStateOf<EmbeddedMediaPreview?>(null)
    private val pageLifecycle = if (embedded != null) LifecycleRegistry(this) else null
    override val lifecycle: Lifecycle get() = pageLifecycle ?: hostActivity.lifecycle
    val isFinishing get() = hostActivity.isFinishing || closing
    val isDestroyed get() = hostActivity.isDestroyed || lifecycle.currentState == Lifecycle.State.DESTROYED
    val window get() = hostActivity.window
    val isTaskRoot get() = embedded == null && hostActivity.isTaskRoot
    val taskId get() = hostActivity.taskId
    val componentName get() = hostActivity.componentName
    private var closing = false
    private var eventChannelId: String? = null
    @Volatile
    internal var viewport: EmbeddedViewport? = null
        private set

    private fun updateViewport(width: Int, height: Int) {
        if (embedded == null || isDestroyed) return
        val size = EmbeddedViewport.fromPixels(width, height, resources.displayMetrics.density) ?: return
        if (size == viewport) return
        viewport = size
        getActiveBridge()?.notifyViewport()
    }

    fun systemInfo(): JSONObject {
        val device = Utils.getMiniProgramSystemInfo(hostActivity)
        return viewport?.applyTo(device) ?: device
    }

    fun menuRect(): JSONObject = if (embedded == null) {
        Utils.getMenuButtonBoundingClientRect(hostActivity)
    } else {
        JSONObject().put("width", 0).put("height", 0).put("left", 0)
            .put("top", 0).put("right", 0).put("bottom", 0)
    }

    fun runOnUiThread(action: Runnable) = hostActivity.runOnUiThread(action)

    fun finish() {
        if (embedded == null) hostActivity.finish() else runOnUiThread { embedded.remove(this) }
    }

    fun finishAndRemoveTask() {
        if (embedded == null) hostActivity.finishAndRemoveTask() else finish()
    }

    // Embedded pages may be mounted after Activity.onStart. Register against the
    // page lifecycle so its launchers are also removed when only this page closes.
    override fun <I, O> registerForActivityResult(
        contract: ActivityResultContract<I, O>,
        callback: ActivityResultCallback<O>,
    ): ActivityResultLauncher<I> {
        if (embedded == null) return hostActivity.registerForActivityResult(contract, callback)
        return hostActivity.activityResultRegistry.register("dimina-" + java.util.UUID.randomUUID(), this, contract, callback)
    }

    private val tag = "DiminaActivity"
    private val isLoading = mutableStateOf(true)
    val pageLoadFailed = mutableStateOf(false)
    private var suspendedForMiniProgramNavigation = false

    // UI state for navigation bar
    private val showNavigationBar = mutableStateOf(embedded == null)
    private var statusBarVisible = true
    private val navigationBarTitle = mutableStateOf("")
    private val navigationBarLoadingForPage = mutableStateOf(false)
    private val navigationBarTextColor = mutableStateOf(Color.Black)
    private val navigationBarBackgroundColor = mutableStateOf("#FFFFFF")
    private val backgroundColor = mutableStateOf("#FFFFFF")
    private val tabBarConfigState = mutableStateOf<TabBarConfig?>(null)
    private val selectedTabIndex = mutableIntStateOf(-1)
    private val tabBarVisible = mutableStateOf(true)
    private val tabBarBadges = mutableStateOf<List<String>>(emptyList())
    private val tabBarRedDots = mutableStateOf<List<Boolean>>(emptyList())
    private val currentPagePath = mutableStateOf("")
    private val homeButtonHiddenForPage = mutableStateOf(false)
    private val homeButtonForcedByConfig = mutableStateOf(false)
    private val alertBeforeUnloadForPage = mutableStateOf<String?>(null)
    private val pendingAlertBeforeUnloadMessage = mutableStateOf<String?>(null)
    private val useTabBarContainer = mutableStateOf(false)
    private val loadedTabIndices = mutableStateOf<Set<Int>>(emptySet())

    // State for ActionSheet
    private class SheetRequest(
        val options: List<String>,
        val itemColor: String,
        val title: String,
        val callback: (Int) -> Unit,
    )
    private val actionSheet = mutableStateOf<SheetRequest?>(null)
    private val showMiniProgramMenu = mutableStateOf(false)

    private val mediaType = mutableStateOf(MediaType.NONE)
    private val maxImageCount = mutableIntStateOf(1)
    private val videoCaptureOptions = mutableStateOf(VideoCaptureOptions())

    // WebView初始化完成后的回调列表
    private val webViewReadyCallbacks = mutableListOf<(WebView) -> Unit>()

    // 页面加载完成回调
    private var pageReadyCallback: (() -> Unit)? = null

    private var webView: WebView? = null
    private var bridge: Bridge? = null
    private var nativeOverlay: FrameLayout? = null
    private var nativeComponentHost: NativeComponentHost? = null
    internal val locationPicker = LocationPickerHost(this)
    internal val locationViewer = LocationViewer(this)
    private val tabPageStates = mutableMapOf<Int, TabPageState>()
    private val bridgeCallContext = ThreadLocal<BridgeCallContext>()
    internal val currentBridgeCallContext: BridgeCallContext? get() = bridgeCallContext.get()
    private val apiBridgeContext: Bridge? get() = currentBridgeCallContext?.bridge

    // App configuration
    private lateinit var appConfig: AppConfig

    // Reference to the MiniApp instance
    private lateinit var miniApp: MiniApp

    // 当前小程序对象，用 Compose state 而非普通 lateinit var 承载：它会在
    // onNewIntent/applyUpdate 里脱离 composition 被重新赋值，普通字段读取不会
    // 建立快照订阅——依赖 miniProgram.* 的 composable 只有在同一次重组里恰好
    // 读了别的会触发失效的 state 时才会跟着更新，这个前提并不总成立。
    private val miniProgramState = mutableStateOf<MiniProgram?>(null)

    // @JvmName 用来避开跟下面已有的 getMiniProgram() 方法（RouteApi.kt 在用）的
    // JVM 签名冲突——不加的话 Kotlin 会给这个属性自动生成同名字节码 getter
    var miniProgram: MiniProgram
        @JvmName("miniProgramValue")
        get() = checkNotNull(miniProgramState.value) { "miniProgram accessed before initialization" }
        set(value) {
            miniProgramState.value = value
        }
    private val isMiniProgramInitialized: Boolean
        get() = miniProgramState.value != null

    // Contact picker for handling contact-related operations
    private lateinit var contactPicker: ContactPicker
    private lateinit var scanCodeLauncher: ScanCodeLauncher

    private var imageChooseCallback: ((List<String>) -> Unit)? = null
    private var messageFileChooseCallback: ((Boolean, List<Uri>) -> Unit)? = null
    private val messageFilePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = messageFileChooseCallback ?: return@registerForActivityResult
        messageFileChooseCallback = null
        if (result.resultCode != Activity.RESULT_OK) {
            callback(false, emptyList())
            return@registerForActivityResult
        }

        val uris = buildList {
            result.data?.clipData?.let { clipData ->
                for (index in 0 until clipData.itemCount) {
                    add(clipData.getItemAt(index).uri)
                }
            }
            result.data?.data?.let(::add)
        }.distinct()
        callback(uris.isNotEmpty(), uris)
    }
    private val bluetoothPermissionCallbacks = mutableListOf<(Boolean) -> Unit>()
    private var bluetoothPermissionRequestInFlight = false
    private val bluetoothPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val granted = result.values.all { it }
        bluetoothPermissionRequestInFlight = false
        val callbacks = bluetoothPermissionCallbacks.toList()
        bluetoothPermissionCallbacks.clear()
        callbacks.forEach { it(granted) }
    }
    private val nearbyWifiPermissionCallbacks = mutableListOf<(Boolean) -> Unit>()
    private var nearbyWifiPermissionRequestInFlight = false
    private val nearbyWifiPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val granted = result.values.all { it }
        nearbyWifiPermissionRequestInFlight = false
        val callbacks = nearbyWifiPermissionCallbacks.toList()
        nearbyWifiPermissionCallbacks.clear()
        callbacks.forEach { it(granted) }
    }
    private data class AuthorizationRequest(
        val permissions: Array<String>,
        val callback: (Boolean) -> Unit,
    )
    private val authorizationPermissionQueue = java.util.ArrayDeque<AuthorizationRequest>()
    private var activeAuthorizationRequest: AuthorizationRequest? = null
    private val authorizationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val request = activeAuthorizationRequest
        activeAuthorizationRequest = null
        request?.callback?.invoke(request.permissions.all { permission ->
            result[permission] == true || ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED
        })
        launchNextAuthorizationRequest()
    }
    private var openSettingsCallback: (() -> Unit)? = null
    private val openSettingsLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        openSettingsCallback?.invoke()
        openSettingsCallback = null
    }
    
    private var adjustBottom = 0.0
    private var embeddedKeyboardHeight = 0
    private var keyboardHeight = 0
    private var receivesKeyboardInsets = false
    var preserveMiniAppOnDestroy = false
    private var pageResourcesReleased = false

    /**
     * 这个页面 Activity 因何而销毁。每个页面都是一个 Activity，onDestroy 既覆盖 navigateBack
     * 这类路由卸载，也覆盖退出小程序时整栈一起 finish——只有前者该派发 Page.onUnload。默认按
     * 路由处理（含系统回收），关栈的一方在 finish() 之前改写它。
     */
    var pageStateTeardownReason = PageStateTeardown.ROUTING

    // 屏幕高度
    private var screenHeight = 0

    private data class TabPageState(
        val index: Int,
        var pathInfo: PathInfo,
        var root: String,
        var configInfo: MergedPageConfig,
        var webView: WebView? = null,
        var bridge: Bridge? = null,
        var nativeOverlay: FrameLayout? = null,
        var nativeComponentHost: NativeComponentHost? = null,
        val webViewReadyCallbacks: MutableList<(WebView) -> Unit> = mutableListOf(),
        var pageReadyCallback: (() -> Unit)? = null,
        var bridgeStarted: Boolean = false,
        // wx.hideHomeButton 按页面（tab）实例记账：后台 tab 的迟到调用只影响自己
        val homeButtonHidden: MutableState<Boolean> = mutableStateOf(false),
        var statusBarVisible: Boolean? = null,
        val navigationBarLoading: MutableState<Boolean> = mutableStateOf(false),
        val alertBeforeUnloadMessage: MutableState<String?> = mutableStateOf(null),
    )


    /**
     * 调整WebView的位置以适应键盘
     * @param bottom 元素到屏幕底部的距离，单位为像素
     */
    fun adjustViewPosition(bottom: Double) {
        if (embedded == null) {
            adjustBottom = bottom * Resources.getSystem().displayMetrics.density
            return
        }
        val caller = currentBridgeCallContext
        runOnUiThread {
            if (pageResourcesReleased || !embedded.isTop(this)) return@runOnUiThread
            val active = getActiveBridge() ?: return@runOnUiThread
            if (caller != null && (active !== caller.bridge || active.resourceLoadId != caller.resourceLoadId)) {
                return@runOnUiThread
            }
            val web = active.options.webview as? MiniProgramWebView ?: return@runOnUiThread
            web.embeddedInputBottom = bottom * resources.displayMetrics.density
            // Focus can move between two HTML inputs without a new inset.
            applyKeyboardOffset(embeddedKeyboardHeight)
        }
    }

    private fun applyKeyboardOffset(height: Int) {
        if (embedded != null) {
            val web = getActiveBridge()?.options?.webview as? MiniProgramWebView ?: return
            val bottom = web.embeddedInputBottom
            web.translationY = if (bottom != null && bottom < height) (bottom - height).toFloat() else 0f
            return
        }
        withWebView { webView ->
            if (adjustBottom > 0 && adjustBottom < height) {
                webView.translationY = (adjustBottom - height).toFloat()
            } else {
                adjustBottom = 0.0
                webView.translationY = 0f
            }
        }
    }

    fun handleChooseMedia(
        type: MediaType,
        count: Int,
        allowAlbum: Boolean,
        allowCamera: Boolean,
        captureOptions: VideoCaptureOptions = VideoCaptureOptions(),
        callback: (List<String>) -> Unit,
    ) {
        // A pending menu owns only its own callback. Install the system picker
        // callback after selection, so replacing a menu cannot lose a newer request.
        fun launchPicker(camera: Boolean) {
            if (embedded != null && (!embedded.isTop(this) || imageChooseCallback != null)) {
                callback(emptyList())
                return
            }
            imageChooseCallback = callback
            videoCaptureOptions.value = captureOptions
            if (camera) openSystemCamera(type) else openSystemGallery(type, count)
        }
        if (allowCamera != allowAlbum) {
            if (embedded == null) launchPicker(allowCamera) else runOnUiThread { launchPicker(allowCamera) }
        } else {
            showActionSheet(listOf("拍摄", "从相册选择")) { index ->
                when (index) {
                    0 -> launchPicker(true)
                    1 -> launchPicker(false)
                    -1 -> if (embedded != null) callback(emptyList())
                }
            }
        }
    }

    fun handleChooseMessageFile(
        intent: Intent,
        callback: (Boolean, List<Uri>) -> Unit,
    ): Boolean {
        if (messageFileChooseCallback != null) return false
        messageFileChooseCallback = callback
        return try {
            messageFilePickerLauncher.launch(intent)
            true
        } catch (_: Exception) {
            messageFileChooseCallback = null
            false
        }
    }

    fun showActionSheet(
        options: List<String>,
        itemColor: String = "#000000",
        alertText: String = "",
        callback: (Int) -> Unit,
    ) {
        val request = SheetRequest(options, itemColor, alertText, callback)
        if (embedded == null) {
            actionSheet.value = request
            return
        }
        runOnUiThread {
            if (pageResourcesReleased || !embedded.isTop(this)) {
                callback(-1)
                return@runOnUiThread
            }
            val previous = actionSheet.value
            actionSheet.value = request
            previous?.callback?.invoke(-1)
        }
    }

    fun handleAddContact(callback: (Boolean) -> Unit) {
        contactPicker.handleAddContact(callback)
    }

    fun handleChooseContact(callback: (Boolean, JSONObject) -> Unit) {
        contactPicker.handleChooseContact(callback)
    }

    fun handleScanCode(options: ScanCodeOptions, callback: (Boolean, JSONObject) -> Unit) {
        runOnUiThread {
            if (embedded != null && (pageResourcesReleased || !embedded.isActive(this))) {
                callback(false, JSONObject().put("errMsg", "cancel"))
            } else {
                scanCodeLauncher.launch(options, callback)
            }
        }
    }

    fun handleBluetoothPermission(callback: (Boolean) -> Unit) {
        val permissions = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
            )
        }
        if (permissions.all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }) {
            callback(true)
            return
        }
        bluetoothPermissionCallbacks.add(callback)
        if (bluetoothPermissionRequestInFlight) return
        bluetoothPermissionRequestInFlight = true
        bluetoothPermissionLauncher.launch(permissions)
    }

    fun handleNearbyWifiPermission(callback: (Boolean) -> Unit) {
        val permissions = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            arrayOf(
                Manifest.permission.NEARBY_WIFI_DEVICES,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
            )
        } else {
            arrayOf(
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
            )
        }
        if (permissions.all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }) {
            callback(true)
            return
        }
        nearbyWifiPermissionCallbacks.add(callback)
        if (nearbyWifiPermissionRequestInFlight) return
        nearbyWifiPermissionRequestInFlight = true
        nearbyWifiPermissionLauncher.launch(permissions)
    }

    fun handleAuthorization(permissions: Array<String>, callback: (Boolean) -> Unit) {
        authorizationPermissionQueue.addLast(AuthorizationRequest(permissions, callback))
        launchNextAuthorizationRequest()
    }

    private fun launchNextAuthorizationRequest() {
        if (activeAuthorizationRequest != null) return
        val request = authorizationPermissionQueue.pollFirst() ?: return
        if (request.permissions.isEmpty() || request.permissions.all {
                ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
            }) {
            request.callback(true)
            launchNextAuthorizationRequest()
            return
        }
        activeAuthorizationRequest = request
        authorizationPermissionLauncher.launch(request.permissions)
    }

    fun handleOpenAppSettings(callback: () -> Unit): Boolean {
        if (openSettingsCallback != null) return false
        openSettingsCallback = callback
        return runCatching {
            openSettingsLauncher.launch(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", packageName, null)
            })
            true
        }.getOrElse {
            openSettingsCallback = null
            false
        }
    }

    private fun openSystemGallery(type: MediaType, maxCount: Int) {
        // Set the maximum number of images that can be selected
        maxImageCount.intValue = maxCount
        // Show the MediaPicker UI
        mediaType.value = type
    }

    private fun openSystemCamera(type: MediaType) {
        mediaType.value = if (type == MediaType.VIDEO) MediaType.CAMERA_VIDEO else MediaType.CAMERA
    }


    fun getSoftKeyboardHeight(rootView: View, callback: (Int) -> Unit) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            rootView.setOnApplyWindowInsetsListener { _, insets ->
                // 获取软键盘的高度（px）
                val imeHeight = insets.getInsets(WindowInsets.Type.ime()).bottom
                callback(imeHeight)
                insets // 返回 insets 以保持默认行为
            }
        } else {
            ViewCompat.setOnApplyWindowInsetsListener(rootView) { _, insets ->
                val imeHeight = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                callback(imeHeight)
                insets
            }
        }
    }

    private fun publishKeyboardHeight(height: Int) {
        if (height == keyboardHeight || !isMiniProgramInitialized) return
        val jsCore = miniApp.peekJsCore(miniProgram.appId) ?: return
        keyboardHeight = height
        jsCore.postMessage("keyboardHeightChange", JSONObject().put("height", height))
    }

    private var initializationJob: kotlinx.coroutines.Job? = null
    private var destroyedByHost = false

    fun onCreate(program: MiniProgram, channel: String?, rootView: View): Boolean {
        eventChannelId = channel
        // 获取屏幕高度
        screenHeight = resources.displayMetrics.heightPixels

        // 设置键盘监听
        fun keyboardChanged(keyBoardHeight: Int) {
            if (receivesKeyboardInsets && isMiniProgramForeground()) {
                publishKeyboardHeight((keyBoardHeight / resources.displayMetrics.density).roundToInt())
            }
            applyKeyboardOffset(keyBoardHeight)
        }
        if (embedded == null) getSoftKeyboardHeight(rootView, ::keyboardChanged)
        else rootView.observeEmbeddedKeyboard(this) { height, focused ->
            if (!focused) (getActiveBridge()?.options?.webview as? MiniProgramWebView)?.resetEmbeddedInput()
            embeddedKeyboardHeight = height
            keyboardChanged(height)
        }

        // Get MiniApp instance and JsCore for this MiniProgram
        try {
            miniApp = MiniApp.getInstance()
            miniProgram = program
            activityRegistry.register(miniProgram.appId, this)
            pendingLaunches.remove(miniProgram.appId)
            LogUtils.d(
                tag,
                "Successfully obtained MiniApp instance and JsCore for appId: ${miniProgram.appId}"
            )
        } catch (e: Exception) {
            LogUtils.e(tag, "Failed to get MiniApp instance or JsCore: ${e.message}")
            destroyedByHost = true
            preserveMiniAppOnDestroy = true
            pendingLaunches.remove(program.appId)
            if (isTaskRoot) finishAndRemoveTask() else finish()
            return false
        }

        contactPicker = ContactPicker(hostActivity, this)
        scanCodeLauncher = ScanCodeLauncher(hostActivity, this)
        pageLifecycle?.currentState = Lifecycle.State.CREATED
        return true
    }

    @Composable
    fun Content() {
        if (embedded != null) {
            DiminaAndroidTheme {
                Box(Modifier.fillMaxSize()) {
                    DiminaContent(miniProgram, isLoading, Modifier.fillMaxSize())
                    embeddedPreview.value?.let { preview ->
                        preview.Content(this@DiminaPage) {
                            if (embeddedPreview.value === preview) embeddedPreview.value = null
                        }
                    }
                    val alert = pendingAlertBeforeUnloadMessage.value
                    val failed = pageLoadFailed.value
                    if (failed || alert != null) {
                        Box(Modifier.fillMaxSize().background(Color(0x80000000)).clickable { },
                            contentAlignment = Alignment.Center) {
                            ModalContent(
                                title = "",
                                content = if (failed) stringResource(R.string.dimina_page_load_failed) else alert.orEmpty(),
                                showCancel = !failed, cancelText = "取消", cancelColor = Color.Black,
                                confirmText = if (failed) stringResource(if (miniProgram.root) R.string.dimina_close_program
                                    else R.string.dimina_return_to_previous_page) else "确定",
                                confirmColor = Color(0xFF576B95),
                                onCancel = { pendingAlertBeforeUnloadMessage.value = null },
                                onConfirm = {
                                    pendingAlertBeforeUnloadMessage.value = null
                                    if (failed) leaveFailedPage() else {
                                        clearActivePageAlertBeforeUnloadMessage()
                                        performUserBack()
                                    }
                                },
                            )
                        }
                    }
                }
            }
            return
        }
        DiminaAndroidTheme {
            val pageBackgroundColor = parseCssColor(backgroundColor.value)
            Scaffold(
                modifier = Modifier.fillMaxSize(),
                containerColor = pageBackgroundColor
            ) { innerPadding ->
                DiminaContent(
                    miniProgram = miniProgram,
                    isLoading = isLoading,
                    modifier = Modifier
                        .background(pageBackgroundColor)
                        .padding(
                            0.dp,
                            0.dp,
                            0.dp,
                            innerPadding.calculateBottomPadding()
                        )
                )
            }
        }
    }

    fun startLoading() {
        // 使用协程初始化JS引擎并加载小程序
        initializationJob = CoroutineScope(Dispatchers.Main).launch {
            initialize()
        }
    }

    fun onNewIntent(intent: Intent, program: MiniProgram) {
        if (destroyedByHost || isFinishing || isDestroyed || !isMiniProgramInitialized) return

        if (program.appId != miniProgram.appId || program.root != miniProgram.root) {
            return
        }

        hostActivity.intent = intent
        miniProgram = program
        if (program.root) {
            miniApp.setPendingAppShowOptions(
                program.appId, MiniProgramEntryOptions.from(program, getLaunchReferrerInfo()),
            )
            if (visibilityTracker.isForeground(program.appId)) {
                dispatchMiniProgramShow()
            }
        }
        val url = program.path ?: return
        if (!::appConfig.isInitialized) {
            return
        }

        // 若这个 Activity 实例被复用（intent 落到已存在的顶层实例）：全部页面实例作废，
        // 页面级 hideHomeButton 标记随之重置（TabPageState 会被 switchTab/updatePath 复用，
        // 不重置会把旧页面实例的隐藏标记带进新页面）
        homeButtonHiddenForPage.value = false
        navigationBarLoadingForPage.value = false
        alertBeforeUnloadForPage.value = null
        tabPageStates.values.forEach {
            it.homeButtonHidden.value = false
            it.statusBarVisible = null
            it.navigationBarLoading.value = false
            it.alertBeforeUnloadMessage.value = null
        }

        if (isTabBarPageUrl(url)) {
            switchTab(url)
        } else {
            updatePath(url)
        }
    }


    /**
     * Create and initialize the QuickJS engine after UI setup
     */
    private suspend fun initialize() {
        // 在IO线程中执行耗时操作
        withContext(Dispatchers.IO) {
            // 1.解压小程序资源包 jsApp
            val appId = miniProgram.appId
            try {
                // jsapp uses its own version and extracted-file readiness. The host-app
                // update marker is shared with JSSDK and is therefore not a safe gate.
                val shouldExtract = if (miniProgram.root) {
                    val localVersion = VersionUtils.getAppVersion(appId)
                    BundledResourcePolicy.shouldExtract(
                        bundledVersion = miniProgram.versionCode,
                        hostManaged = RemoteUpdateManager.getAppVersionInfo(applicationContext, appId)?.optBoolean("hostManaged") == true,
                        installedVersion = localVersion,
                        requiredResourcePresent =
                            findAppConfigFile("jsapp/$appId") != null &&
                                File(filesDir, "jsapp/$appId/main/logic.js").isFile,
                    )
                } else false

                if (shouldExtract) {
                    if (Utils.unzipAssets(
                            this@DiminaPage,
                            "jsapp/$appId/$appId.zip",
                            "jsapp/$appId",
                            requiredPaths = listOf(
                                "main/app-config.json",
                                "main/logic.js",
                            ),
                        )
                    ) {
                        VersionUtils.setAppVersion(appId, miniProgram.versionCode)
                        LogUtils.d(tag, "Mini program extraction completed successfully")
                    } else {
                        LogUtils.e(tag, "Failed to extract mini program for appId: $appId")
                    }
                }

                val hasRunnablePackage =
                    findAppConfigFile("jsapp/$appId") != null &&
                        File(filesDir, "jsapp/$appId/main/logic.js").isFile
                if (!hasRunnablePackage) {
                    miniProgram = RemoteUpdateManager.installInitialPackage(
                        applicationContext,
                        miniProgram,
                    )
                    LogUtils.d(tag, "Installed initial mini program package from manifest")
                }
            } catch (e: Exception) {
                if (e !is kotlinx.coroutines.CancellationException) {
                    RuntimeDiagnostics.launch("launch-failed", appId, miniProgram.path, failure = "app-package")
                }
                LogUtils.e(tag, "Error preparing mini program resources: ${e.message}")
                withContext(Dispatchers.Main) { finish() }
                return@withContext
            }

            // 2.读取配置文件 - Only after extraction is complete
            try {
                val config = readAppConfig("jsapp/$appId")
                if (config == null) {
                    RuntimeDiagnostics.launch("launch-failed", appId, miniProgram.path, failure = "app-config")
                    LogUtils.e(tag, "Failed to read app config for appId: $appId")
                    withContext(Dispatchers.Main) { finish() }
                    return@withContext
                }
                appConfig = config
                // app.json's `networkTimeout.connectSocket` is this mini program's default
                // connect timeout; the WebSocket state machine needs it before any connectSocket
                // call can land, so it is published as soon as the config is parsed.
                com.didi.dimina.api.network.WebSocketManager.shared.updateNetworkTimeout(
                    appId,
                    config.app.networkTimeout?.connectSocket,
                )
                LogUtils.d(tag, "Successfully loaded app config")
                RuntimeDiagnostics.launch("config-loaded", appId, miniProgram.path)
            } catch (e: Exception) {
                RuntimeDiagnostics.launch("launch-failed", appId, miniProgram.path, failure = "app-config")
                LogUtils.e(tag, "Error reading app config: ${e.message}")
                withContext(Dispatchers.Main) { finish() }
                return@withContext
            }

            // 3.读取页面配置
            val entryPagePath =
                (if (appConfig.app.runtimeType == "game") null else miniProgram.path)
                    ?: getDefaultEntryPagePath() ?: run {
                    RuntimeDiagnostics.launch("launch-failed", appId, failure = "entry-page")
                    withContext(Dispatchers.Main) { finish() }
                    return@withContext
                }
            val pathInfo = Utils.queryPath(entryPagePath)
            val pageConfig = appConfig.modules[pathInfo.pagePath]
            val mergedPageConfig = Utils.mergePageConfig(appConfig.app, pageConfig)

            // 切换到主线程设置UI
            withContext(Dispatchers.Main) {
                // 4.设置标题栏以及状态栏颜色模式
                tabBarConfigState.value = appConfig.app.tabBar
                resetTabBarDynamicState(appConfig.app.tabBar)
                val initialTabIndex = getTabBarIndex(pathInfo.pagePath)
                useTabBarContainer.value = miniProgram.root && initialTabIndex >= 0
                syncTabBarState(pathInfo.pagePath)
                setInitialStyle(mergedPageConfig)

                if (useTabBarContainer.value) {
                    ensureTabLoaded(initialTabIndex, pathInfo)
                } else {
                    withWebView { webView ->
                        // 5.创建通信 bridge
                        val entryPageBridge = createBridge(
                            BridgeOptions(
                                pathInfo = pathInfo,
                                scene = miniProgram.scene,
                                jscore = miniApp.getJsCore(appId, this@DiminaPage),
                                webview = webView,
                                isRoot = miniProgram.root,
                                root = pageConfig?.root ?: "main",
                                appId = miniProgram.appId,
                                runtimeType = appConfig.app.runtimeType,
                                pages = appConfig.app.pages,
                                configInfo = mergedPageConfig,
                                referrerInfo = getLaunchReferrerInfo(),
                            )
                        )
                        entryPageBridge.eventChannelId = eventChannelId
                        // Add bridge to MiniApp's bridge list for this appId
                        miniApp.addBridge(miniProgram.appId, entryPageBridge)

                        withWebViewPageLoaded {
                            LogUtils.d(tag, "Page loaded, starting bridge")
                            entryPageBridge.start()
                        }
                    }
                }
            }
        }


    }

    private fun createBridge(options: BridgeOptions, setAsActive: Boolean = true): Bridge {
        val bridge = Bridge(options = options, page = this)
        bridge.init()
        if (setAsActive) {
            this.bridge = bridge
        }
        miniApp.startUpdateCheckIfNeeded(applicationContext, miniProgram)
        reconcileAppVisibilityWithCore()
        return bridge
    }


    private fun setInitialStyle(config: MergedPageConfig, tabStatusBarVisible: Boolean? = null) {
        applyStatusBarVisibility(tabStatusBarVisible ?: appConfig.app.initialStatusBarVisible)
        // Set navigation bar visibility based on navigationStyle
        showNavigationBar.value = embedded == null && config.navigationStyle != "custom"

        // hideHomeButton() 只隐藏调用它的那个页面的 home 按钮；这个 Activity 背后
        // 的页面身份一变就会重置
        homeButtonHiddenForPage.value = false
        navigationBarLoadingForPage.value = false
        alertBeforeUnloadForPage.value = null
        homeButtonForcedByConfig.value = config.homeButton

        // Set navigation bar title
        navigationBarTitle.value = config.navigationBarTitleText

        // Set navigation bar background color
        navigationBarBackgroundColor.value = config.navigationBarBackgroundColor

        // Set page background color
        backgroundColor.value = config.backgroundColor

        updateSystemNavigationBarColor(config.backgroundColor)
        updateWebViewBackgroundColor(config.backgroundColor)

        // Update status bar style based on text style
        this.updateActionColorStyle(config.navigationBarTextStyle)
    }

    private fun parseCssColor(value: String, fallback: Color = Color.White): Color {
        return try {
            Color(value.toColorInt())
        } catch (_: Exception) {
            fallback
        }
    }

    private fun updateSystemNavigationBarColor(color: String) {
        if (embedded != null) return
        val navigationBarColor = parseCssColor(color)
        @Suppress("DEPRECATION")
        window.navigationBarColor = navigationBarColor.toArgb()
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightNavigationBars =
            isLightColor(navigationBarColor)
    }

    private fun updateWebViewBackgroundColor(color: String) {
        val backgroundColor = parseCssColor(color).toArgb()
        val activeWebView = getWebViewForBridge(apiBridgeContext)
        val activeHost = if (activeWebView != null) {
            tabPageStates.values.firstOrNull { it.webView === activeWebView }?.nativeComponentHost
                ?: nativeComponentHost.takeIf { webView === activeWebView }
        } else nativeComponentHost
        activeHost?.let {
            it.updatePageBackgroundColor(backgroundColor)
            return
        }
        if (activeWebView != null) {
            activeWebView.setBackgroundColor(backgroundColor)
        } else {
            withWebView { webView ->
                webView.setBackgroundColor(backgroundColor)
            }
        }
    }

    private fun isLightColor(color: Color): Boolean {
        val argb = color.toArgb()
        val red = android.graphics.Color.red(argb)
        val green = android.graphics.Color.green(argb)
        val blue = android.graphics.Color.blue(argb)
        return (red * 299 + green * 587 + blue * 114) / 1000 > 128
    }

    private fun isWhiteNavigationTextStyle(color: String): Boolean {
        return when (color.trim().lowercase()) {
            "white", "#fff", "#ffffff", "#ffffffff" -> true
            else -> false
        }
    }

    fun isTabBarPageUrl(url: String): Boolean {
        if (!::appConfig.isInitialized) {
            return false
        }
        return getTabBarIndex(Utils.queryPath(url).pagePath) >= 0
    }

    internal fun hasRoutePageUrl(url: String): Boolean =
        ::appConfig.isInitialized && appConfig.hasRoutePage(Utils.queryPath(url).pagePath)

    /**
     * 导航栏「返回首页」按钮的显示判据（微信真机实测语义）：默认导航栏 + 未被
     * hideHomeButton 隐藏 + 当前页非应用首页 + 非 tabBar 页（这两条排除
     * homeButton: true 也不能突破），且满足其一：页面栈栈底（自动规则），
     * 或页面配置 homeButton: true（此时与返回箭头并存显示）
     */
    private fun shouldShowHomeButton(): Boolean {
        if (!::appConfig.isInitialized) {
            return false
        }
        if (!showNavigationBar.value || activePageHomeButtonHidden()) {
            return false
        }
        // 归一化前导斜杠再比较：currentPagePath 可能来自宿主直启 path，
        // entryPagePath 来自配置，两者写法不受控
        val pagePath = currentPagePath.value.trimStart('/')
        if (pagePath.isEmpty() || pagePath == getDefaultEntryPagePath()?.trimStart('/')) {
            return false
        }
        if (getTabBarIndex(pagePath) >= 0) {
            return false
        }
        return miniProgram.root || homeButtonForcedByConfig.value
    }

    /**
     * 当前可见页面的 hideHomeButton 标记：tab 容器下读当前选中 tab 自己的标记，
     * 非 tab 根页面读 activity 级标记（一个 Activity 只承载一个非 tab 页，
     * redirectTo/reLaunch 换页时在 setInitialStyle 重置）
     */
    private fun activePageHomeButtonHidden(): Boolean {
        if (useTabBarContainer.value) {
            tabPageStates[selectedTabIndex.intValue]?.let { return it.homeButtonHidden.value }
        }
        return homeButtonHiddenForPage.value
    }

    /**
     * 隐藏调用页的返回首页按钮（wx.hideHomeButton）。经 apiBridgeContext 归属调用方：
     * tab 页标记在自己的 TabPageState 上——后台 tab 的迟到调用不会隐藏当前可见 tab 的按钮
     */
    fun hideHomeButton() {
        val caller = apiBridgeContext
        if (caller != null) {
            tabPageStates.values.firstOrNull { it.bridge === caller }?.let { state ->
                state.homeButtonHidden.value = true
                return
            }
        }
        homeButtonHiddenForPage.value = true
    }

    private fun activePageNavigationBarLoading(): Boolean {
        if (useTabBarContainer.value) {
            tabPageStates[selectedTabIndex.intValue]?.let { return it.navigationBarLoading.value }
        }
        return navigationBarLoadingForPage.value
    }

    private fun activePageAlertBeforeUnloadMessage(): String? {
        if (useTabBarContainer.value) {
            tabPageStates[selectedTabIndex.intValue]?.let { return it.alertBeforeUnloadMessage.value }
        }
        return alertBeforeUnloadForPage.value
    }

    private fun clearActivePageAlertBeforeUnloadMessage() {
        if (useTabBarContainer.value) {
            tabPageStates[selectedTabIndex.intValue]?.let {
                it.alertBeforeUnloadMessage.value = null
                return
            }
        }
        alertBeforeUnloadForPage.value = null
    }

    fun showNavigationBarLoading() {
        val caller = apiBridgeContext
        if (caller != null) {
            tabPageStates.values.firstOrNull { it.bridge === caller }?.let { state ->
                state.navigationBarLoading.value = true
                return
            }
        }
        navigationBarLoadingForPage.value = true
    }

    fun hideNavigationBarLoading() {
        val caller = apiBridgeContext
        if (caller != null) {
            tabPageStates.values.firstOrNull { it.bridge === caller }?.let { state ->
                state.navigationBarLoading.value = false
                return
            }
        }
        navigationBarLoadingForPage.value = false
    }

    fun enableAlertBeforeUnload(message: String) {
        val caller = apiBridgeContext
        if (caller != null) {
            tabPageStates.values.firstOrNull { it.bridge === caller }?.let { state ->
                state.alertBeforeUnloadMessage.value = message
                return
            }
        }
        alertBeforeUnloadForPage.value = message
    }

    fun disableAlertBeforeUnload() {
        val caller = apiBridgeContext
        if (caller != null) {
            tabPageStates.values.firstOrNull { it.bridge === caller }?.let { state ->
                state.alertBeforeUnloadMessage.value = null
                return
            }
        }
        alertBeforeUnloadForPage.value = null
    }

    private fun performUserBack() {
        when {
            !miniProgram.root -> finish()
            embedded != null && miniProgram.openerAppId != null -> exitMiniProgram()
            else -> hideMiniProgram()
        }
    }

    internal enum class NativeOverlay { SCANNER, MAP, MODAL }

    private val overlayOrder = mutableListOf<NativeOverlay>()

    internal fun overlayShown(overlay: NativeOverlay) {
        if (embedded == null) return
        overlayOrder.remove(overlay)
        overlayOrder.add(overlay)
    }

    internal fun dismissEmbeddedOverlay(): Boolean {
        // Native surfaces are added above Compose in presentation order. They
        // can also have been dismissed by touch since the last Back.
        for (overlay in overlayOrder.asReversed()) {
            when (overlay) {
                NativeOverlay.SCANNER -> if (scanCodeLauncher.dismissPanel()) return true
                NativeOverlay.MAP -> if (locationPicker.isOpen || locationViewer.isOpen) {
                    dismissLocationDialogs()
                    return true
                }
                NativeOverlay.MODAL -> if (embeddedInteractions?.dismissModalOnBack() == true) return true
            }
        }
        // The sheet is drawn above the preview, including its own Save menu.
        if (actionSheet.value != null) {
            dismissActionSheet(-1)
            return true
        }
        if (pendingAlertBeforeUnloadMessage.value != null) {
            pendingAlertBeforeUnloadMessage.value = null
            return true
        }
        if (embeddedPreview.value != null) {
            embeddedPreview.value = null
            return true
        }
        return false
    }

    private fun dismissActionSheet(index: Int, request: SheetRequest? = actionSheet.value) {
        if (request == null || actionSheet.value !== request) return
        actionSheet.value = null
        request.callback(index)
    }

    private fun clearEmbeddedOverlays() {
        if (embedded == null) return
        pendingAlertBeforeUnloadMessage.value = null
        dismissActionSheet(-1)
        embeddedPreview.value = null
        scanCodeLauncher.releasePage()
        embeddedInteractions?.releasePage()
    }

    fun handleUserBackPress() {
        val alertMessage = activePageAlertBeforeUnloadMessage()
        if (!alertMessage.isNullOrEmpty()) {
            pendingAlertBeforeUnloadMessage.value = alertMessage
            return
        }
        performUserBack()
    }

    fun pageStackSize(): Int = activityRegistry.snapshot(miniProgram.appId).size

    fun navigateBack(delta: Int = 1): Boolean =
        activityRegistry.navigateBack(miniProgram.appId, delta) { activity ->
            activity.runOnUiThread {
                activity.preserveMiniAppOnDestroy = true
                activity.finish()
            }
        }

    fun switchTab(url: String): Boolean {
        if (!::appConfig.isInitialized) {
            return false
        }

        val pathInfo = Utils.queryPath(url)
        val targetIndex = getTabBarIndex(pathInfo.pagePath)
        if (targetIndex < 0) {
            return false
        }

        if (embedded != null) {
            runOnUiThread {
                if (!embedded.isTop(this)) return@runOnUiThread
                val pages = activityRegistry.snapshot(miniProgram.appId)
                val root = pages.firstOrNull()
                if (root == null || !root.miniProgram.root) {
                    relaunchStack(url)
                    return@runOnUiThread
                }
                // Popping a card resumes its root synchronously. Select the
                // destination first so the outgoing tab never briefly reappears.
                root.switchTabInRoot(targetIndex, pathInfo)
                if (root !== this) navigateBack(pages.size - 1)
            }
            return true
        }

        if (!miniProgram.root) {
            // CLEAR_TOP 按 Activity 组件匹配，清不掉共享同一 DiminaActivity 类的下层
            // 实例；改用 activityRegistry 精确找到 root 实例并同进程直接调用它的
            // switchTab，不需要任何 Intent flag
            val root = activityRegistry.closeAllExcept(
                miniProgram.appId,
                keep = { it.miniProgram.root },
            ) { activity ->
                activity.preserveMiniAppOnDestroy = true
                activity.finish()
            }
            if (root != null) {
                root.runOnUiThread {
                    root.switchTab(url)
                }
            } else {
                // 异常态：栈里没有 root 实例（如宿主直启非 tab 内页），退化为清栈重启
                relaunchStack(url)
            }
            return true
        }

        runOnUiThread {
            switchTabInRoot(targetIndex, pathInfo)
        }
        return true
    }

    private fun switchTabInRoot(targetIndex: Int, pathInfo: PathInfo) {
        val previousIndex = selectedTabIndex.intValue
        val previousBridge = getActiveBridge()
        val wasUsingTabBarContainer = useTabBarContainer.value
        val tabChanged = !wasUsingTabBarContainer || previousIndex != targetIndex

        useTabBarContainer.value = true
        ensureTabLoaded(targetIndex, pathInfo)
        val targetState = tabPageStates[targetIndex] ?: return
        if (tabChanged) {
            dismissLocationDialogs()
            clearEmbeddedOverlays()
        }

        if (!wasUsingTabBarContainer && previousBridge != null) {
            miniApp.removeBridge(miniProgram.appId, previousBridge)?.destroy()
            webView = null
            bridge = null
            nativeOverlay = null
            nativeComponentHost = null
        } else if (previousIndex != targetIndex) {
            previousBridge?.pageHide()
        }

        selectedTabIndex.intValue = targetIndex
        currentPagePath.value = targetState.pathInfo.pagePath
        setInitialStyle(targetState.configInfo, targetState.statusBarVisible)
        activateTabState(targetIndex)

        targetState.bridge?.let { targetBridge ->
            // 从详情页切回缓存 tab 时先同步页面栈。嵌入页由出栈后的 onResume 恢复可见性。
            targetBridge.notifyTabSwitch()
            if (tabChanged && (embedded == null || embedded.isActive(this))) {
                targetBridge.pageShow()
                targetBridge.notifyViewport()
            }
        }
    }

    private fun ensureTabLoaded(index: Int, pathInfo: PathInfo? = null): TabPageState? {
        val tabBarConfig = appConfig.app.tabBar ?: return null
        val tabItem = tabBarConfig.list.getOrNull(index) ?: return null
        val resolvedPathInfo = pathInfo ?: Utils.queryPath(tabItem.pagePath)
        val pageConfig = appConfig.modules[resolvedPathInfo.pagePath]
        val mergedPageConfig = Utils.mergePageConfig(appConfig.app, pageConfig)
        val state = tabPageStates.getOrPut(index) {
            TabPageState(
                index = index,
                pathInfo = resolvedPathInfo,
                root = pageConfig?.root ?: "main",
                configInfo = mergedPageConfig,
            )
        }

        state.pathInfo = resolvedPathInfo
        state.root = pageConfig?.root ?: "main"
        state.configInfo = mergedPageConfig

        if (!loadedTabIndices.value.contains(index)) {
            loadedTabIndices.value = loadedTabIndices.value + index
        }
        return state
    }

    private fun activateTabState(index: Int) {
        val state = tabPageStates[index] ?: return
        webView = state.webView
        bridge = state.bridge
        nativeOverlay = state.nativeOverlay
        nativeComponentHost = state.nativeComponentHost
    }

    internal fun getActiveBridge(): Bridge? {
        if (useTabBarContainer.value) {
            return tabPageStates[selectedTabIndex.intValue]?.bridge ?: bridge
        }
        return bridge
    }

    internal fun isInteractivePageWebView(source: WebView): Boolean =
        !pageResourcesReleased && !isFinishing && !isDestroyed && isMiniProgramForeground() &&
            lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) &&
            getActiveBridge()?.options?.webview === source

    private fun getWebViewForBridge(sourceBridge: Bridge?): WebView? {
        if (sourceBridge != null) {
            tabPageStates.values.firstOrNull { it.bridge === sourceBridge }?.webView?.let {
                return it
            }
            if (bridge === sourceBridge) {
                return webView
            }
        }
        return if (useTabBarContainer.value) {
            tabPageStates[selectedTabIndex.intValue]?.webView ?: webView
        } else {
            webView
        }
    }

    /**
     * Cancels the touch stream owned by the WebView that invoked the current API.
     *
     * A modal can be requested while that WebView is still handling a gesture.
     * Adding a view above it does not retarget an existing Android touch stream,
     * so the WebView must receive ACTION_CANCEL before the modal is mounted.
     */
    fun cancelActiveWebViewTouch() {
        val targetWebView = getWebViewForBridge(apiBridgeContext) ?: return
        runOnUiThread {
            val eventTime = SystemClock.uptimeMillis()
            val cancelEvent = MotionEvent.obtain(
                eventTime,
                eventTime,
                MotionEvent.ACTION_CANCEL,
                0f,
                0f,
                0,
            )
            try {
                targetWebView.dispatchTouchEvent(cancelEvent)
            } finally {
                cancelEvent.recycle()
            }
        }
    }

    private fun syncTabBarState(pagePath: String) {
        currentPagePath.value = pagePath
        val tabIndex = getTabBarIndex(pagePath)
        if (tabIndex >= 0) {
            selectedTabIndex.intValue = tabIndex
        }
    }

    private fun getTabBarIndex(pagePath: String): Int {
        // 两侧都归一化前导斜杠：pagePath 可能来自宿主直启 path 或 config，
        // tabBar.list 的 pagePath 也是配置值，写法不受控
        val normalized = pagePath.trimStart('/')
        return appConfig.app.tabBar?.list?.indexOfFirst { item ->
            item.pagePath.trimStart('/') == normalized
        } ?: -1
    }

    private fun resetTabBarDynamicState(config: TabBarConfig?) {
        val listLength = config?.list?.size ?: 0
        tabBarVisible.value = true
        tabBarBadges.value = List(listLength) { "" }
        tabBarRedDots.value = List(listLength) { false }
    }

    fun getTabBarItemCount(): Int {
        val stateCount = tabBarConfigState.value?.list?.size ?: 0
        if (stateCount > 0) {
            return stateCount
        }
        if (!::appConfig.isInitialized) {
            return 0
        }
        return appConfig.app.tabBar?.list?.size ?: 0
    }

    fun setTabBarStyle(
        color: String?,
        selectedColor: String?,
        backgroundColor: String?,
        borderStyle: String?,
    ) {
        runOnUiThread {
            val config = tabBarConfigState.value ?: return@runOnUiThread
            val safeBorderStyle = if (borderStyle == "black" || borderStyle == "white") {
                borderStyle
            } else {
                null
            }
            tabBarConfigState.value = config.copy(
                color = color ?: config.color,
                selectedColor = selectedColor ?: config.selectedColor,
                backgroundColor = backgroundColor ?: config.backgroundColor,
                borderStyle = safeBorderStyle ?: config.borderStyle,
            )
        }
    }

    fun setTabBarItem(
        index: Int,
        text: String?,
        iconPath: String?,
        selectedIconPath: String?,
    ) {
        runOnUiThread {
            val config = tabBarConfigState.value ?: return@runOnUiThread
            val oldItem = config.list.getOrNull(index) ?: return@runOnUiThread
            val newList = config.list.toMutableList()
            newList[index] = TabBarItem(
                pagePath = oldItem.pagePath,
                iconPath = iconPath ?: oldItem.iconPath,
                selectedIconPath = selectedIconPath ?: oldItem.selectedIconPath,
                text = text ?: oldItem.text,
            )
            tabBarConfigState.value = config.copy(list = newList)
        }
    }

    fun showTabBar() {
        runOnUiThread {
            tabBarVisible.value = true
        }
    }

    fun hideTabBar() {
        runOnUiThread {
            tabBarVisible.value = false
        }
    }

    fun setTabBarBadge(index: Int, text: String) {
        runOnUiThread {
            val listLength = getTabBarItemCount()
            val badges = normalizedBadgeList(listLength).toMutableList()
            val redDots = normalizedRedDotList(listLength).toMutableList()
            if (index in badges.indices) {
                badges[index] = text
                redDots[index] = false
                tabBarBadges.value = badges
                tabBarRedDots.value = redDots
            }
        }
    }

    fun removeTabBarBadge(index: Int) {
        runOnUiThread {
            val listLength = getTabBarItemCount()
            val badges = normalizedBadgeList(listLength).toMutableList()
            if (index in badges.indices) {
                badges[index] = ""
                tabBarBadges.value = badges
            }
        }
    }

    fun showTabBarRedDot(index: Int) {
        runOnUiThread {
            val listLength = getTabBarItemCount()
            val badges = normalizedBadgeList(listLength).toMutableList()
            val redDots = normalizedRedDotList(listLength).toMutableList()
            if (index in redDots.indices) {
                redDots[index] = true
                badges[index] = ""
                tabBarBadges.value = badges
                tabBarRedDots.value = redDots
            }
        }
    }

    fun hideTabBarRedDot(index: Int) {
        runOnUiThread {
            val listLength = getTabBarItemCount()
            val redDots = normalizedRedDotList(listLength).toMutableList()
            if (index in redDots.indices) {
                redDots[index] = false
                tabBarRedDots.value = redDots
            }
        }
    }

    private fun normalizedBadgeList(listLength: Int): List<String> {
        return List(listLength) { index -> tabBarBadges.value.getOrElse(index) { "" } }
    }

    private fun normalizedRedDotList(listLength: Int): List<Boolean> {
        return List(listLength) { index -> tabBarRedDots.value.getOrElse(index) { false } }
    }

    private fun tabWebViewIdentifier(index: Int): String {
        val pagePath = appConfig.app.tabBar?.list?.getOrNull(index)?.pagePath ?: "unknown"
        return "tab_${miniProgram.appId}_${index}_${pagePath}"
    }

    fun setNavigationBarTitle(title: String) {
        navigationBarTitle.value = title
    }

    // 在主线程重新核对页面身份。redirectTo 会复用 Bridge，但会更换 resourceLoadId。
    internal fun setPageStatusBarVisible(caller: BridgeCallContext, visible: Boolean): Boolean {
        if (isDestroyed || isFinishing || pageResourcesReleased ||
            caller.resourceLoadId == null || caller.bridge.resourceLoadId != caller.resourceLoadId
        ) return false
        if (useTabBarContainer.value) {
            val tab = tabPageStates.values.firstOrNull { it.bridge === caller.bridge } ?: return false
            if (tab.index == selectedTabIndex.intValue) applyStatusBarVisibility(visible)
            tab.statusBarVisible = visible
        } else {
            if (bridge !== caller.bridge) return false
            applyStatusBarVisibility(visible)
        }
        return true
    }

    private fun applyStatusBarVisibility(visible: Boolean) {
        if (embedded != null) return
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        val statusBars = WindowInsetsCompat.Type.statusBars()
        if (visible) controller.show(statusBars) else controller.hide(statusBars)
        statusBarVisible = visible
    }

    fun setNavigationBarColor(frontColor:String, backgroundColor: String) {
        updateActionColorStyle(frontColor)
        navigationBarBackgroundColor.value = backgroundColor
    }

    /**
     * 设置状态栏样式
     */
    private fun updateActionColorStyle(color: String) {
        if (embedded != null) return
        val isWhiteTextStyle = isWhiteNavigationTextStyle(color)
        if (isWhiteTextStyle) {
            navigationBarTextColor.value = Color.White
        } else {
            navigationBarTextColor.value = Color.Black
        }
        runOnUiThread {
            WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars =
                !isWhiteTextStyle
        }
    }

    fun pageScrollTo(scrollTop: Int, duration: Int) {
        val targetWebView = getWebViewForBridge(apiBridgeContext)
        val runScroll: (WebView) -> Unit = { webView ->
            try {
                if (duration > 0) {
                    // Get current scroll position
                    runOnUiThread {
                        val startScroll = webView.scrollY
                        val distance = scrollTop - startScroll

                        // Create and configure the animator
                        ValueAnimator.ofFloat(0f, 1f).apply {
                            this.duration = duration.toLong()
                            interpolator =
                                AccelerateDecelerateInterpolator() // Smooth ease-in-out effect

                            addUpdateListener { animation ->
                                val fraction = animation.animatedValue as Float
                                val newScroll = startScroll + (distance * fraction).toInt()
                                webView.scrollTo(0, newScroll)
                            }

                            addListener(object : AnimatorListenerAdapter() {
                                override fun onAnimationEnd(animation: Animator) {
                                    LogUtils.d(
                                        tag,
                                        "Scroll animation completed to position: $scrollTop"
                                    )
                                }
                            })

                            start()
                        }
                    }
                } else {
                    // Immediate scroll without animation
                    webView.scrollTo(0, scrollTop)
                    LogUtils.d(tag, "Immediate scroll to position: $scrollTop")
                }
            } catch (e: Exception) {
                LogUtils.e(tag, "Error during page scroll: ${e.message}")
            }
        }
        if (targetWebView != null) {
            runScroll(targetWebView)
        } else {
            withWebView(runScroll)
        }
    }


    /**
     * Reads and parses the app-config.json file from the extracted mini program
     * @return The AppConfig containing the app configuration, or null if failed
     */
    private fun readAppConfig(target: String, root: String = "main"): AppConfig? {
        try {
            val miniProgramDir = File(filesDir, target)
            val configFile = findAppConfigFile(target, root)
            if (configFile == null) {
                // Log the directory structure to help debug
                LogUtils.e(tag, "app-config.json not found in the package")
                logDirectoryStructure(miniProgramDir)
                return null
            }

            // Parse the JSON file
            val appConfigContent = configFile.readText()
            val json = Json { ignoreUnknownKeys = true }
            return json.decodeFromString<AppConfig>(appConfigContent)

        } catch (e: IOException) {
            LogUtils.e(tag, "Error reading app config: ${e.message}")
            e.printStackTrace()
            return null
        } catch (e: Exception) {
            LogUtils.e(tag, "Unexpected error reading config: ${e.message}")
            e.printStackTrace()
            return null
        }
    }

    private fun findAppConfigFile(target: String, root: String = "main"): File? {
        val miniProgramDir = File(filesDir, target)
        return listOf(
            File(miniProgramDir, "$root/app-config.json"),
            File(miniProgramDir, "app-config.json"),
        ).firstOrNull(File::isFile)
    }

    /**
     * Helper method to log the directory structure for debugging
     */
    private fun logDirectoryStructure(directory: File, indent: String = "") {
        LogUtils.d(tag, "${indent}Directory: ${directory.name}")
        directory.listFiles()?.forEach { file ->
            if (file.isDirectory) {
                logDirectoryStructure(file, "$indent  ")
            } else {
                LogUtils.d(tag, "$indent  File: ${file.name} (${file.length()} bytes)")
            }
        } ?: LogUtils.d(tag, "${indent}Empty or not a directory")
    }

    /**
     * 安全地执行WebView操作，如果WebView尚未初始化，则将操作添加到回调队列中
     * @param action 要在WebView上执行的操作
     * @return true如果操作立即执行，false如果操作被加入队列
     */
    private fun withWebView(action: (WebView) -> Unit): Boolean {
        if (destroyedByHost) return false
        if (useTabBarContainer.value) {
            val state = tabPageStates[selectedTabIndex.intValue]
            return state?.webView?.let {
                action(it)
                true
            } ?: run {
                if (state != null) {
                    state.webViewReadyCallbacks.add(action)
                } else {
                    webViewReadyCallbacks.add(action)
                }
                LogUtils.w(tag, "Tab WebView not initialized yet, adding to callback queue")
                false
            }
        }
        return webView?.let {
            action(it)
            true
        } ?: run {
            LogUtils.w(tag, "WebView not initialized yet, adding to callback queue")
            webViewReadyCallbacks.add(action)
            false
        }
    }

    private fun withWebViewPageLoaded(action: () -> Unit) {
        pageReadyCallback = action
    }

    private fun withTabWebViewPageLoaded(index: Int, action: () -> Unit) {
        tabPageStates[index]?.pageReadyCallback = action
    }

    /**
     * 当WebView初始化完成时调用此方法
     * @param webView 初始化完成的WebView实例
     */
    private fun onWebViewReady(webView: WebView) {
        if (destroyedByHost || pageResourcesReleased) {
            WebViewCacheManager.evictAndDestroy(listOf(webView))
            return
        }
        this.webView = webView
        webView.setBackgroundColor(parseCssColor(backgroundColor.value).toArgb())
        bindNativeComponentHost()
        LogUtils.d(tag, "WebView is now initialized and ready")

        // 执行所有等待的回调
        val callbacks = ArrayList(webViewReadyCallbacks) // 创建副本以避免并发修改
        webViewReadyCallbacks.clear()

        callbacks.forEach { callback ->
            try {
                callback(webView)
                LogUtils.d(tag, "Executed queued WebView callback")
            } catch (e: Exception) {
                LogUtils.e(tag, "Error executing WebView callback: ${e.message}")
            }
        }
    }

    private fun onPageReady() {
        pageReadyCallback?.invoke()
    }

    private fun onTabWebViewReady(index: Int, webView: WebView) {
        if (destroyedByHost || pageResourcesReleased) {
            WebViewCacheManager.evictAndDestroy(listOf(webView))
            return
        }
        val state = tabPageStates[index] ?: return
        state.webView = webView
        webView.setBackgroundColor(parseCssColor(state.configInfo.backgroundColor).toArgb())
        if (index == selectedTabIndex.intValue) {
            this.webView = webView
        }
        bindNativeComponentHost(index)
        LogUtils.d(tag, "Tab WebView is ready: index=$index")

        val callbacks = ArrayList(state.webViewReadyCallbacks)
        state.webViewReadyCallbacks.clear()
        callbacks.forEach { callback ->
            try {
                callback(webView)
                LogUtils.d(tag, "Executed queued tab WebView callback: index=$index")
            } catch (e: Exception) {
                LogUtils.e(tag, "Error executing tab WebView callback: ${e.message}")
            }
        }

        if (state.bridge == null) {
            val tabBridge = createBridge(
                BridgeOptions(
                    pathInfo = state.pathInfo,
                    scene = miniProgram.scene,
                    jscore = miniApp.getJsCore(miniProgram.appId, this@DiminaPage),
                    webview = webView,
                    isRoot = miniProgram.root,
                    root = state.root,
                    appId = miniProgram.appId,
                    runtimeType = appConfig.app.runtimeType,
                    pages = appConfig.app.pages,
                    configInfo = state.configInfo,
                    referrerInfo = getLaunchReferrerInfo(),
                ),
                setAsActive = index == selectedTabIndex.intValue
            )
            state.bridge = tabBridge
            miniApp.addBridge(miniProgram.appId, tabBridge)
            // A later switch is announced in switchTabInRoot. Replaying it at load
            // completion would discard a detail page opened while the tab was loading.
            if (index == selectedTabIndex.intValue) {
                tabBridge.notifyTabSwitch()
            }
            withTabWebViewPageLoaded(index) {
                fun startTab() {
                    if (state.bridgeStarted || pageResourcesReleased || state.bridge !== tabBridge) return
                    LogUtils.d(tag, "Tab page loaded, starting bridge: index=$index")
                    state.bridgeStarted = true
                    val isSelected = index == selectedTabIndex.intValue
                    tabBridge.start(
                        visible = isSelected && isPageResumed,
                        deferPageStack = true,
                    )
                }
                // A pooled WebView can signal readiness during composition.
                if (embedded == null) startTab() else webView.doOnLayout { startTab() }
            }
        }

        if (index == selectedTabIndex.intValue) {
            activateTabState(index)
        }
    }

    private fun onTabPageReady(index: Int) {
        val state = tabPageStates[index] ?: return
        state.pageReadyCallback?.invoke()
    }

    private fun onNativeOverlayReady(overlay: FrameLayout) {
        nativeOverlay = overlay
        bindNativeComponentHost()
    }

    private fun onTabNativeOverlayReady(index: Int, overlay: FrameLayout) {
        val state = tabPageStates[index] ?: return
        state.nativeOverlay = overlay
        if (index == selectedTabIndex.intValue) {
            nativeOverlay = overlay
        }
        bindNativeComponentHost(index)
    }

    private fun bindNativeComponentHost() {
        val currentWebView = webView ?: return
        val overlay = nativeOverlay ?: return
        nativeComponentHost = NativeComponentHost(this, currentWebView, overlay) { message ->
            bridgeForWebView(currentWebView)?.handleEmbeddedWebViewMessage(message)
        }.also { it.updatePageBackgroundColor(parseCssColor(backgroundColor.value).toArgb()) }
    }

    private fun bindNativeComponentHost(index: Int) {
        val state = tabPageStates[index] ?: return
        val currentWebView = state.webView ?: return
        val overlay = state.nativeOverlay ?: return
        state.nativeComponentHost = NativeComponentHost(this, currentWebView, overlay) { message ->
            bridgeForWebView(currentWebView)?.handleEmbeddedWebViewMessage(message)
        }.also { it.updatePageBackgroundColor(parseCssColor(state.configInfo.backgroundColor).toArgb()) }
        if (index == selectedTabIndex.intValue) {
            nativeComponentHost = state.nativeComponentHost
        }
    }

    private fun bridgeForWebView(sourceWebView: WebView): Bridge? {
        tabPageStates.values.firstOrNull { it.webView === sourceWebView }?.bridge?.let {
            return it
        }
        return bridge.takeIf { webView === sourceWebView }
    }

    fun <T> runWithBridgeContext(sourceBridge: Bridge, action: () -> T): T =
        runWithBridgeContext(sourceBridge, sourceBridge.resourceLoadId, action)

    internal fun <T> runWithBridgeContext(sourceBridge: Bridge, loadId: String?, action: () -> T): T {
        val previous = currentBridgeCallContext
        bridgeCallContext.set(BridgeCallContext(sourceBridge, loadId))
        return try {
            action()
        } finally {
            if (previous == null) bridgeCallContext.remove() else bridgeCallContext.set(previous)
        }
    }

    private fun getNativeComponentHostForBridge(sourceBridge: Bridge?): NativeComponentHost? {
        if (sourceBridge != null) {
            tabPageStates.values.firstOrNull { it.bridge === sourceBridge }?.nativeComponentHost?.let {
                return it
            }
            if (bridge === sourceBridge) {
                return nativeComponentHost
            }
        }
        return nativeComponentHost
    }

    fun handleNativeComponentAction(apiName: String, params: JSONObject): Boolean {
        return getNativeComponentHostForBridge(apiBridgeContext)?.handle(apiName, params) ?: false
    }

    fun dispatchNativeComponentTouch(params: JSONObject, sourceBridge: Bridge? = null): Boolean {
        return getNativeComponentHostForBridge(sourceBridge)?.dispatchTouchFromWeb(params) ?: false
    }

    fun clearNativeComponents(sourceBridge: Bridge? = null) {
        getNativeComponentHostForBridge(sourceBridge)?.clear()
    }

    private fun clearAllNativeComponents() {
        nativeComponentHost?.clear()
        tabPageStates.values.forEach { state ->
            state.nativeComponentHost?.clear()
        }
    }

    private fun releasePageResources(reason: PageStateTeardown) {
        if (pageResourcesReleased || !isMiniProgramInitialized) return
        pageResourcesReleased = true
        clearEmbeddedOverlays()
        miniApp.releaseActivityLocationRequests(miniProgram.appId, this)
        locationPicker.close()
        locationViewer.dismiss()

        val bridgesToDestroy = buildList {
            bridge?.let { add(it) }
            tabPageStates.values.forEach { state ->
                state.bridge?.let { add(it) }
            }
        }.distinct()

        bridgesToDestroy.forEach { cBridge ->
            miniApp.removeBridge(miniProgram.appId, cBridge)?.destroy(reason = reason)
        }
        bridge = null
        pageReadyCallback = null
        webViewReadyCallbacks.clear()
        tabPageStates.values.forEach { state ->
            state.bridge = null
            state.pageReadyCallback = null
            state.webViewReadyCallbacks.clear()
        }

        clearAllNativeComponents()
        nativeComponentHost = null
        nativeOverlay = null
        tabPageStates.values.forEach { state ->
            state.nativeComponentHost = null
            state.nativeOverlay = null
        }
    }

    fun prepareForColdRestart() {
        // 这批 Activity 的 onDestroy 可能晚于新 Activity 创建，由重启协调者统一
        // clear MiniApp，避免旧页面再次清掉刚创建的新 JS 运行时。
        preserveMiniAppOnDestroy = true
        // 冷重启是「关掉再重开」而不是一次路由：旧运行时紧接着整体销毁，不补 onUnload。
        releasePageResources(PageStateTeardown.EXIT)

        val ownedWebViews = buildList {
            webView?.let { add(it) }
            tabPageStates.values.forEach { state ->
                state.webView?.let { add(it) }
            }
        }.distinct()
        WebViewCacheManager.evictAndDestroy(ownedWebViews)
        webView = null
        tabPageStates.values.forEach { it.webView = null }
    }

    fun onDomReady() {
        // 6.隐藏加载动画
        LogUtils.d(
            tag,
            "Mini program initialization complete, hiding loading indicator"
        )
        isLoading.value = false
        pageLoadFailed.value = false
    }

    internal fun onWebViewCreationFailed() {
        if (destroyedByHost || pageResourcesReleased || isFinishing || isDestroyed) return
        // The first WebView can fail while initialize() is still reading the page config.
        // Don't queue a bridge or switch to a tab container after the failure.
        initializationJob?.cancel()
        webViewReadyCallbacks.clear()
        tabPageStates[selectedTabIndex.intValue]?.webViewReadyCallbacks?.clear()
        RuntimeDiagnostics.launch(
            "launch-failed", miniProgram.appId, currentPagePath.value.ifEmpty { miniProgram.path },
            failure = "webview-creation",
        )
        onPageLoadFailed()
    }

    internal fun onPageLoadFailed() {
        if (pageResourcesReleased || isFinishing || isDestroyed) return
        isLoading.value = false
        pageLoadFailed.value = true
    }

    private fun leaveFailedPage() {
        if (miniProgram.root) exitMiniProgram() else finish()
    }

    /**
     * 系统前后台变化由 onStart/onStop 驱动；跨小程序 API 则在 owner 交接时显式更新同一份
     * [visibilityTracker]。onPause 不作为 App 后台判据，避免权限弹窗或系统面板误杀连接。
     */
    fun onStart() {
        pageLifecycle?.currentState = Lifecycle.State.STARTED
        if (!destroyedByHost && isMiniProgramInitialized && visibilityTracker.onActivityVisible(miniProgram.appId, this)) {
            dispatchMiniProgramShow()
        }
        suspendedForMiniProgramNavigation = false
    }

    fun onStop() {
        if (isMiniProgramInitialized && visibilityTracker.onActivityHidden(miniProgram.appId, this)) {
            dispatchMiniProgramHide()
        }
        pageLifecycle?.currentState = Lifecycle.State.CREATED
    }

    val isPageResumed: Boolean
        get() = lifecycle.currentState == androidx.lifecycle.Lifecycle.State.RESUMED

    fun onResume() {
        pageLifecycle?.currentState = Lifecycle.State.RESUMED
        if (destroyedByHost || !isMiniProgramInitialized) return
        if (::appConfig.isInitialized) applyStatusBarVisibility(statusBarVisible)
        if (suspendedForMiniProgramNavigation) {
            if (visibilityTracker.onActivityVisible(miniProgram.appId, this)) {
                dispatchMiniProgramShow()
            }
            suspendedForMiniProgramNavigation = false
        }
        // A fast return can skip onStop/onStart. Deliver the queued entry before Page.onShow
        // without turning ordinary pauses (e.g. a permission dialog) into app transitions.
        if (isMiniProgramForeground() && miniApp.hasPendingAppShowOptions(miniProgram.appId)) {
            dispatchMiniProgramShow()
        }
        receivesKeyboardInsets = true
        getActiveBridge()?.let {
            it.pageShow()
            it.notifyViewport()
        }
    }

    fun onPause() {
        receivesKeyboardInsets = false
        publishKeyboardHeight(0)
        getActiveBridge()?.let {
            it.pageHide()
        }
        pageLifecycle?.currentState = Lifecycle.State.STARTED
    }

    fun onDestroy() {
        closing = true
        initializationJob?.cancel()
        if (!isMiniProgramInitialized) {
            pageLifecycle?.currentState = Lifecycle.State.DESTROYED
            return
        }
        activityRegistry.unregister(miniProgram.appId, this)
        if (activityRegistry.lastRegistered(miniProgram.appId) == null) {
            returnTasks.remove(miniProgram.appId)
        }

        releasePageResources(pageStateTeardownReason)

        if (!preserveMiniAppOnDestroy && miniApp.isBridgeListEmpty(miniProgram.appId)) {
            // Clear resources for this specific MiniProgram
            miniApp.clear(miniProgram.appId)
        } else if (!preserveMiniAppOnDestroy && miniApp.isBridgeListEmpty()) {
            miniApp.clearAll()
        }
        pageLifecycle?.currentState = Lifecycle.State.DESTROYED
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    fun DiminaContent(
        miniProgram: MiniProgram,
        isLoading: State<Boolean>,
        modifier: Modifier = Modifier,
    ) {
        if (embedded == null && pageLoadFailed.value) {
            AlertDialog(
                onDismissRequest = ::leaveFailedPage,
                text = { Text(stringResource(R.string.dimina_page_load_failed)) },
                confirmButton = {
                    TextButton(onClick = ::leaveFailedPage) {
                        Text(stringResource(if (miniProgram.root) R.string.dimina_close_program else R.string.dimina_return_to_previous_page))
                    }
                },
            )
        }
        if (embedded == null) pendingAlertBeforeUnloadMessage.value?.let { alertMessage ->
            AlertDialog(
                onDismissRequest = { pendingAlertBeforeUnloadMessage.value = null },
                text = { Text(text = alertMessage) },
                dismissButton = {
                    TextButton(onClick = { pendingAlertBeforeUnloadMessage.value = null }) {
                        Text(text = "取消")
                    }
                },
                confirmButton = {
                    TextButton(onClick = {
                        pendingAlertBeforeUnloadMessage.value = null
                        clearActivePageAlertBeforeUnloadMessage()
                        performUserBack()
                    }) {
                        Text(text = "确定")
                    }
                },
            )
        }
        actionSheet.value?.let { request ->
            ActionSheet(
                title = request.title,
                buttonLabelsColor = request.itemColor,
                buttonLabels = request.options,
                onButtonClick = { dismissActionSheet(it, request) },
                onDismiss = { dismissActionSheet(-1, request) }
            )
        }
        if (showMiniProgramMenu.value) {
            MiniProgramMenuSheet(
                appName = miniProgram.name.ifBlank {
                    navigationBarTitle.value.ifBlank { "小程序" }
                },
                onReenterClick = {
                    showMiniProgramMenu.value = false
                    reenterMiniProgram()
                },
                onCloseClick = {
                    showMiniProgramMenu.value = false
                    hideMiniProgram()
                },
                onDismiss = {
                    showMiniProgramMenu.value = false
                }
            )
        }
        MediaPickerRoot(
            type = mediaType.value,
            maxCount = maxImageCount.intValue,
            videoCaptureOptions = videoCaptureOptions.value,
            context = this,
            onSelected = { uris ->
                // Convert URIs to file paths
                val paths =
                    uris.mapNotNull { uri -> PathUtils.uriToTempFile(this@DiminaPage, uri, miniProgram.appId) }
                // Invoke the callback with the selected image paths
                imageChooseCallback?.invoke(paths)
                // Reset the callback and hide the picker
                imageChooseCallback = null
                mediaType.value = MediaType.NONE
            },
        )
        // Convert color strings to Color objects
        val bgColor = parseCssColor(backgroundColor.value)

        val navBarBgColor = parseCssColor(navigationBarBackgroundColor.value)
        val isCustomNavigation = !showNavigationBar.value
        val tabBarConfig = tabBarConfigState.value
        // Measure the actual tab content before the embedded App.onLaunch.
        // Removing the bar while loading would emit a spurious first resize.
        val shouldShowTabBar = (embedded != null || !isLoading.value) &&
            tabBarConfig != null &&
            tabBarVisible.value &&
            getTabBarIndex(currentPagePath.value) >= 0
        val statusBarHeight = ComposeWindowInsets.statusBars.asPaddingValues().calculateTopPadding()
        // Match CenterAlignedTopAppBar even when the selected tab has no app bar.
        val defaultNavigationTopPadding = TopAppBarDefaults.windowInsets.asPaddingValues().calculateTopPadding() +
            TopAppBarDefaults.TopAppBarExpandedHeight

        Box(modifier = modifier.fillMaxSize()) {
            Scaffold(
                topBar = {
                    // Only show the navigation bar when not loading and showNavigationBar is true
                    if (!isLoading.value && showNavigationBar.value) {
                        CenterAlignedTopAppBar(
                            title = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    if (activePageNavigationBarLoading()) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(16.dp),
                                            strokeWidth = 2.dp,
                                            color = navigationBarTextColor.value,
                                        )
                                    }
                                    Text(
                                        text = navigationBarTitle.value,
                                        style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold, color = navigationBarTextColor.value)
                                    )
                                }
                            },
                            colors = TopAppBarDefaults.topAppBarColors(
                                containerColor = navBarBgColor
                            ),
                            navigationIcon = {
                                // 返回箭头（非栈底页面，或宿主隐藏胶囊）与返回首页按钮可并存：
                                // 页面配置 homeButton: true 的内页两者同时显示（微信实测样式）。
                                // 两个 IconButton 默认触摸热区都比各自图标大（自带留白），
                                // 不再额外叠加 Row 间距，否则视觉间距会远超微信原生
                                // `.navigator-hd a+a{margin-left:10px}` 的 10dp
                                Row {
                                    if (!miniProgram.root || !Dimina.getInstance().shouldShowCapsule()) {
                                        IconButton(onClick = {
                                            handleUserBackPress()
                                        }) {
                                            Icon(
                                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                                                contentDescription = "Back",
                                                tint = navigationBarTextColor.value,
                                                modifier = Modifier.size(30.dp)
                                            )
                                        }
                                    }
                                    if (shouldShowHomeButton()) {
                                        IconButton(onClick = { navigateHome() }) {
                                            // 微信真机 home 图标带灰色圆形底，比返回箭头更粗更显眼；
                                            // 圆底色随导航栏深浅切换（浅色导航栏用深灰，深色导航栏用半透明白）
                                            Box(
                                                modifier = Modifier
                                                    .size(32.dp)
                                                    .clip(CircleShape)
                                                    .background(
                                                        if (navigationBarTextColor.value == Color.White) {
                                                            Color(0x3DFFFFFF)
                                                        } else {
                                                            Color(0xFFD6D6D6)
                                                        }
                                                    ),
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Filled.Home,
                                                    contentDescription = "Home",
                                                    tint = navigationBarTextColor.value,
                                                    modifier = Modifier.size(20.dp)
                                                )
                                            }
                                        }
                                    }
                                }
                            },
                            actions = {
                                Spacer(modifier = Modifier.width(MenuButtonLayout.TRAILING_OCCUPIED_WIDTH_DP.dp))
                            }
                        )
                    }
                },
                modifier = Modifier.fillMaxSize(),
                containerColor = bgColor
            ) { innerPadding ->
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(
                            top = if (useTabBarContainer.value || isCustomNavigation) {
                                0.dp
                            } else {
                                innerPadding.calculateTopPadding()
                            }
                        )
                        .background(bgColor)
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .then(if (embedded == null) Modifier else Modifier.embeddedViewport(::updateViewport))
                    ) {
                        if (useTabBarContainer.value) {
                            loadedTabIndices.value.sorted().forEach { tabIndex ->
                                key(tabIndex) {
                                    val isSelected = tabIndex == selectedTabIndex.intValue
                                    // 每个 tab 按自身页面的导航样式保持独立的 WebView 布局高度，
                                    // 切换 tab 时不会因为顶部导航栏出现或隐藏而重新调整 WebView 尺寸
                                    val tabTopPadding = if (embedded != null ||
                                        tabPageStates[tabIndex]?.configInfo?.navigationStyle == "custom"
                                    ) {
                                        0.dp
                                    } else {
                                        defaultNavigationTopPadding
                                    }
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .alpha(if (isSelected) 1f else 0f)
                                            .zIndex(if (isSelected) 1f else 0f)
                                    ) {
                                        if (isSelected && tabTopPadding > 0.dp) {
                                            // 顶部区域属于原生导航栏，拦截触摸事件，避免穿透到下方隐藏的自定义导航 tab WebView
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .height(tabTopPadding)
                                                    .pointerInput(Unit) {
                                                        awaitPointerEventScope {
                                                            while (true) {
                                                                val event = awaitPointerEvent()
                                                                event.changes.forEach { it.consume() }
                                                            }
                                                        }
                                                    }
                                            )
                                        }
                                        DiminaWebView(
                                            onInitReady = { webView -> onTabWebViewReady(tabIndex, webView) },
                                            onPageCompleted = { onTabPageReady(tabIndex) },
                                            appId = miniProgram.appId,
                                            onNativeOverlayReady = { overlay ->
                                                onTabNativeOverlayReady(tabIndex, overlay)
                                            },
                                            identifier = tabWebViewIdentifier(tabIndex),
                                            isPageActive = isSelected,
                                            modifier = Modifier
                                                .fillMaxSize()
                                                .padding(top = tabTopPadding)
                                        )
                                    }
                                }
                            }
                        } else {
                            // 始终创建DiminaWebView
                            DiminaWebView(
                                onInitReady = { webView -> onWebViewReady(webView) },
                                onPageCompleted = { onPageReady() },
                                appId = miniProgram.appId,
                                onNativeOverlayReady = { overlay -> onNativeOverlayReady(overlay) },
                            )
                        }

                        // 加载遮罩层使用 AnimatedVisibility 只添加淡出效果
                        androidx.compose.animation.AnimatedVisibility(
                            visible = isLoading.value && miniProgram.root && Dimina.getInstance().shouldShowLaunchLoading(),
                            exit = fadeOut(animationSpec = tween(300)),
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(
                                    top = if (useTabBarContainer.value && !isCustomNavigation) {
                                        innerPadding.calculateTopPadding()
                                    } else {
                                        0.dp
                                    }
                                )
                        ) {
                            LoadingAnimation(miniProgram)
                        }
                    }

                    tabBarConfig?.takeIf { shouldShowTabBar }?.let { visibleTabBarConfig ->
                        DiminaTabBar(
                            tabBarConfig = visibleTabBarConfig,
                            selectedIndex = selectedTabIndex.intValue,
                            appId = miniProgram.appId,
                            filesDir = filesDir,
                            badges = tabBarBadges.value,
                            redDots = tabBarRedDots.value,
                            onSelected = { index ->
                                if (!isLoading.value) visibleTabBarConfig.list.getOrNull(index)?.let { item ->
                                    switchTab(item.pagePath)
                                    runOnUiThread {
                                        getActiveBridge()?.onTabItemTap(index, item.pagePath, item.text)
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }
            }

            if (!isCustomNavigation) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .fillMaxWidth()
                        .height(statusBarHeight)
                        .background(navBarBgColor)
                )
            }

            if (embedded == null && !isLoading.value && com.didi.dimina.Dimina.getInstance().shouldShowCapsule()) {
                val configuration = LocalConfiguration.current
                val (windowInfo, menuRect) = remember(
                    configuration.screenWidthDp,
                    configuration.screenHeightDp,
                    configuration.orientation,
                    statusBarHeight,
                ) {
                    val currentWindowInfo = Utils.getMiniProgramSystemInfo(hostActivity)
                    currentWindowInfo to MenuButtonLayout.calculate(
                        windowWidth = currentWindowInfo.getInt("windowWidth"),
                        statusBarHeight = currentWindowInfo.getInt("statusBarHeight"),
                    )
                }
                MiniProgramCapsuleButton(
                    backgroundColor = Color(Dimina.getInstance().getCapsuleBackgroundColor(navigationBarTextColor.value == Color.White)),
                    iconColor = Color(Dimina.getInstance().getCapsuleIconColor(navigationBarTextColor.value == Color.White)),
                    onMoreClick = {
                        showMiniProgramMenu.value = true
                    },
                    onCloseClick = { hideMiniProgram() },
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(
                            top = menuRect.top.dp,
                            end = (windowInfo.getInt("windowWidth") - menuRect.right).dp
                        )
                        .zIndex(10f)
                )
            }
        }
    }

    /** True while at least one page of this mini program is visible (onStart to onStop). */
    fun isMiniProgramForeground(): Boolean = isMiniProgramInitialized && visibilityTracker.isForeground(miniProgram.appId)

    /** Loads a map texture from this mini program's assets, sandbox, or an HTTP(S) image. */
    suspend fun loadMapOverlayImage(source: String): android.graphics.Bitmap =
        MediaFileUtils.loadMapOverlayImage(applicationContext, miniProgram.appId, source)

    private fun dismissLocationDialogs() {
        locationPicker.cancel()
        locationViewer.dismiss()
    }

    /** Hide the owned task without destroying its Activities, WebViews or JS runtime. */
    fun hideMiniProgram() {
        if (!isMiniProgramForeground() || isFinishing) return
        dismissLocationDialogs()
        if (embedded != null) {
            embedded.hide()
            return
        }
        if (!Dimina.getInstance().isMultiTaskEnabled()) {
            // Shared-task pages must be popped; moving this task back would hide the host too.
            exitMiniProgram()
            return
        }
        activityRegistry.snapshot(miniProgram.appId).forEach { it.retainedByHost = true }
        window.decorView.clearFocus()
        // Queue options before another task can receive onStart.
        queueOpenerReturn(null)
        hostActivity.moveTaskToBack(true)
        bringReturnTaskToFront()
    }

    private fun bringReturnTaskToFront() {
        val returnTask = returnTasks[miniProgram.appId] ?: return
        if (returnTask == taskId) return
        getSystemService(ActivityManager::class.java).appTasks
            .firstOrNull { it.taskInfo.taskIdCompat == returnTask }?.moveToFront()
    }

    private fun closeMiniProgram() {
        if (embedded != null) {
            embedded.closeProgram(miniProgram.appId)
            return
        }
        activityRegistry.closeAll(miniProgram.appId) { activity ->
            // 退出对齐微信的「小程序切入后台」：只派发 App.onHide，整栈页面都不收 onUnload。
            activity.pageStateTeardownReason = PageStateTeardown.EXIT
            // An empty task in Recents would let the next launch restore the failed entry.
            if (activity.pageLoadFailed.value && activity.isTaskRoot) {
                activity.finishAndRemoveTask()
            } else {
                activity.finish()
            }
        }
    }

    fun openPage(program: MiniProgram, channel: String?) {
        if (embedded == null) {
            miniApp.openApp(hostActivity, program, channel)
        } else {
            runOnUiThread { if (!isFinishing && !isDestroyed) embedded.push(this, program, channel) }
        }
    }

    /** Opens a resolved bundled mini program as a new root above this one. */
    fun navigateToMiniProgram(target: MiniProgram) {
        if (embedded != null && !embedded.isTop(this)) return
        suspendForMiniProgramNavigation()
        try {
            openPage(target, null)
        } catch (error: Exception) {
            resumeAfterMiniProgramNavigationFailure()
            throw error
        }
    }

    /**
     * Returns to the mini program that opened this one. The Android task stack reveals the opener;
     * [MiniApp] supplies exactly one fresh App.onShow payload when its top Activity resumes.
     */
    fun navigateBackMiniProgram(extraData: JSONObject): Boolean {
        if (embedded != null && !embedded.isTop(this)) return false
        if (!queueOpenerReturn(extraData)) return false
        suspendForMiniProgramNavigation()
        closeMiniProgram()
        return true
    }

    fun exitMiniProgram() {
        val restoreReturnTask = embedded == null && Dimina.getInstance().isMultiTaskEnabled() && isMiniProgramForeground() && !isFinishing
        // exit has no return extraData, but revealing a live opener is still scene 1038
        // ("returned from another mini program"). Queue it before closing this Activity;
        // MiniApp consumes the payload exactly once when the opener resumes.
        if (queueOpenerReturn(extraData = null)) {
            suspendForMiniProgramNavigation()
        }
        closeMiniProgram()
        // Android may reveal the launcher after finishing an independent mini-program task.
        if (restoreReturnTask) bringReturnTaskToFront()
    }

    private fun suspendForMiniProgramNavigation() {
        if (suspendedForMiniProgramNavigation) return
        dismissLocationDialogs()
        getActiveBridge()?.pageHide()
        if (visibilityTracker.onMiniProgramHidden(miniProgram.appId)) {
            dispatchMiniProgramHide()
        }
        suspendedForMiniProgramNavigation = true
    }

    private fun resumeAfterMiniProgramNavigationFailure() {
        if (!suspendedForMiniProgramNavigation) return
        if (visibilityTracker.onActivityVisible(miniProgram.appId, this)) {
            dispatchMiniProgramShow()
        }
        getActiveBridge()?.pageShow()
        suspendedForMiniProgramNavigation = false
    }

    /**
     * [MiniApp.getJsCore] would synchronously unzip and evaluate service.js on whatever thread
     * calls it; onStart/onStop run on the main thread, so this only forwards to an instance that
     * `initialize()` has already bootstrapped off it. A recreate that bypasses [MiniApp.openApp]
     * (a config change, or a process-death restore from Recents) can call this before that
     * bootstrap lands - the pending intent is not lost, it is left for
     * [reconcileAppVisibilityWithCore] to replay once a real JsCore exists.
     */
    var retainedByHost = false

    fun dispatchMiniProgramShow() {
        retainedByHost = false
        miniApp.retentionVisibility(miniProgram.appId, true)
        val jsCore = miniApp.peekJsCore(miniProgram.appId)
        if (jsCore != null) {
            val pendingEntry = miniApp.consumePendingAppShowOptions(miniProgram.appId)
            val showOptions = (pendingEntry ?: JSONObject().apply {
                put("scene", miniProgram.scene)
                put("referrerInfo", JSONObject())
            }).apply {
                getActiveBridge()?.options?.pathInfo?.let { pathInfo ->
                    if (!has("pagePath")) put("pagePath", pathInfo.pagePath)
                    if (!has("query")) put("query", pathInfo.query ?: JSONObject())
                }
            }
            jsCore.appShow(showOptions, newEntry = pendingEntry != null)
        }
        com.didi.dimina.api.network.WebSocketManager.shared.setBackgrounded(miniProgram.appId, false)
        miniApp.setLocationForeground(miniProgram.appId, this, true)
    }

    private fun dispatchMiniProgramHide() {
        miniApp.setLocationForeground(miniProgram.appId, this, false)
        miniApp.retentionVisibility(miniProgram.appId, false)
        miniApp.peekJsCore(miniProgram.appId)?.appHide()
        com.didi.dimina.api.network.WebSocketManager.shared.setBackgrounded(miniProgram.appId, true)
    }

    /**
     * A freshly-created JsCore's AppVisibilityLedger defaults to "shown" - the service-side App's
     * own construction already fires an implicit onShow. [dispatchMiniProgramShow]/
     * [dispatchMiniProgramHide] may have run earlier in onStart/onStop with no JsCore to forward
     * to yet; reconcile that default against the tracker's live truth once this Activity's
     * `initialize()` hands a real JsCore to its Bridge. Idempotent when the JsCore already
     * existed and was already current.
     */
    private fun reconcileAppVisibilityWithCore() {
        if (visibilityTracker.isForeground(miniProgram.appId)) {
            dispatchMiniProgramShow()
        } else {
            dispatchMiniProgramHide()
        }
    }

    private fun queueOpenerReturn(extraData: JSONObject?): Boolean {
        val openerAppId = miniProgram.openerAppId ?: return false
        if (!miniApp.isRunning(openerAppId)) return false
        val referrerInfo = JSONObject().apply {
            put("appId", miniProgram.appId)
            if (extraData != null) {
                put("extraData", JSONObject(extraData.toString()))
            }
        }
        miniApp.setPendingAppShowOptions(
            openerAppId,
            JSONObject().apply {
                put(
                    "scene",
                    com.didi.dimina.api.route.MiniProgramRouteContract.SCENE_RETURNED_FROM_MINI_PROGRAM,
                )
                put("referrerInfo", referrerInfo)
            },
        )
        // Returning ends this presentation's opener relationship. A later host-side cleanup
        // of the retained task must not enqueue a second return on the already-restored app.
        activityRegistry.snapshot(miniProgram.appId).forEach { activity ->
            activity.miniProgram = activity.miniProgram.copy(openerAppId = null, referrerExtraData = null)
        }
        return true
    }

    fun restartMiniProgram(path: String) {
        coldRestartMiniProgram(miniProgram.copy(root = true, path = path))
    }

    private fun reenterMiniProgram() {
        val entryPagePath = getDefaultEntryPagePath() ?: miniProgram.path
        val reentryProgram = miniProgram.copy(root = true, path = entryPagePath)
        coldRestartMiniProgram(reentryProgram)
    }

    fun applyUpdate() {
        if (pageResourcesReleased) return
        val appId = miniProgram.appId
        val runtime = currentBridgeCallContext?.bridge?.options?.jscore ?: miniApp.peekJsCore(appId) ?: return
        CoroutineScope(Dispatchers.IO).launch {
            if (!miniApp.activatePendingUpdate(applicationContext, appId, runtime)) return@launch

            withContext(Dispatchers.Main) {
                if (miniApp.peekJsCore(appId) !== runtime) return@withContext
                if (embedded == null) restartAfterUpdate()
                else embedded.packageActivated(appId, runtime)
            }
        }
    }

    internal fun restartAfterUpdate() {
        // Read the new package's entry instead of the outgoing route.
        coldRestartMiniProgram(miniProgram.copy(root = true, path = null))
    }

    private fun coldRestartMiniProgram(program: MiniProgram) {
        if (isFinishing || isDestroyed) return
        // A delayed request can arrive after another page or guest took
        // ownership. Check before destroying a runtime that replace would reject.
        if (embedded != null && !embedded.isTop(this)) return
        // Re-enter is an app-level reload, not wx.reLaunch: destroy the shared
        // JS runtime and transient API resources so the new root Activity runs
        // the complete initialization and loading flow again.
        activityRegistry.snapshot(miniProgram.appId).asReversed().forEach { activity ->
            activity.prepareForColdRestart()
        }
        miniApp.clear(miniProgram.appId)
        // Start while the source Activity still belongs to a live task. Finishing the
        // entire stack first lets Android allocate a new task and leave the old card behind.
        if (embedded != null) {
            embedded.replace(this, program, restart = true)
            return
        }
        DiminaActivity.launch(hostActivity, program)
        activityRegistry.closeAll(miniProgram.appId) { it.finish() }
    }

    private fun getDefaultEntryPagePath(): String? {
        if (!::appConfig.isInitialized) {
            return null
        }
        return appConfig.app.entryPagePath ?: appConfig.app.pages.firstOrNull()
    }

    fun getLaunchReferrerInfo(): JSONObject? {
        val openerAppId = miniProgram.openerAppId ?: return null
        val extraData = miniProgram.referrerExtraData
            ?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?: JSONObject()
        return JSONObject().apply {
            put("appId", openerAppId)
            put("extraData", extraData)
        }
    }

    /**
     * 清空页面栈并重新打开到 [url]，与 wx.reLaunch 行为一致
     */
    fun reLaunchTo(url: String) {
        relaunchStack(url)
    }

    /**
     * 精确关闭该小程序全部页面 Activity 实例并以新根页重启：preserve=true 因为
     * wx.reLaunch/switchTab 找不到 root 实例时的兜底都只清页面栈，不重启 JS 实例
     * （与 applyUpdate 的关键区别）。CLEAR_TOP 只能按 Activity 组件匹配，清不掉
     * 共享同一 DiminaActivity 类的下层实例，所以改用 activityRegistry 精确关栈
     */
    private fun relaunchStack(url: String) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            // Request the replacement while the source still belongs to a live task. Its
            // onCreate runs after this UI turn, so old pageUnload messages reach the shared
            // service queue before the replacement can enqueue its first page messages.
            if (embedded != null) {
                embedded.replace(this, miniProgram.copy(root = true, path = url), restart = false)
                return@runOnUiThread
            }
            DiminaActivity.launch(hostActivity, miniProgram.copy(root = true, path = url))
            activityRegistry.closeAll(miniProgram.appId) { activity ->
                activity.preserveMiniAppOnDestroy = true
                activity.initializationJob?.cancel()
                activity.getActiveBridge()?.pageHide()
                activity.releasePageResources(PageStateTeardown.ROUTING)
                activity.finish()
            }
        }
    }

    /**
     * 返回首页（导航栏 home 按钮的唯一路由入口），终态都是只剩首页：
     * 首页是 tab 页走 switchTab（保留其它 tab 状态并露出 tabBar，自带清非 tab 栈）；
     * 首页非 tab 且当前是栈底，按 redirectTo 语义原地换页（updatePath）；
     * 非栈底（homeButton: true 的内页）须清整栈，走 reLaunchTo
     */
    private fun navigateHome() {
        val entryPagePath = getDefaultEntryPagePath() ?: return
        when {
            getTabBarIndex(entryPagePath) >= 0 -> switchTab(entryPagePath)
            miniProgram.root -> updatePath(entryPagePath)
            else -> reLaunchTo(entryPagePath)
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun MiniProgramMenuSheet(
        appName: String,
        onReenterClick: () -> Unit,
        onCloseClick: () -> Unit,
        onDismiss: () -> Unit
    ) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = onDismiss,
            sheetState = sheetState,
            shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp),
            containerColor = Color.White,
            dragHandle = { }
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp, vertical = 20.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(RoundedCornerShape(22.dp))
                            .background(Color(0xFFF4F4F4)),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = appName.take(1).ifBlank { "小" },
                            fontSize = 18.sp,
                            color = Color(0xFF8A8A8A),
                            fontWeight = FontWeight.Medium
                        )
                    }
                    Column(modifier = Modifier.padding(start = 14.dp)) {
                        Text(
                            text = appName,
                            fontSize = 18.sp,
                            color = Color(0xFF202020),
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = "小程序",
                            fontSize = 14.sp,
                            color = Color(0xFF9A9A9A)
                        )
                    }
                }

                HorizontalDivider(color = Color(0xFFF2F2F2), thickness = 1.dp)

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp, vertical = 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    MiniProgramMenuItem(
                        label = "重新进入\n小程序",
                        icon = Icons.Filled.Refresh,
                        contentDescription = "重新进入小程序",
                        onClick = onReenterClick,
                        modifier = Modifier.width(78.dp)
                    )
                    MiniProgramMenuItem(
                        label = "关闭小程序",
                        icon = Icons.Filled.Close,
                        contentDescription = "关闭小程序",
                        onClick = onCloseClick,
                        modifier = Modifier.width(78.dp)
                    )
                }

                HorizontalDivider(color = Color(0xFFEDEDED), thickness = 1.dp)
                Text(
                    text = "取消",
                    fontSize = 18.sp,
                    color = Color(0xFF576B95),
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onDismiss)
                        .padding(vertical = 18.dp)
                )
            }
        }
    }

    @Composable
    private fun MiniProgramMenuItem(
        label: String,
        icon: ImageVector,
        contentDescription: String,
        onClick: () -> Unit,
        modifier: Modifier = Modifier
    ) {
        Column(
            modifier = modifier.clickable(onClick = onClick),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xFFF8F8F8)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = contentDescription,
                    tint = Color(0xFF333333),
                    modifier = Modifier.size(24.dp)
                )
            }
            Text(
                text = label,
                fontSize = 13.sp,
                color = Color(0xFF686868),
                textAlign = TextAlign.Center,
                lineHeight = 17.sp,
                modifier = Modifier.padding(top = 8.dp)
            )
        }
    }

    @Composable
    private fun MiniProgramCapsuleButton(
        backgroundColor: Color,
        iconColor: Color,
        onMoreClick: () -> Unit,
        onCloseClick: () -> Unit,
        modifier: Modifier = Modifier
    ) {
        val borderColor = Color(0xFFE5E5E5)
        val separatorColor = Color(0xFFE9E9E9)
        val shape = RoundedCornerShape((MenuButtonLayout.HEIGHT_DP / 2).dp)

        Box(
            modifier = modifier
                .size(
                    width = MenuButtonLayout.WIDTH_DP.dp,
                    height = MenuButtonLayout.HEIGHT_DP.dp,
                )
                // Elevation shadows fill the outline and would darken translucent backgrounds.
                .shadow(if (backgroundColor.alpha == 1f) 1.dp else 0.dp, shape, clip = false)
                .clip(shape)
                .background(backgroundColor)
                .border(BorderStroke(0.5.dp, borderColor), shape)
        ) {
            Row(
                modifier = Modifier.fillMaxSize(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(
                            width = ((MenuButtonLayout.WIDTH_DP - 1) / 2).dp,
                            height = MenuButtonLayout.HEIGHT_DP.dp,
                        )
                        .clickable(onClick = onMoreClick),
                    contentAlignment = Alignment.Center
                ) {
                    Canvas(
                        modifier = Modifier.size(width = 20.dp, height = 10.dp),
                        contentDescription = stringResource(R.string.dimina_more_options),
                    ) {
                        val centerY = size.height / 2
                        val gap = 7.2.dp.toPx()
                        val centerX = size.width / 2
                        drawCircle(iconColor, 1.9.dp.toPx(), Offset(centerX - gap, centerY))
                        drawCircle(iconColor, 3.2.dp.toPx(), Offset(centerX, centerY))
                        drawCircle(iconColor, 1.9.dp.toPx(), Offset(centerX + gap, centerY))
                    }
                }

                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .height(16.dp)
                        .align(Alignment.CenterVertically)
                        .background(separatorColor)
                )

                Box(
                    modifier = Modifier
                        .size(
                            width = ((MenuButtonLayout.WIDTH_DP - 1) / 2).dp,
                            height = MenuButtonLayout.HEIGHT_DP.dp,
                        )
                        .clickable(onClick = onCloseClick),
                    contentAlignment = Alignment.Center
                ) {
                    Canvas(modifier = Modifier.size(22.dp)) {
                        val center = Offset(size.width / 2, size.height / 2)
                        drawCircle(
                            color = iconColor,
                            radius = 7.8.dp.toPx(),
                            center = center,
                            style = Stroke(width = 2.4.dp.toPx())
                        )
                        drawCircle(
                            color = iconColor,
                            radius = 3.1.dp.toPx(),
                            center = center
                        )
                    }
                }
            }
        }
    }

    @Composable
    fun LoadingAnimation(miniProgram: MiniProgram) {
        // 使用 remember 记忆颜色值，避免每次重组时重新创建
        val iconColor = remember(miniProgram.name) { Color(Utils.generateColorFromName(miniProgram.name)) }
        val trackColor = remember { Color.LightGray.copy(alpha = 0.3f) }
        val dotColor = remember { Color(0xFF4CAF50) }
        val firstLetter = remember(miniProgram.name) { miniProgram.name.take(1).ifBlank { "小" } }

        // 使用 InfiniteTransition 创建无限循环动画
        val infiniteTransition = rememberInfiniteTransition(label = "loadingRotation")
        val rotation by infiniteTransition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(
                    durationMillis = 1000,
                    easing = LinearEasing
                ),
                repeatMode = RepeatMode.Restart
            ),
            label = "rotation"
        )

        // 添加背景的Box作为遮罩层
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.White), // 添加背景遮住后面的 Webview
            contentAlignment = Alignment.Center
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Box(
                    modifier = Modifier.size(80.dp),
                    contentAlignment = Alignment.Center
                ) {
                    val dotRadiusDp = 4.dp

                    Canvas(
                        modifier = Modifier.fillMaxSize()
                    ) {
                        // 预计算常量值，避免在绘制时重复计算
                        val minSize = minOf(size.width, size.height)
                        val circleRadius = minSize / 4
                        val centerX = size.width / 2
                        val centerY = size.height / 2
                        val orbitRadius = circleRadius * 1.5f
                        val dotRadius = dotRadiusDp.toPx()

                        // 绘制大圆（背景）
                        drawCircle(
                            color = iconColor,
                            radius = circleRadius,
                            center = Offset(centerX, centerY)
                        )

                        // 绘制轨道
                        drawCircle(
                            color = trackColor,
                            radius = orbitRadius,
                            center = Offset(centerX, centerY),
                            style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.dp.toPx())
                        )

                        // 绘制小圆点（旋转）- 只有这部分需要在每一帧更新
                        val angleInRadians = Math.toRadians(rotation.toDouble()).toFloat()
                        val dotX = centerX + orbitRadius * cos(angleInRadians)
                        val dotY = centerY + orbitRadius * sin(angleInRadians)

                        drawCircle(
                            color = dotColor,
                            radius = dotRadius,
                            center = Offset(dotX, dotY)
                        )
                    }

                    Text(
                        text = firstLetter,
                        color = Color.White,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.align(Alignment.Center)
                    )
                }
                // 底部文本
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = miniProgram.name,
                    style = TextStyle(
                        fontSize = 16.sp,
                        color = Color.Black,
                        fontWeight = FontWeight.Medium
                    )
                )
            }
        }
    }

    /**
     * 更新当前页面的路径并重新加载
     * @param url 新的页面路径
     */
    fun updatePath(url: String) {
        runOnUiThread {
            // 获取当前的 bridge
            getActiveBridge()?.let { currentBridge ->
                dismissLocationDialogs()
                clearEmbeddedOverlays()
                val activeTabIndex = if (useTabBarContainer.value) selectedTabIndex.intValue else -1
                val activeTabState = tabPageStates[activeTabIndex]
                val pathInfo = Utils.queryPath(url)
                val pageConfig = appConfig.modules[pathInfo.pagePath]
                val mergedPageConfig = Utils.mergePageConfig(appConfig.app, pageConfig)

                // 更新页面配置和样式
                syncTabBarState(pathInfo.pagePath)
                setInitialStyle(mergedPageConfig)
                activeTabState?.let { state ->
                    state.pathInfo = pathInfo
                    state.root = pageConfig?.root ?: "main"
                    state.configInfo = mergedPageConfig
                    state.bridgeStarted = false
                    // 页面身份被替换，清掉上一任页面的隐藏标记，否则会跨 redirectTo 泄漏到新页面
                    state.homeButtonHidden.value = false
                    state.statusBarVisible = null
                }

                currentBridge.destroy(true)
                // 更新当前 bridge 的配置
                currentBridge.updateOptions(
                    pathInfo = pathInfo,
                    root = pageConfig?.root ?: "main",
                    configInfo = mergedPageConfig
                )
                currentBridge.init(false)
                if (activeTabState != null && activeTabIndex >= 0) {
                    withTabWebViewPageLoaded(activeTabIndex) {
                        if (!activeTabState.bridgeStarted) {
                            LogUtils.d(tag, "Tab page loaded, restarting bridge: index=$activeTabIndex")
                            activeTabState.bridgeStarted = true
                            currentBridge.start()
                        }
                    }
                } else {
                    withWebViewPageLoaded {
                        LogUtils.d(tag, "Page loaded, restarting bridge")
                        currentBridge.start()
                    }
                }
            }
        }
    }

    fun getMiniProgram(): MiniProgram {
        return this.miniProgram
    }


    fun destroyFromHost() {
        destroyedByHost = true
        initializationJob?.cancel()
        webViewReadyCallbacks.clear()
        pageReadyCallback = null
        tabPageStates.values.forEach { state ->
            state.webViewReadyCallbacks.clear()
            state.pageReadyCallback = null
        }
        suspendForMiniProgramNavigation()
        prepareForColdRestart()
        // Remove only tasks rooted in Dimina; never remove the host's shared task.
        if (isTaskRoot) finishAndRemoveTask() else finish()
    }
}

/** The original full-screen host. A page has the same controller in both presentation modes. */
class DiminaActivity : ComponentActivity() {
    internal val page = DiminaPage(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val program = readCurrentMiniProgram(intent)
        if (program == null) {
            if (isTaskRoot) finishAndRemoveTask() else finish()
            return
        }
        enableEdgeToEdge()
        if (!page.onCreate(program, intent.getStringExtra(EVENT_CHANNEL_ID_KEY), window.decorView.rootView)) return
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = page.handleUserBackPress()
        })
        setContent { page.Content() }
        page.startLoading()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readCurrentMiniProgram(intent)?.let { page.onNewIntent(intent, it) }
    }

    override fun onStart() {
        super.onStart()
        page.onStart()
    }

    override fun onResume() {
        super.onResume()
        page.onResume()
    }

    override fun onPause() {
        page.onPause()
        super.onPause()
    }

    override fun onStop() {
        page.onStop()
        super.onStop()
    }

    override fun onDestroy() {
        page.onDestroy()
        super.onDestroy()
    }

    internal fun isInteractivePageWebView(source: WebView) = page.isInteractivePageWebView(source)

    // Retain the SDK's Activity API, including the existing JVM method signatures.
    fun adjustViewPosition(bottom: Double) = page.adjustViewPosition(bottom)
    fun handleChooseMedia(
        type: MediaType,
        count: Int,
        allowAlbum: Boolean,
        allowCamera: Boolean,
        captureOptions: VideoCaptureOptions = VideoCaptureOptions(),
        callback: (List<String>) -> Unit,
    ) = page.handleChooseMedia(type, count, allowAlbum, allowCamera, captureOptions, callback)
    fun handleChooseMessageFile(
        intent: Intent,
        callback: (Boolean, List<Uri>) -> Unit,
    ): Boolean = page.handleChooseMessageFile(intent, callback)
    fun showActionSheet(
        options: List<String>,
        itemColor: String = "#000000",
        alertText: String = "",
        callback: (Int) -> Unit,
    ) = page.showActionSheet(options, itemColor, alertText, callback)
    fun handleAddContact(callback: (Boolean) -> Unit) = page.handleAddContact(callback)
    fun handleChooseContact(callback: (Boolean, JSONObject) -> Unit) = page.handleChooseContact(callback)
    fun handleScanCode(options: ScanCodeOptions, callback: (Boolean, JSONObject) -> Unit) = page.handleScanCode(options, callback)
    fun handleBluetoothPermission(callback: (Boolean) -> Unit) = page.handleBluetoothPermission(callback)
    fun handleNearbyWifiPermission(callback: (Boolean) -> Unit) = page.handleNearbyWifiPermission(callback)
    fun handleAuthorization(permissions: Array<String>, callback: (Boolean) -> Unit) = page.handleAuthorization(permissions, callback)
    fun handleOpenAppSettings(callback: () -> Unit): Boolean = page.handleOpenAppSettings(callback)
    fun getSoftKeyboardHeight(rootView: View, callback: (Int) -> Unit) = page.getSoftKeyboardHeight(rootView, callback)
    fun isTabBarPageUrl(url: String): Boolean = page.isTabBarPageUrl(url)
    fun hideHomeButton() = page.hideHomeButton()
    fun showNavigationBarLoading() = page.showNavigationBarLoading()
    fun hideNavigationBarLoading() = page.hideNavigationBarLoading()
    fun enableAlertBeforeUnload(message: String) = page.enableAlertBeforeUnload(message)
    fun disableAlertBeforeUnload() = page.disableAlertBeforeUnload()
    fun pageStackSize(): Int = page.pageStackSize()
    fun navigateBack(delta: Int = 1): Boolean = page.navigateBack(delta)
    fun switchTab(url: String): Boolean = page.switchTab(url)
    fun cancelActiveWebViewTouch() = page.cancelActiveWebViewTouch()
    fun getTabBarItemCount(): Int = page.getTabBarItemCount()
    fun setTabBarStyle(
        color: String?,
        selectedColor: String?,
        backgroundColor: String?,
        borderStyle: String?,
    ) = page.setTabBarStyle(color, selectedColor, backgroundColor, borderStyle)
    fun setTabBarItem(
        index: Int,
        text: String?,
        iconPath: String?,
        selectedIconPath: String?,
    ) = page.setTabBarItem(index, text, iconPath, selectedIconPath)
    fun showTabBar() = page.showTabBar()
    fun hideTabBar() = page.hideTabBar()
    fun setTabBarBadge(index: Int, text: String) = page.setTabBarBadge(index, text)
    fun removeTabBarBadge(index: Int) = page.removeTabBarBadge(index)
    fun showTabBarRedDot(index: Int) = page.showTabBarRedDot(index)
    fun hideTabBarRedDot(index: Int) = page.hideTabBarRedDot(index)
    fun setNavigationBarTitle(title: String) = page.setNavigationBarTitle(title)
    fun setNavigationBarColor(frontColor:String, backgroundColor: String) = page.setNavigationBarColor(frontColor, backgroundColor)
    fun pageScrollTo(scrollTop: Int, duration: Int) = page.pageScrollTo(scrollTop, duration)
    fun <T> runWithBridgeContext(sourceBridge: Bridge, action: () -> T): T = page.runWithBridgeContext(sourceBridge, action)
    fun handleNativeComponentAction(apiName: String, params: JSONObject): Boolean = page.handleNativeComponentAction(apiName, params)
    fun dispatchNativeComponentTouch(params: JSONObject, sourceBridge: Bridge? = null): Boolean = page.dispatchNativeComponentTouch(params, sourceBridge)
    fun clearNativeComponents(sourceBridge: Bridge? = null) = page.clearNativeComponents(sourceBridge)
    fun onDomReady() = page.onDomReady()
    @Composable
    fun DiminaContent(
        miniProgram: MiniProgram,
        isLoading: State<Boolean>,
        modifier: Modifier = Modifier,
    ) = page.DiminaContent(miniProgram, isLoading, modifier)
    fun isMiniProgramForeground(): Boolean = page.isMiniProgramForeground()
    suspend fun loadMapOverlayImage(source: String): android.graphics.Bitmap = page.loadMapOverlayImage(source)
    fun hideMiniProgram() = page.hideMiniProgram()
    fun navigateToMiniProgram(target: MiniProgram) = page.navigateToMiniProgram(target)
    fun navigateBackMiniProgram(extraData: JSONObject): Boolean = page.navigateBackMiniProgram(extraData)
    fun exitMiniProgram() = page.exitMiniProgram()
    fun restartMiniProgram(path: String) = page.restartMiniProgram(path)
    fun applyUpdate() = page.applyUpdate()
    fun reLaunchTo(url: String) = page.reLaunchTo(url)
    @Composable
    fun LoadingAnimation(miniProgram: MiniProgram) = page.LoadingAnimation(miniProgram)
    fun updatePath(url: String) = page.updatePath(url)
    fun getMiniProgram(): MiniProgram = page.getMiniProgram()

    companion object {
        const val MINI_PROGRAM_KEY = "mini_program"
        private const val EVENT_CHANNEL_ID_KEY = "dimina_event_channel_id"
        internal val activityRegistry = MiniProgramActivityRegistry<DiminaPage>()

        /** 小程序前后台判据的唯一真相源，见 [DiminaActivity.onStart]/[DiminaActivity.onStop]。 */
        internal val visibilityTracker = MiniProgramVisibilityTracker<DiminaPage>()

        private const val HOST_GENERATION_KEY = "dimina_host_generation"
        private const val HOST_SESSION_KEY = "dimina_host_session"
        private val hostSession = java.util.UUID.randomUUID().toString()
        private var hostGeneration = 0L
        internal val pendingLaunches = mutableSetOf<String>()
        internal val returnTasks = mutableMapOf<String, Int>()

        private fun isObsoleteHostLaunch(intent: Intent): Boolean {
            // TaskInfo.baseIntent may use the boot ClassLoader. On Android 12, even a
            // string lookup unparcels all extras, including our MiniProgram Parcelable.
            intent.setExtrasClassLoader(MiniProgram::class.java.classLoader)
            // A previous process's saved Intent is a legitimate cold restore, not an
            // in-flight launch canceled by this process's destroyAllMiniPrograms call.
            return intent.getStringExtra(HOST_SESSION_KEY) == hostSession &&
                intent.getLongExtra(HOST_GENERATION_KEY, hostGeneration) != hostGeneration
        }

        private fun getMiniProgramFromIntent(intent: Intent): MiniProgram? {
            intent.setExtrasClassLoader(MiniProgram::class.java.classLoader)
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(MINI_PROGRAM_KEY, MiniProgram::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(MINI_PROGRAM_KEY) as? MiniProgram
            }
        }

        private fun readCurrentMiniProgram(intent: Intent?): MiniProgram? {
            if (intent == null) return null
            return try {
                if (isObsoleteHostLaunch(intent)) null else getMiniProgramFromIntent(intent)?.takeUnless {
                    // A task restored from Recents can predate the current card.
                    findLiveActivity(it.appId)?.embedded != null
                }
            } catch (error: RuntimeException) {
                LogUtils.w("DiminaActivity", "Skipping unreadable mini program launch: ${error.message}")
                null
            }
        }

        private fun retainedMiniProgramAppId(intent: Intent?): String? {
            if (intent == null) return null
            return try {
                if (isObsoleteHostLaunch(intent)) return null
                val uriAppId = MiniProgramTaskIdentity.appId(intent, hostSession, hostGeneration)
                // Android may strip the extras from task metadata. Validate any payload it retains.
                if (!intent.hasExtra(MINI_PROGRAM_KEY)) return uriAppId
                val program = getMiniProgramFromIntent(intent) ?: return null
                program.appId.takeIf { uriAppId == null || uriAppId == it }
            } catch (error: RuntimeException) {
                // Reading even the session string can decode an older task's Parcelable extras,
                // and schema drift or R8 class reuse can throw RuntimeException beyond BadParcelableException.
                LogUtils.w("DiminaActivity", "Skipping unreadable retained mini program task: ${error.message}")
                null
            }
        }

        /** True means the launch was handled. Actual visibility is reported by onStart/onStop. */
        internal fun resumeRetainedMiniProgram(context: Context, appId: String): Boolean {
            val activity = findLiveActivity(appId)
            // Moving an already visible failure dialog to the front can put the launcher
            // behind it on Android 9. Keep the original path back to the host.
            if (activity?.pageLoadFailed?.value == true && activity.isPageResumed) return true
            if (!Dimina.getInstance().isMultiTaskEnabled()) {
                // A shared host task cannot be selected by moving the whole task forward.
                return context === activity?.hostActivity
            }
            val manager = context.getSystemService(ActivityManager::class.java)
            val tasks = manager.appTasks
            val task = MiniProgramTaskLookup.find(
                tasks, activity?.taskId, appId,
                taskId = { it.taskInfo.taskIdCompat },
                rootAppId = { task ->
                    val intent = task.taskInfo.baseIntent
                    if (intent.component?.className == DiminaActivity::class.java.name) {
                        retainedMiniProgramAppId(intent)
                    } else null
                },
            ) ?: return false
            // A Recents switch backgrounds the app without setting retainedByHost. On some
            // devices moveToFront() then returns normally but leaves the host in front (#471).
            // The host may already be in onResume while the previous page is paused but
            // still counted as visible until onStop.
            if (activity != null && (!activity.isPageResumed || !visibilityTracker.isForeground(appId))) {
                try {
                    val info = task.taskInfo
                    val root = info.baseIntent
                    if (info.taskIdCompat == activity.taskId && info.numActivities > 0 &&
                        root.component == activity.componentName && retainedMiniProgramAppId(root) == appId
                    ) {
                        // NEW_TASK on this active AppTask brings its whole stack forward. Drop
                        // MULTIPLE_TASK and the old launch extras so onNewIntent cannot reload a page.
                        val resume = root.cloneFilter().setFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION,
                        )
                        task.startActivity(context, resume, null)
                        return true
                    }
                } catch (error: RuntimeException) {
                    LogUtils.w("DiminaActivity", "Falling back to moveToFront: ${error.message}")
                }
            }
            task.moveToFront()
            return true
        }

        private fun findLiveActivity(appId: String): DiminaPage? =
            activityRegistry.lastMatching(appId) { !it.isFinishing && !it.isDestroyed }

        internal fun openMiniProgram(context: Activity, program: MiniProgram, eventChannelId: String? = null) {
            // Page navigation belongs to the current task; only app launches may reuse a task.
            if (!program.root) {
                launch(context, program, null, eventChannelId)
                return
            }
            val existing = findLiveActivity(program.appId)
            check(existing?.embedded == null) { "Mini program is attached to an embedded container" }
            if (existing?.taskId != context.taskId) returnTasks[program.appId] = context.taskId
            if (existing != null && !existing.isFinishing && !existing.isDestroyed) {
                activityRegistry.snapshot(program.appId).forEach { activity ->
                    activity.miniProgram = activity.miniProgram.copy(
                        openerAppId = program.openerAppId,
                        referrerExtraData = program.referrerExtraData,
                        scene = program.scene,
                    )
                }
            }
            // The Android task may survive after all its Activity objects were reclaimed.
            // Queue the new entry even in that case, before restoring the task.
            MiniApp.getInstance().setPendingAppShowOptions(
                program.appId, MiniProgramEntryOptions.from(program, existing?.getLaunchReferrerInfo()),
            )
            if (resumeRetainedMiniProgram(context, program.appId)) {
                RuntimeDiagnostics.launch("launch-resumed", program.appId, program.path)
                // Only a resumed page has no upcoming onStart or onResume to deliver the entry.
                if (visibilityTracker.isForeground(program.appId) && existing?.isPageResumed == true) {
                    existing.dispatchMiniProgramShow()
                }
                return
            }
            MiniApp.getInstance().consumePendingAppShowOptions(program.appId)
            // A second tap can arrive before the first Activity's onCreate registers its task.
            if (!pendingLaunches.add(program.appId)) return
            try {
                // Excluded tasks are trimmed by Android when another task becomes active.
                // Keep a normal task so switching mini programs does not destroy its pages.
                launch(context, program, if (Dimina.getInstance().isMultiTaskEnabled()) {
                    val flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK
                    // Before Android 12, switching to the host can evict a same-affinity task
                    // from getAppTasks(). Use the root's appId URI as its document identity.
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) flags or Intent.FLAG_ACTIVITY_NEW_DOCUMENT else flags
                } else null)
            } catch (error: Exception) {
                pendingLaunches.remove(program.appId)
                throw error
            }
        }

        @androidx.annotation.MainThread
        internal fun hideMiniProgramFromHost(appId: String): Boolean {
            val activity = activityRegistry.lastRegistered(appId) ?: return false
            activity.hideMiniProgram()
            return true
        }

        fun launch(
            context: Context,
            miniProgram: MiniProgram,
            flag: Int? = null,
        ) = launch(context, miniProgram, flag, null)

        private fun launch(
            context: Context,
            miniProgram: MiniProgram,
            flag: Int?,
            eventChannelId: String?,
        ) {
            // Direct Activity launches and non-root page launches bypass task reuse.
            check(findLiveActivity(miniProgram.appId)?.embedded == null) {
                "Mini program is attached to an embedded container"
            }
            val intent = Intent(context, DiminaActivity::class.java).apply {
                if (miniProgram.root) {
                    MiniProgramTaskIdentity.attach(this, miniProgram.appId, hostSession, hostGeneration)
                }
                putExtra(MINI_PROGRAM_KEY, miniProgram)
                eventChannelId?.let { putExtra(EVENT_CHANNEL_ID_KEY, it) }
                putExtra(HOST_GENERATION_KEY, hostGeneration)
                putExtra(HOST_SESSION_KEY, hostSession)
                flag?.let {
                    addFlags(flag)
                }
            }
            context.startActivity(intent)
        }

        /**
         * 宿主主动关闭指定小程序。必须从最上层 Activity 进入正常 exit 链路，不能直接
         * closeAll/clear：后两者不会恢复跨小程序来源，也会绕开 Page/App 隐藏顺序。
         */
        @androidx.annotation.MainThread
        internal fun closeMiniProgramFromHost(appId: String): Boolean {
            val activity = activityRegistry.lastRegistered(appId) ?: return false
            activity.exitMiniProgram()
            return true
        }

        internal fun canEvictRetainedApp(appId: String): Boolean {
            val activity = activityRegistry.lastRegistered(appId) ?: return true
            return activity.retainedByHost && !visibilityTracker.isForeground(appId)
        }

        @androidx.annotation.MainThread
        internal fun destroyAllMiniProgramsFromHost() {
            hostGeneration++
            pendingLaunches.clear()
            returnTasks.clear()
            activityRegistry.closeEveryApp { activity ->
                activity.destroyFromHost()
            }
        }

        internal fun closeForUninstall(appId: String) {
            activityRegistry.lastRegistered(appId)?.embedded?.let {
                it.closeProgram(appId, uninstall = true)
                return
            }
            activityRegistry.closeAll(appId) { activity ->
                activity.prepareForColdRestart()
                activity.finish()
            }
        }
    }
}
