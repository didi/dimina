package com.didi.dimina.core

import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.Dimina
import com.didi.dimina.bean.MiniProgram
import com.didi.dimina.common.StoreUtils
import com.didi.dimina.common.VersionUtils
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class UpdateActivationDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val appId = "activation-${UUID.randomUUID()}"
    private val active = File(context.filesDir, "jsapp/$appId")
    private val pending = File(context.filesDir, "jsapp/.pending/$appId")
    private val apps get() = MiniApp.getInstance()

    @Before fun prepare() {
        Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        StoreUtils.initialize(context)
        writePackage(active, 1)
        VersionUtils.setAppVersion(appId, 1)
    }

    @After fun cleanUp() {
        instrumentation.runOnMainSync { apps.clear(appId) }
        VersionUtils.removeAppVersion(appId)
        active.deleteRecursively()
        pending.deleteRecursively()
    }

    private fun writePackage(dir: File, version: Int) {
        File(dir, "main").mkdirs()
        File(dir, "config.json").writeText("""{"appId":"$appId","versionCode":$version}""")
        File(dir, "main/app-config.json").writeText("{}")
        File(dir, "main/logic.js").writeText("// version $version")
    }

    private fun newRuntime(): JsCore {
        lateinit var runtime: JsCore
        instrumentation.runOnMainSync {
            if (apps.isRunning(appId)) apps.clear(appId)
            runtime = apps.getJsCore(appId)
        }
        val result = runtime.evaluate("""
            globalThis.events = [];
            DiminaServiceBridge.onMessage = msg => {
                if (msg.type === 'onUpdateStatusChange') events.push(msg.body.event)
            };
            true
        """.trimIndent())
        assertTrue(result.toString(), result.booleanValue)
        return runtime
    }

    private fun events(runtime: JsCore): String? {
        val drained = CountDownLatch(1)
        runtime.postAfterMessages { drained.countDown() }
        assertTrue(drained.await(10, TimeUnit.SECONDS))
        return runtime.evaluate("JSON.stringify(events)").stringValue
    }

    /** Pause inside the package lock, before reading the pending package or resolving the swap target. */
    private fun replaceDuringActivation(beforeSwap: Boolean): JsCore {
        val original = newRuntime()
        val reached = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val paused = object : ContextWrapper(context) {
            var reads = 0
            override fun getFilesDir(): File {
                if (++reads == (if (beforeSwap) 2 else 1)) {
                    reached.countDown()
                    assertTrue(resume.await(15, TimeUnit.SECONDS))
                }
                return super.getFilesDir()
            }
        }
        val worker = Executors.newSingleThreadExecutor()
        try {
            val activation = worker.submit<Boolean> { apps.activatePendingUpdate(paused, appId, original) }
            assertTrue(reached.await(10, TimeUnit.SECONDS))
            val replacement = newRuntime()
            resume.countDown()
            assertFalse(activation.get(10, TimeUnit.SECONDS))
            assertSame(replacement, apps.peekJsCore(appId))
            assertEquals("[]", events(replacement))
            return replacement
        } finally {
            resume.countDown()
            worker.shutdownNow()
        }
    }

    @Test fun missingPackageReportsFailureOnlyToTheInitiatingRuntime() {
        val current = replaceDuringActivation(beforeSwap = false)
        assertFalse(apps.activatePendingUpdate(context, appId, current))
        assertEquals("""["updatefail"]""", events(current))
    }

    @Test fun queuedRequestRechecksOwnershipBeforeReadingPackageFiles() {
        val original = newRuntime()
        val checked = CountDownLatch(1)
        val worker = Executors.newSingleThreadExecutor()
        val unreadable = object : ContextWrapper(context) {
            override fun getFilesDir(): File = throw AssertionError("Stale request touched package files")
        }
        try {
            lateinit var queued: Future<Boolean>
            // With no manifest, notify runs synchronously under the app's package lock.
            RemoteUpdateManager.checkForUpdate(context, MiniProgram(appId, path = null), notify = {
                queued = worker.submit<Boolean> {
                    RemoteUpdateManager.activatePendingUpdate(unreadable, appId) {
                        val owns = apps.peekJsCore(appId) === original
                        checked.countDown()
                        owns
                    }
                }
                assertTrue(checked.await(10, TimeUnit.SECONDS))
                newRuntime()
            })
            assertFalse(queued.get(10, TimeUnit.SECONDS))
        } finally {
            worker.shutdownNow()
        }
    }

    @Test fun remountDuringSwapPreservesBothPackagesUntilTheNewOwnerApplies() {
        writePackage(pending, 2)
        val current = replaceDuringActivation(beforeSwap = true)
        assertEquals(1, VersionUtils.getAppVersion(appId))
        assertEquals("// version 1", File(active, "main/logic.js").readText())
        assertEquals("// version 2", File(pending, "main/logic.js").readText())
        assertTrue(apps.activatePendingUpdate(context, appId, current))
        assertEquals(2, VersionUtils.getAppVersion(appId))
        assertEquals("// version 2", File(active, "main/logic.js").readText())
        assertFalse(pending.exists())
        assertEquals("[]", events(current))
    }
}
