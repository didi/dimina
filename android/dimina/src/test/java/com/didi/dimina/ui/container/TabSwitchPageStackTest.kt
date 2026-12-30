package com.didi.dimina.ui.container

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 固定 Android 容器侧与逻辑层配合的 tabSwitch / deferPageStack 协议接线。
 *
 * 以前在已缓存的 tab 之间切换时，逻辑层页面栈会停留在上一个 tab；业务代码按“目标路由 === 栈顶”
 * 判断是否已展示时，就会跳过 switchTab。修复的关键是容器侧接线而不是单独的算法：
 * 容器必须在 pageShow 之前发送 tabSwitch、以 deferPageStack 启动 tab 页，并在延迟加载的页面
 * 提前销毁时通过 pageUnload 清理待定切换状态。
 *
 * JVM 检查消息顺序和路由销毁条件。TabSwitchDeviceTest 在 Android 上验证两种模式的实际切换和布局。
 */
class TabSwitchPageStackTest {

    private fun sourceOf(relativePath: String): String {
        val candidates = listOf(relativePath, "dimina/$relativePath").map(::File)
        val found = candidates.firstOrNull(File::isFile)
            ?: throw AssertionError(
                "$relativePath 不存在，当前工作目录为 ${File(".").absolutePath}，已尝试 ${candidates.map(File::getPath)}",
            )
        return found.readText()
    }

    private val activitySource: String by lazy {
        sourceOf("src/main/kotlin/com/didi/dimina/ui/container/DiminaActivity.kt")
    }

    private val bridgeSource: String by lazy {
        sourceOf("src/main/kotlin/com/didi/dimina/core/Bridge.kt")
    }

    /** 读取 `fun [name]` 的花括号方法体，方法声明不存在时直接失败。 */
    private fun bodyOf(source: String, name: String): String {
        val match = Regex("""\n\s*(?:(?:private|internal)\s+)?(?:override\s+)?fun $name\([^)]*\)\s*\{""").find(source)
            ?: throw AssertionError("源码中未找到方法 $name")
        val open = match.range.last

        var depth = 0
        for (i in open until source.length) {
            when (source[i]) {
                '{' -> depth++
                '}' -> if (--depth == 0) return source.substring(open + 1, i)
            }
        }
        throw AssertionError("读取 $name 方法体时括号不匹配")
    }

    @Test
    fun `Bridge notifies the service with the active tab bridge and page path`() {
        val notify = bodyOf(bridgeSource, "notifyTabSwitch")
        assertTrue(
            "Bridge.notifyTabSwitch 必须向逻辑层发送 tabSwitch 消息。源码：\n$notify",
            notify.contains("\"tabSwitch\""),
        )
        assertTrue(
            "tabSwitch 必须携带目标 bridgeId。源码：\n$notify",
            notify.contains("put(\"bridgeId\", id)"),
        )
        assertTrue(
            "tabSwitch 必须携带页面路径，供逻辑层处理待定 tab。源码：\n$notify",
            notify.contains("put(\"pagePath\", options.pathInfo.pagePath)"),
        )
    }

    @Test
    fun `Bridge forwards deferPageStack when a tab page reports resourceLoaded`() {
        assertTrue(
            "普通页面应保留原有的 Bridge.start 签名并立即入栈",
            bridgeSource.contains("fun start(visible: Boolean? = null) = start(visible, deferPageStack = false)"),
        )
        val start = bodyOf(bridgeSource, "start")
        assertTrue(
            "Bridge.start 必须保存 deferPageStack，供 resourceLoaded 使用。源码：\n$start",
            start.contains("this.deferPageStack = deferPageStack"),
        )
        val forward = bodyOf(bridgeSource, "forwardToService")
        assertTrue(
            "只有 resourceLoaded 会把 deferPageStack 传给逻辑层。源码：\n$forward",
            forward.contains("type == \"resourceLoaded\" && deferPageStack"),
        )
        assertTrue(
            "deferPageStack 必须在 resourceLoaded 消息发出前写入。源码：\n$forward",
            forward.indexOf("deferPageStack") < forward.indexOf("options.jscore.postMessage"),
        )
    }

