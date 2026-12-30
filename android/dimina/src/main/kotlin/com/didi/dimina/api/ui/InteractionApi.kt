package com.didi.dimina.api.ui

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.toColorInt
import com.didi.dimina.R
import com.didi.dimina.api.APIResult
import com.didi.dimina.api.AsyncResult
import com.didi.dimina.api.BaseApiHandler
import com.didi.dimina.api.NoneResult
import com.didi.dimina.common.ApiUtils
import com.didi.dimina.ui.container.DiminaPage
import kotlinx.coroutines.delay
import org.json.JSONObject

private const val MODAL_MAX_HEIGHT_FRACTION = 0.9f
private val MODAL_DIVIDER_COLOR = Color.Black.copy(alpha = 0.1f)
private val MODAL_DIVIDER_THICKNESS = 0.5.dp
internal const val MAX_ACTION_SHEET_ITEMS = 6

internal fun parseActionSheetItems(params: JSONObject): Result<List<String>> {
    val itemList = params.optJSONArray("itemList")
    val list = itemList?.let {
        (0 until it.length()).map { index -> it.getString(index) }
    } ?: emptyList()
    if (list.isEmpty()) {
        return Result.failure(IllegalArgumentException("itemList is empty"))
    }
    if (list.size > MAX_ACTION_SHEET_ITEMS) {
        return Result.failure(
            IllegalArgumentException("parameter error: itemList should not be large than $MAX_ACTION_SHEET_ITEMS")
        )
    }
    return Result.success(list)
}

internal fun buildShowModalResult(
    confirmed: Boolean,
    editable: Boolean,
    editedContent: String? = null,
): JSONObject = JSONObject().apply {
    put("confirm", confirmed)
    put("cancel", !confirmed)
    if (editable && confirmed) {
        put("content", editedContent ?: "")
    }
    put("errMsg", "showModal:ok")
}

/**
 * Author: Doslin
 */
class InteractionApi : BaseApiHandler() {
    private companion object {
        const val SHOW_TOAST = "showToast"
        const val SHOW_MODAL = "showModal"
        const val SHOW_LOADING = "showLoading"
        const val HIDE_TOAST = "hideToast"
        const val HIDE_LOADING = "hideLoading"
        const val SHOW_ACTION_SHEET = "showActionSheet"
    }

    override val apiNames = setOf(SHOW_TOAST, SHOW_MODAL, SHOW_LOADING, HIDE_TOAST, HIDE_LOADING, SHOW_ACTION_SHEET)

    private var handler = Handler(Looper.getMainLooper())

    // Toast management
    private var dismissToast: Runnable? = null
    private var currentToastView: ComposeView? = null
    private var currentMaskView: View? = null
    private var currentModalView: ComposeView? = null
    private var currentModalMaskView: View? = null
    private var cancelModal: (() -> Unit)? = null
    private var canCancelOnBack = false

    internal fun dismissModalOnBack(): Boolean {
        if (currentModalView == null) return false
        if (canCancelOnBack) cancelModal?.invoke()
        return true
    }

    override fun handleAction(
        activity: DiminaPage,
        appId: String,
        apiName: String,
        params: JSONObject,
        responseCallback: (String) -> Unit,
    ): APIResult {
        return when (apiName) {
            SHOW_TOAST -> {
                val title = params.optString("title", "")
                val icon = params.optString("icon", "success") // Optional, default "success"
                val duration = params.optInt("duration", 1500) // Optional, default 1500
                val mask = params.optBoolean("mask", false) // Optional, default false
                showToast(
                    context = activity,
                    title = title,
                    icon = icon,
                    duration = duration,
                    mask = mask
                )
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$SHOW_TOAST:ok")
                })
            }

