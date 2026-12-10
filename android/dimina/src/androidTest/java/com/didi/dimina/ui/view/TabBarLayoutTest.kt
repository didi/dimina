package com.didi.dimina.ui.view

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.bean.TabBarConfig
import com.didi.dimina.bean.TabBarItem
import com.didi.dimina.ui.theme.DiminaAndroidTheme
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.roundToInt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TabBarLayoutTest {
    @Test
    fun iconAndLabelHaveVerticalSpaceAroundThem() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val icon = File.createTempFile("tabbar-icon", ".png", context.cacheDir)
        val bitmap = Bitmap.createBitmap(24, 24, Bitmap.Config.ARGB_8888)
        try {
            bitmap.eraseColor(Color.RED)
            icon.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            val tabs = TabBarConfig(
                color = "#0000FF",
                selectedColor = "#0000FF",
                list = listOf("看数", "事项", "治理", "智能").mapIndexed { index, text ->
                    TabBarItem(pagePath = "pages/$index", iconPath = icon.path, text = text)
                }
            )
            val measured = CountDownLatch(1)
            lateinit var bounds: Rect
            var selectedIndex = 0
            ActivityScenario.launch<LoadingTestActivity>(
                Intent(context, LoadingTestActivity::class.java)
            ).use { scenario ->
                scenario.onActivity { activity ->
                    activity.setContent {
                        val density = LocalDensity.current.density
                        CompositionLocalProvider(LocalDensity provides Density(density, fontScale = 1f)) {
                            DiminaAndroidTheme {
                                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                                    DiminaTabBar(
                                        tabBarConfig = tabs,
                                        selectedIndex = 0,
                                        appId = "tabbar-layout-test",
                                        filesDir = context.filesDir,
                                        onSelected = { selectedIndex = it },
                                        modifier = Modifier.onGloballyPositioned { coordinates ->
                                            if (measured.count > 0) {
                                                val rect = coordinates.boundsInWindow()
                                                bounds = Rect(
                                                    rect.left.roundToInt(), rect.top.roundToInt(),
                                                    rect.right.roundToInt(), rect.bottom.roundToInt()
                                                )
                                                measured.countDown()
                                            }
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
                assertTrue("The tab bar should be laid out", measured.await(5, TimeUnit.SECONDS))
                assertCenteredContents(scenario, bounds)

                scenario.onActivity { activity ->
                    val x = bounds.left + bounds.width() * 0.875f
                    val y = bounds.bottom - 2f
                    val now = SystemClock.uptimeMillis()
                    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                        val touch = MotionEvent.obtain(now, now, action, x, y, 0)
                        activity.dispatchTouchEvent(touch)
                        touch.recycle()
                    }
                }
                scenario.onActivity { assertEquals(3, selectedIndex) }
            }
        } finally {
            bitmap.recycle()
            icon.delete()
        }
    }

    private fun assertCenteredContents(scenario: ActivityScenario<LoadingTestActivity>, bounds: Rect) {
        val image = Bitmap.createBitmap(bounds.width(), bounds.height(), Bitmap.Config.ARGB_8888)
        try {
            val deadline = SystemClock.uptimeMillis() + 5_000
            do {
                val copied = CountDownLatch(1)
                var result = PixelCopy.ERROR_UNKNOWN
                scenario.onActivity { activity ->
                    PixelCopy.request(activity.window, bounds, image, {
                        result = it
                        copied.countDown()
                    }, Handler(Looper.getMainLooper()))
                }
                assertTrue("The tab bar frame should be captured", copied.await(5, TimeUnit.SECONDS))
                if (result == PixelCopy.SUCCESS) {
                    val iconRows = image.coloredRows { Color.red(it) > 200 && Color.green(it) < 50 }
                    val labelRows = image.coloredRows { Color.blue(it) - Color.red(it) > 38 }
                    if (iconRows.isNotEmpty() && labelRows.isNotEmpty()) {
                        val top = iconRows.first()
                        val bottom = image.height - 1 - labelRows.last()
                        val gap = labelRows.first() - iconRows.last() - 1
                        assertTrue("The label should sit below the icon", gap >= 0)
                        assertTrue(
                            "Expected room above and below the tab contents, got $top px and $bottom px",
                            minOf(top, bottom) >= image.height / 12f
                        )
                        assertTrue(
                            "Expected vertically centered tab contents, got $top px and $bottom px",
                            abs(top - bottom) < image.height / 10f
                        )
                        return
                    }
                }
                SystemClock.sleep(50)
            } while (SystemClock.uptimeMillis() < deadline)
            throw AssertionError("The tab icon and label should both be visible")
        } finally {
            image.recycle()
        }
    }

    private fun Bitmap.coloredRows(matches: (Int) -> Boolean): List<Int> =
        (0 until height).filter { y -> (0 until width).any { x -> matches(getPixel(x, y)) } }
}
