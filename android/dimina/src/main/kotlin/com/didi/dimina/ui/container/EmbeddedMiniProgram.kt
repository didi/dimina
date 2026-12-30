package com.didi.dimina.ui.container

import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.annotation.MainThread
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.Constraints
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.didi.dimina.api.route.MiniProgramOperationGuard
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.core.JsCore
import com.didi.dimina.core.MiniApp
import com.didi.dimina.core.PageStateTeardown
import com.didi.dimina.core.RemoteUpdateManager
import com.didi.dimina.core.RuntimeDiagnostics
import org.json.JSONObject
import kotlin.math.floor
import kotlin.math.roundToInt

internal val LocalEmbeddedPage = staticCompositionLocalOf<DiminaPage?> { null }

/** Deliver the covered part of the card even when the host moves it under an open IME. */
internal fun View.observeEmbeddedKeyboard(page: DiminaPage, change: (Int, Boolean) -> Unit) {
    val location = IntArray(2)
    var inset = 0
    var lastHeight = 0
    var wasFocused = false
    fun update() {
        val focused = inset > 0 && isShown && page.getActiveBridge()?.options?.webview?.hasFocus() == true
        val overlap = if (focused) {
            getLocationInWindow(location)
            val keyboardTop = rootView.height - inset
            (location[1] + height - keyboardTop).coerceIn(0, height)
        } else 0
        if (overlap != lastHeight || focused != wasFocused) {
            lastHeight = overlap
            wasFocused = focused
            change(overlap, focused)
        }
    }
    // A focus transfer or a sheet animation need not dispatch new window insets.
    val observer = ViewTreeObserver.OnPreDrawListener { update(); true }
    page.getSoftKeyboardHeight(this) { height ->
        if (inset == 0 && height > 0) viewTreeObserver.addOnPreDrawListener(observer)
        if (inset > 0 && height == 0) viewTreeObserver.removeOnPreDrawListener(observer)
        inset = height
        update()
    }
    addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(view: View) = view.requestApplyInsets()
        override fun onViewDetachedFromWindow(view: View) {
            view.viewTreeObserver.removeOnPreDrawListener(observer)
            inset = 0
            lastHeight = 0
            wasFocused = false
        }
    })
}

internal data class EmbeddedViewport(val width: Int, val height: Int) {
    fun bounds(): JSONObject = JSONObject()
        .put("windowWidth", width)
        .put("windowHeight", height)

    fun applyTo(info: JSONObject): JSONObject = info
        .put("windowWidth", width)
        .put("windowHeight", height)
        .put("screenTop", 0)
        .put("statusBarHeight", 0)
        .put("safeArea", JSONObject()
            .put("left", 0).put("top", 0).put("right", width).put("bottom", height)
            .put("width", width).put("height", height))

    companion object {
        // Chromium rounds the CSS viewport up. At 2.625x the nearest
        // physical width for 350dp is 919px, which would produce 351 CSS px.
        fun renderPixels(pixels: Int, density: Float): Int {
            if (pixels <= 0 || density < 1f) return pixels
            val dp = (pixels / density).roundToInt()
            return floor(dp * density).toInt().coerceIn(1, pixels)
        }

        fun fromPixels(width: Int, height: Int, density: Float): EmbeddedViewport? {
            if (width <= 0 || height <= 0 || density <= 0 || !density.isFinite()) return null
            return EmbeddedViewport((width / density).roundToInt(), (height / density).roundToInt())
                .takeIf { it.width > 0 && it.height > 0 }
        }
    }
}

/** Keep the native slot intact and constrain just the WebView to its CSS viewport. */
internal fun Modifier.embeddedViewport(onSize: (Int, Int) -> Unit): Modifier = layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val child = measurable.measure(Constraints.fixed(
        EmbeddedViewport.renderPixels(width, density),
        EmbeddedViewport.renderPixels(height, density),
    ))
    layout(width, height) {
        onSize(width, height)
        child.place(0, 0)
    }
}

/**
 * A child view stack owned by one host. Its lifecycle is bounded by the Activity
 * and can end earlier, for example when a native sheet is dismissed.
 */