    @Test
    fun `Bridge unloads a tab whose switch was announced or deferred before loading finished`() {
        val destroy = bodyOf(bridgeSource, "destroy")
        val unloadIndex = destroy.indexOf("\"pageUnload\"")
        val guardStart = destroy.lastIndexOf("if (", unloadIndex)
        val unloadGuard = if (unloadIndex >= 0 && guardStart >= 0) {
            destroy.substring(guardStart, unloadIndex)
        } else {
            destroy
        }
        assertTrue(
            "pageUnload 也必须清理尚未加载完成就销毁的待定 tabSwitch。源码：\n$unloadGuard",
            unloadGuard.contains("hadDeferredPage") && unloadGuard.contains("hadTabSwitch"),
        )
        assertTrue(
            "tabSwitchNotified 只能消费一次，保证重复 destroy 幂等。源码：\n$destroy",
            destroy.contains("tabSwitchNotified = false"),
        )
    }

    @Test
    fun `switchTabInRoot sends tabSwitch between pageHide and pageShow`() {
        val switchTabInRoot = bodyOf(activitySource, "switchTabInRoot")
        val pageHide = switchTabInRoot.indexOf(".pageHide()")
        val tabSwitch = switchTabInRoot.indexOf(".notifyTabSwitch()")
        val pageShow = switchTabInRoot.indexOf(".pageShow()")
        assertTrue(
            "switchTabInRoot 必须在 pageShow 之前把目标 tab 通知逻辑层。源码：\n$switchTabInRoot",
            pageHide >= 0 && tabSwitch > pageHide && pageShow > tabSwitch,
        )
        assertTrue(
            "仅激活的嵌入页可以立即显示并同步视口",
            switchTabInRoot.substring(tabSwitch, pageShow).contains("embedded == null || embedded.isActive(this)") &&
                switchTabInRoot.indexOf(".notifyViewport()") > pageShow,
        )
    }

    @Test
    fun `tab pages start with deferPageStack and report their selected tab`() {
        val ready = bodyOf(activitySource, "onTabWebViewReady")
        val notify = ready.indexOf(".notifyTabSwitch()")
        val start = ready.indexOf(".start(")
        assertTrue(
            "选中的 tab 必须先发送 tabSwitch，再启动 bridge。源码：\n$ready",
            notify >= 0 && start > notify,
        )
        assertTrue(
            "tab 页 bridge 必须以 deferPageStack=true 启动。源码：\n$ready",
            ready.contains("deferPageStack = true"),
        )
        assertTrue(
            "加载过程中被替代的冷启动 tab 不能按可见状态启动。源码：\n$ready",
            ready.contains("val isSelected = index == selectedTabIndex.intValue") &&
                ready.contains("visible = isSelected && isPageResumed"),
        )
    }

    @Test
    fun `tab webviews keep their own navigation padding across tab switches`() {
        val content = bodyOf(activitySource, "DiminaContent")
        assertTrue(
            "tab 容器需要按每个 tab 自己的导航样式保留顶部内边距，避免切换时重新调整 WebView 尺寸。源码：\n$content",
            content.contains("val tabTopPadding = if (embedded != null ||") &&
                content.contains("tabPageStates[tabIndex]?.configInfo?.navigationStyle == \"custom\"") &&
                content.contains("padding(top = tabTopPadding)") &&
                content.contains("top = if (useTabBarContainer.value || isCustomNavigation)"),
        )
        assertTrue(
            "全屏默认导航 tab 使用 Material 顶栏的实际内边距和高度。源码：\n$content",
            content.contains("defaultNavigationTopPadding = TopAppBarDefaults.windowInsets.asPaddingValues().calculateTopPadding() +") &&
                content.contains("TopAppBarDefaults.TopAppBarExpandedHeight"),
        )
    }
}