            SHOW_MODAL -> {
                val title = params.optString("title", "")
                val content = params.optString("content", "")
                val showCancel = params.optBoolean("showCancel", true)
                val cancelText = params.optString("cancelText", "取消")
                val cancelColor = params.optString("cancelColor", "#000000")
                val confirmText = params.optString("confirmText", "确定")
                val confirmColor = params.optString("confirmColor", "#576B95")
                val editable = params.optBoolean("editable", false)
                val placeholderText = params.optString("placeholderText", "")

                activity.cancelActiveWebViewTouch()
                showModal(
                    context = activity,
                    title = title,
                    content = content,
                    showCancel = showCancel,
                    cancelText = cancelText,
                    cancelColor = cancelColor,
                    confirmText = confirmText,
                    confirmColor = confirmColor,
                    editable = editable,
                    placeholderText = placeholderText,
                ) { isConfirmed, editedContent ->
                    val resultData = buildShowModalResult(
                        confirmed = isConfirmed,
                        editable = editable,
                        editedContent = editedContent,
                    )
                    ApiUtils.invokeSuccess(params, resultData, responseCallback)
                    ApiUtils.invokeComplete(params, responseCallback, resultData)
                    return@showModal
                }
                NoneResult()
            }

            SHOW_LOADING -> {
                val title = params.optString("title", "")
                val mask = params.optBoolean("mask", false) // Optional, default false
                showToast(
                    context = activity,
                    title = title,
                    icon = "loading",
                    duration = Int.MAX_VALUE,
                    mask = mask
                )
                AsyncResult(JSONObject().apply {
                    put("errMsg", "$SHOW_LOADING:ok")
                })
            }

            HIDE_TOAST -> {
                hideToast(activity)

                AsyncResult(JSONObject().apply {
                    put("errMsg", "$HIDE_TOAST:ok")
                })
            }

            HIDE_LOADING -> {
                hideToast(activity)

                AsyncResult(JSONObject().apply {
                    put("errMsg", "$HIDE_LOADING:ok")
                })
            }

            SHOW_ACTION_SHEET-> {
                val itemColor = params.optString("itemColor", "#000000")
                val alertText = params.optString("alertText", "")
                val list = parseActionSheetItems(params).getOrElse { error ->
                    return ApiUtils.createErrorResponse(apiName, error.message ?: "invalid itemList")
                }

                activity.showActionSheet(list, itemColor, alertText) { index ->
                    val result = JSONObject()
                    if (index == -1) {
                        result.put("errMsg", "$SHOW_ACTION_SHEET:fail cancel")
                        ApiUtils.invokeFail(params, result, responseCallback)
                    } else {
                        result.put("tapIndex", index).put("errMsg", "$SHOW_ACTION_SHEET:ok")
                        ApiUtils.invokeSuccess(params, result, responseCallback)
                    }
                    ApiUtils.invokeComplete(params, responseCallback, result)
                }
                NoneResult()
            }