class EmbeddedMiniProgram internal constructor(
    private val activity: ComponentActivity,
    private val parent: ViewGroup,
    private val onClose: () -> Unit,
) : AutoCloseable, DefaultLifecycleObserver {
    private class Entry(val page: DiminaPage, val view: ComposeView) {
        val surface = FrameLayout(view.context).apply {
            addView(view, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        var started = false
        var resumed = false
        var loading = false
    }

    private class EmbeddedRoot(activity: ComponentActivity) : FrameLayout(activity)

    private val root = EmbeddedRoot(activity)
    private val stack = mutableListOf<Entry>()
    private var visible = true
    private var closing = false
    @Volatile
    var isClosed = false
        private set

    // Keep subscriptions per runtime, across page pushes and tab switches.
    private val listeners = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val lastSizes = mutableMapOf<String, EmbeddedViewport>()
    private val pendingUpdates = mutableSetOf<String>()
    internal val operationGuard = MiniProgramOperationGuard()

    internal fun mount(program: MiniProgram) {
        require(program.root && program.appId.isNotBlank()) { "Expected a root mini program with an appId" }
        check(!activity.isFinishing && !activity.isDestroyed) { "Host has already closed" }
        check((0 until parent.childCount).none { parent.getChildAt(it) is EmbeddedRoot }) {
            "The container already hosts a mini program"
        }
        check(!MiniApp.getInstance().isRunning(program.appId)) { "Mini program is already running" }
        check(!RemoteUpdateManager.isPackageOperationInProgress(program.appId)) { "Package operation in progress" }
        parent.addView(root, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        try {
            add(program, null)
            activity.lifecycle.addObserver(this)
        } catch (error: Exception) {
            close()
            throw error
        }
    }

    private fun add(program: MiniProgram, channel: String?) {
        val runtime = MiniApp.getInstance()
        if (program.root) RuntimeDiagnostics.launch("launch-start", program.appId, program.path)
        val newRuntime = !runtime.isRunning(program.appId)
        runtime.getJsCore(program.appId, activity)
        val view = ComposeView(activity).apply { id = View.generateViewId() }
        val page = DiminaPage(activity, this)
        val entry = Entry(page, view)
        try {
            // Compose manages its own inset listener. Listen on the native wrapper.
            check(page.onCreate(program, channel, entry.surface)) { "Unable to initialize page" }
            stack.add(entry)
            view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                if (!entry.loading && !page.isDestroyed &&
                    EmbeddedViewport.fromPixels(view.width, view.height, view.resources.displayMetrics.density) != null
                ) {
                    entry.loading = true
                    page.startLoading()
                }
            }
            view.setContent {
                CompositionLocalProvider(LocalEmbeddedPage provides page) { page.Content() }
            }
            root.addView(entry.surface)
            synchronizePages()
        } catch (error: Exception) {
            if (entry in stack) remove(page)
            if (newRuntime) runtime.clear(program.appId)
            throw error
        }
    }

    internal fun push(source: DiminaPage, program: MiniProgram, channel: String?) {
        if (!isTop(source)) return
        if (program.root) {
            // A guest shares the mounted view stack but owns a new runtime.
            check(!MiniApp.getInstance().isRunning(program.appId)) { "Mini program is already running" }
            check(!RemoteUpdateManager.isPackageOperationInProgress(program.appId)) { "Package operation in progress" }
        }
        add(program, channel)
    }

    internal fun replace(source: DiminaPage, program: MiniProgram, restart: Boolean) {
        if (!isTop(source)) return
        val previous = stack.filter { it.page.getMiniProgram().appId == program.appId }
        if (restart) {
            pendingUpdates.remove(program.appId)
            listeners.remove(program.appId)
            lastSizes.remove(program.appId)
        }
        previous.forEach { it.page.preserveMiniAppOnDestroy = true }
        // Create the replacement before removing the last page, so a page
        // reLaunch neither unmounts the host nor backgrounds its runtime.
        add(program, null)
        previous.asReversed().forEach { remove(it.page) }
    }

    internal fun isTop(page: DiminaPage): Boolean =
        !closing && stack.lastOrNull()?.page === page

    /** Installation can finish after a push, a guest launch or even a fresh mount. */
    internal fun packageActivated(appId: String, runtime: JsCore) {
        if (closing || MiniApp.getInstance().peekJsCore(appId) !== runtime) return
        val page = stack.lastOrNull { it.page.getMiniProgram().appId == appId }?.page ?: return
        if (isTop(page)) page.restartAfterUpdate() else pendingUpdates.add(appId)
    }

    /** A guest cannot outlive the app that opened it in this view stack. */
    internal fun closeProgram(appId: String, uninstall: Boolean = false) {
        val start = stack.indexOfFirst { it.page.getMiniProgram().appId == appId }
        if (start < 0 || closing) return
        val outgoing = stack.drop(start).asReversed()
        // Exclude all outgoing pages before removing any of them. Otherwise
        // removing a guest can briefly resume an opener that is also closing.
        outgoing.forEach { entry ->
            val page = entry.page
            DiminaActivity.activityRegistry.unregister(page.getMiniProgram().appId, page)
        }
        outgoing.forEach { entry ->
            val page = entry.page
            if (uninstall && page.getMiniProgram().appId == appId) page.prepareForColdRestart()
            page.pageStateTeardownReason = PageStateTeardown.EXIT
            remove(page)
        }
    }

    internal fun remove(page: DiminaPage) {
        val entry = stack.firstOrNull { it.page === page } ?: return
        stack.remove(entry)
        // A host back press finishes the page directly. A JS pop already
        // removed it from the registry. Both paths must reveal the same owner.
        DiminaActivity.activityRegistry.unregister(page.getMiniProgram().appId, page)
        synchronizePages(entry)
        entry.view.disposeComposition()
        root.removeView(entry.surface)
        val appId = page.getMiniProgram().appId
        if (stack.none { it.page.getMiniProgram().appId == appId }) {
            pendingUpdates.remove(appId)
            listeners.remove(appId)
            lastSizes.remove(appId)
        }
        if (stack.isEmpty() && !closing) close()
    }

    private fun synchronizePages(removed: Entry? = null) {
        // A multi-page pop removes entries from the registry atomically. Never
        // show an intermediate page that is itself about to be removed.
        val active = stack.lastOrNull()?.takeIf {
            visible && !closing &&
                DiminaActivity.activityRegistry.lastRegistered(it.page.getMiniProgram().appId) === it.page
        }
        val restart = active?.page?.takeIf { pendingUpdates.remove(it.getMiniProgram().appId) }
        val entries = if (removed == null) stack else stack + removed
        val state = activity.lifecycle.currentState
        for (entry in entries) {
            val top = entry === active
            if (entry.resumed && (!top || state != Lifecycle.State.RESUMED)) {
                entry.resumed = false
                entry.page.onPause()
            }
            entry.surface.visibility = if (top) View.VISIBLE else View.INVISIBLE
        }
        // Start the new page first to keep the same-app visibility ledger continuous.
        if (active != null && restart == null && !active.started && state.isAtLeast(Lifecycle.State.STARTED)) {
            active.started = true
            active.page.onStart()
        }
        for (entry in entries) {
            if (entry.started && (entry !== active || !state.isAtLeast(Lifecycle.State.STARTED))) {
                entry.started = false
                entry.page.onStop()
            }
        }
        // Remove the outgoing JS route before the revealed page can call a
        // synchronous API in onShow/onResize. Otherwise it can hit the old bridge.
        removed?.page?.onDestroy()
        if (restart != null) {
            // Never re-show old JS against a newly activated resource directory.
            restart.restartAfterUpdate()
            return
        }
        if (active != null && !active.resumed && state == Lifecycle.State.RESUMED) {
            active.resumed = true
            active.page.onResume()
        }
    }

    internal fun surfaceFor(page: DiminaPage): ViewGroup? =
        stack.firstOrNull { it.page === page }?.surface

    internal fun subscribe(appId: String, callbackId: String?) {
        if (callbackId.isNullOrEmpty()) listeners.remove(appId) else listeners[appId] = callbackId
    }

    internal fun windowCallback(appId: String, size: EmbeddedViewport): String? {
        if (lastSizes.put(appId, size) == size) return null
        return listeners[appId]
    }

    internal fun isActive(page: DiminaPage): Boolean =
        visible && !closing && stack.lastOrNull()?.let { it.page === page && it.started } == true

    /** The host chooses whether its back gesture should be offered to this stack. */
    @MainThread
    fun navigateBack(): Boolean {
        val page = stack.lastOrNull()?.page ?: return false
        if (!isActive(page)) return false
        if (page.dismissEmbeddedOverlay()) return true
        if (stack.size == 1) return false
        page.handleUserBackPress()
        return true
    }

    @MainThread
    fun hide() {
        if (isClosed || !visible) return
        visible = false
        root.visibility = View.INVISIBLE
        synchronizePages()
    }

    @MainThread
    fun show() {
        if (isClosed || visible) return
        visible = true
        root.visibility = View.VISIBLE
        synchronizePages()
    }

    override fun onStart(owner: LifecycleOwner) = synchronizePages()
    override fun onResume(owner: LifecycleOwner) = synchronizePages()
    override fun onPause(owner: LifecycleOwner) = synchronizePages()
    override fun onStop(owner: LifecycleOwner) = synchronizePages()
    override fun onDestroy(owner: LifecycleOwner) = close()

    @MainThread
    override fun close() {
        if (isClosed || closing) return
        closing = true
        activity.lifecycle.removeObserver(this)
        stack.toList().asReversed().forEach {
            it.page.pageStateTeardownReason = PageStateTeardown.EXIT
            remove(it.page)
        }
        parent.removeView(root)
        isClosed = true
        onClose()
    }
}
