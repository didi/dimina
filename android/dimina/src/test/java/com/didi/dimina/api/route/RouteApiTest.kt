package com.didi.dimina.api.route

import com.didi.dimina.api.ApiRegistry
import com.didi.dimina.bean.App
import com.didi.dimina.bean.AppConfig
import com.didi.dimina.bean.PageModule
import com.didi.dimina.bean.SubPackage
import com.didi.dimina.bean.hasRoutePage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteApiTest {
    @Test
    fun `registers page and mini program navigation APIs`() {
        val registry = ApiRegistry()

        RouteApi().registerWith(registry)

        val names = registry.getRegisteredApiNames()
        listOf(
            "navigateTo",
            "redirectTo",
            "navigateBack",
            "reLaunch",
            "switchTab",
            "navigateToMiniProgram",
            "navigateBackMiniProgram",
            "exitMiniProgram",
            "restartMiniProgram",
        ).forEach { name ->
            assertTrue("missing $name", names.contains(name))
        }
    }

    @Test
    fun `a failed operation neither escapes the runtime queue nor holds the guard`() {
        val guard = MiniProgramOperationGuard()

        val result = miniProgramOperationResult("navigateToMiniProgram", guard) {
            throw IllegalStateException("activity refused to start")
        }
        // afterComplete runs on the JS runtime queue, where an exception has nowhere to go but
        // through the message loop.
        result.afterComplete?.invoke()

        assertEquals("navigateToMiniProgram:ok", result.value.getString("errMsg"))
        assertTrue("the guard must admit a retry", guard.tryBegin())
    }

    @Test
    fun `a second operation is rejected while one is still running`() {
        val guard = MiniProgramOperationGuard()

        val first = miniProgramOperationResult("navigateToMiniProgram", guard) {}
        val second = miniProgramOperationResult("exitMiniProgram", guard) {}

        assertEquals("navigateToMiniProgram:ok", first.value.getString("errMsg"))
        val rejection = second.value.getString("errMsg")
        assertTrue(rejection, rejection.startsWith("exitMiniProgram:fail"))
        assertTrue(rejection, rejection.contains("another mini program operation is in progress"))
    }

    @Test
    fun `mini program results carry the same errMsg into complete`() {
        val success = miniProgramSuccessResult("exitMiniProgram") {}
        val failure = miniProgramErrorResult("restartMiniProgram", "path is required")

        assertTrue(success.completeCarriesResult)
        assertEquals("exitMiniProgram:ok", success.value.getString("errMsg"))
        assertTrue(failure.completeCarriesResult)
        assertTrue(failure.value.getString("errMsg").startsWith("restartMiniProgram:fail"))
    }

    @Test
    fun `navigateBack normalizes delta like the WeChat service`() {
        assertEquals(1, navigationBackDelta(org.json.JSONObject()))
        assertEquals(1, navigationBackDelta(org.json.JSONObject().put("delta", "2")))
        assertEquals(1, navigationBackDelta(org.json.JSONObject().put("delta", 0)))
        assertEquals(1, navigationBackDelta(org.json.JSONObject().put("delta", -3)))
        assertEquals(2, navigationBackDelta(org.json.JSONObject().put("delta", 2.9)))
        assertEquals(3, navigationBackDelta(org.json.JSONObject().put("delta", 3)))
    }

    @Test
    fun `page validity accepts declared routes without page modules and existing module-only routes`() {
        val config = AppConfig(
            App(pages = listOf("pages/home"), subPackages = listOf(SubPackage("feature", listOf("pages/detail")))),
            mapOf("pages/legacy" to PageModule()),
        )

        assertTrue(config.hasRoutePage("pages/home"))
        assertTrue(config.hasRoutePage("feature/pages/detail"))
        assertTrue(config.hasRoutePage("pages/legacy"))
        assertFalse(config.hasRoutePage("pages/detail"))
        assertFalse(config.hasRoutePage("pages/missing"))
    }

    @Test
    fun `navigateBack forwards delta and reports a first page failure to complete`() {
        val registry = com.didi.dimina.ui.container.MiniProgramActivityRegistry<String>()
        listOf("root", "page-1", "page-2").forEach { registry.register("app", it) }
        val closed = mutableListOf<String>()

        val success = pageNavigationBackResult(org.json.JSONObject().put("delta", 2)) {
            registry.navigateBack("app", it, closed::add)
        }
        assertEquals(listOf("page-2", "page-1"), closed)
        assertEquals("navigateBack:ok", success.value.getString("errMsg"))
        assertTrue(success.completeCarriesResult)

        val failure = pageNavigationBackResult(org.json.JSONObject()) {
            registry.navigateBack("app", it, closed::add)
        }
        assertEquals("navigateBack:fail cannot navigate back at first page.", failure.value.getString("errMsg"))
        assertTrue(failure.completeCarriesResult)
        assertEquals(listOf("root"), registry.snapshot("app"))
    }

    @Test
    fun `navigateTo enforces the WeChat 10-page stack depth limit`() {
        assertFalse(isPageStackLimitReached(1))
        assertFalse(isPageStackLimitReached(9))
        assertTrue(isPageStackLimitReached(10))
        assertTrue(isPageStackLimitReached(11))
    }
}