            else -> super.handleAction(activity, appId, apiName, params, responseCallback)
        }
    }

    private fun overlayRoot(context: Context): ViewGroup? {
        val page = context as? DiminaPage
        val host = page?.hostActivity ?: context as? Activity ?: return null
        if (host.isFinishing || host.isDestroyed || page?.isFinishing == true) return null
        if (page?.embedded != null) return page.embedded.surfaceFor(page)
        return host.window.decorView.rootView as? ViewGroup
    }

    internal fun releasePage() {
        handler.removeCallbacksAndMessages(null)
        removeCurrentToast()
        cancelModal?.invoke()
        currentModalView?.disposeComposition()
        cancelModal = null
        currentModalView = null
        currentModalMaskView = null
    }

    private fun showModal(
        context: Context,
        title: String,
        content: String,
        showCancel: Boolean,
        cancelText: String,
        cancelColor: String,
        confirmText: String,
        confirmColor: String,
        editable: Boolean = false,
        placeholderText: String = "",
        onResult: (Boolean, String?) -> Unit,
    ) {
        handler.post {
            val rootView = overlayRoot(context)
            if (context is DiminaPage && context.embedded != null) {
                if (rootView == null || !context.embedded.isTop(context)) {
                    onResult(false, null)
                    return@post
                }
                // A replacement ends the previous request even if it had no cancel button.
                cancelModal?.invoke()
            }
            if (rootView == null) return@post

            // Remove any existing modal
            currentModalView?.let {
                rootView.removeView(it)
                currentModalView = null
            }

            currentModalMaskView?.let {
                rootView.removeView(it)
                currentModalMaskView = null
            }

            // Add mask
            val maskView = View(context).apply {
                setBackgroundColor(0x80000000.toInt())
                isClickable = true
            }
            rootView.addView(
                maskView,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            currentModalMaskView = maskView

            fun settle(confirmed: Boolean, editedText: String?) {
                if (currentModalMaskView !== maskView) return
                rootView.removeView(maskView)
                rootView.removeView(currentModalView)
                currentModalMaskView = null
                currentModalView = null
                cancelModal = null
                onResult(confirmed, editedText)
            }
            canCancelOnBack = showCancel
            cancelModal = { settle(false, null) }
            val composeView = ComposeView(context).apply {
                setContent {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .wrapContentSize(Alignment.Center)
                    ) {
                        ModalContent(
                            title = title,
                            content = content,
                            showCancel = showCancel,
                            cancelText = cancelText,
                            cancelColor = Color(cancelColor.toColorInt()),
                            confirmText = confirmText,
                            confirmColor = Color(confirmColor.toColorInt()),
                            editable = editable,
                            placeholderText = placeholderText,
                            onCancel = { settle(false, null) },
                            onConfirm = { editedText -> settle(true, editedText) }
                        )
                    }
                }
            }
            rootView.addView(
                composeView,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            currentModalView = composeView
            (context as? DiminaPage)?.overlayShown(DiminaPage.NativeOverlay.MODAL)
        }
    }

    /**
     * Hides the currently displayed toast.
     */
    private fun hideToast(context: Context) {
        // Serialize hide with show, including calls arriving from the service thread.
        handler.post { removeCurrentToast() }
    }

    private fun removeCurrentToast() {
        dismissToast?.let { handler.removeCallbacks(it) }
        dismissToast = null
        // The caller may now be on another Activity. Remove from the owning parent.
        currentToastView?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.disposeComposition()
        }
        currentToastView = null
        currentMaskView?.let { (it.parent as? ViewGroup)?.removeView(it) }
        currentMaskView = null
    }

    private fun showToast(
        context: Context,
        title: String,
        icon: String? = "success",
        duration: Int = 1500,
        mask: Boolean = false,
    ) {

        handler.post {
            // Only cancel the old timeout; queued API calls must retain FIFO order.
            removeCurrentToast()
            val rootView = overlayRoot(context) ?: return@post

            if (mask) {
                val maskView = View(context).apply {
                    setBackgroundColor(0x80000000.toInt())
                    isClickable = true
                }
                rootView.addView(
                    maskView,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                currentMaskView = maskView // Store reference

            }

            val composeView = ComposeView(context).apply {
                setContent {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .wrapContentSize(Alignment.Center)
                    ) {
                        ToastContent(
                            title = title,
                            icon = icon,
                            duration = duration.toLong()
                        )
                    }
                }
            }
            rootView.addView(
                composeView,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            currentToastView = composeView // Store reference

            // A timeout belongs to this presentation, never to a later loading/toast.
            if (duration != Int.MAX_VALUE) {
                val dismiss = Runnable {
                    if (currentToastView === composeView) removeCurrentToast()
                }
                dismissToast = dismiss
                handler.postDelayed(dismiss, duration.toLong().coerceAtLeast(0))
            }
        }
    }
}

