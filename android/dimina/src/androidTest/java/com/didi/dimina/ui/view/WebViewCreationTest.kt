package com.didi.dimina.ui.view

import android.content.ContextWrapper
import android.content.res.Resources
import android.util.AndroidRuntimeException
import android.webkit.WebView
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.R
import com.didi.dimina.api.ui.LoadingTestActivity
import com.didi.dimina.common.StoreUtils
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WebViewCreationTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Before
    @After
    fun resetCache() {
        instrumentation.runOnMainSync { WebViewCacheManager.destroy() }
        instrumentation.waitForIdleSync()
    }

    @Test fun cacheMissSurvivesProviderFailure() = checkCreationFailure(enableCache = true)

    @Test fun uncachedWebViewSurvivesProviderFailure() = checkCreationFailure(enableCache = false)

    private fun checkCreationFailure(enableCache: Boolean) {
        val identifier = "failed-webview"
        var attempts = 0
        var ready = 0
        var completed = 0
        var replacement: WebView? = null
        ActivityScenario.launch(LoadingTestActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                StoreUtils.initialize(activity)
                // Fail only this WebView constructor, leaving Compose and subsequent launches intact.
                val context = object : ContextWrapper(activity) {
                    override fun getResources(): Resources {
                        if (Throwable().stackTrace.any {
                                it.className == WebView::class.java.name && it.methodName == "<init>"
                            }) {
                            attempts++
                            throw AndroidRuntimeException(Resources.NotFoundException("failed to redirect ResourcesImpl"))
                        }
                        return super.getResources()
                    }
                }
                activity.setContent {
                    CompositionLocalProvider(LocalContext provides context) {
                        DiminaWebView(
                            identifier = identifier,
                            enableCache = enableCache,
                            onInitReady = { ready++ },
                            onPageCompleted = { completed++ },
                        )
                    }
                }
            }
            onView(withText(R.string.dimina_page_load_failed)).check(matches(isDisplayed()))
            assertEquals(1, attempts)
            assertEquals(0, ready)
            assertEquals(0, completed)
            if (enableCache) {
                scenario.onActivity {
                    replacement = WebViewCacheManager.getWebView(it, {}, identifier)
                }
            }
        }
        // Disposing a failed page must not release a later acquisition under the same identifier.
        instrumentation.waitForIdleSync()
        replacement?.let { webView ->
            instrumentation.runOnMainSync {
                assertSame(webView, WebViewCacheManager.getWebView(instrumentation.targetContext, {}, identifier))
                WebViewCacheManager.evictAndDestroy(listOf(webView))
            }
        }
    }
}