@Composable
fun ToastContent(
    title: String,
    icon: String?,
    duration: Long,
) {
    // Auto-dismiss after duration
    LaunchedEffect(Unit) {
        delay(duration)
    }

    Box(
        modifier = Modifier
            .size(120.dp, 120.dp)
            .background(Color(0xFF333333), RoundedCornerShape(8.dp)),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(20.dp)
        ) {
            // Icon or Image
            when (icon) {
                "success" -> {
                    Icon(
                        painter = painterResource(id = R.drawable.ic_success),
                        contentDescription = "Success",
                        tint = Color.White,
                        modifier = Modifier.size(40.dp)
                    )
                }

                "error" -> {
                    Icon(
                        painter = painterResource(id = R.drawable.ic_error),
                        contentDescription = "Error",
                        tint = Color.White,
                        modifier = Modifier.size(40.dp)
                    )
                }

                "loading" -> {
                    CircularProgressIndicator(
                        color = Color.White,
                        modifier = Modifier.size(24.dp),
                        strokeWidth = 2.dp
                    )
                }

                else -> {
                    // No icon for "none" or invalid values
                }
            }

            // Title
            Text(
                text = title,
                color = Color.White,
                fontSize = 14.sp,
                textAlign = TextAlign.Center,
                maxLines = if (icon == "success" || icon == "error" || icon == "loading") 1 else 2
            )
        }
    }
}

/**
 * Composable function to define the modal UI.
 */
@Composable
fun ModalContent(
    title: String,
    content: String,
    showCancel: Boolean,
    cancelText: String,
    cancelColor: Color,
    confirmText: String,
    confirmColor: Color,
    editable: Boolean = false,
    placeholderText: String = "",
    onCancel: () -> Unit,
    onConfirm: (String?) -> Unit,
) {
    var inputText by remember(content) { mutableStateOf(content) }
    BoxWithConstraints {
        val contentScrollState = rememberScrollState()
        Column(
            modifier = Modifier
                .fillMaxWidth(0.8f)
                .heightIn(max = maxHeight * MODAL_MAX_HEIGHT_FRACTION)
                .background(Color.White, RoundedCornerShape(12.dp))
                .clip(RoundedCornerShape(12.dp))
                .padding(top = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Title
            if (title.isNotEmpty()) {
                Text(
                    text = title,
                    color = Color.Black.copy(alpha = 0.9f),
                    fontSize = 17.sp,
                    lineHeight = 23.8.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 24.dp, end = 24.dp, bottom = 16.dp)
                )
            }

            // Content or editable input
            if (editable) {
                OutlinedTextField(
                    value = inputText,
                    onValueChange = { inputText = it },
                    placeholder = if (placeholderText.isNotEmpty()) {
                        { Text(text = placeholderText, color = Color.Black.copy(alpha = 0.35f)) }
                    } else {
                        null
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(
                            start = 24.dp,
                            top = if (title.isEmpty()) 8.dp else 0.dp,
                            end = 24.dp,
                            bottom = 24.dp
                        ),
                    singleLine = true,
                )
            } else if (content.isNotEmpty()) {
                Box(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(contentScrollState)
                        .padding(
                            start = 24.dp,
                            top = if (title.isEmpty()) 16.dp else 0.dp,
                            end = 24.dp,
                            bottom = 32.dp
                        )
                ) {
                    Text(
                        text = content,
                        color = Color.Black.copy(alpha = 0.5f),
                        fontSize = 17.sp,
                        lineHeight = 23.8.sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }

            HorizontalDivider(
                modifier = Modifier.fillMaxWidth(),
                thickness = MODAL_DIVIDER_THICKNESS,
                color = MODAL_DIVIDER_COLOR
            )

            // Buttons
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                if (showCancel) {
                    TextButton(
                        onClick = onCancel,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                    ) {
                        Text(
                            text = cancelText.take(4),
                            color = cancelColor,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }

                    VerticalDivider(
                        modifier = Modifier.fillMaxHeight(),
                        thickness = MODAL_DIVIDER_THICKNESS,
                        color = MODAL_DIVIDER_COLOR
                    )
                }

                TextButton(
                    onClick = { onConfirm(if (editable) inputText else null) },
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                ) {
                    Text(
                        text = confirmText.take(4),
                        color = confirmColor,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}
