package com.didi.dimina.ui.container

import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.BadParcelableException
import android.os.Parcel
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleCallback
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.didi.dimina.Dimina
import com.didi.dimina.bean.MiniProgram
import java.lang.reflect.InvocationTargetException
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Issue #361: system task Intents can carry extras with only the boot ClassLoader. */
@RunWith(AndroidJUnit4::class)
class MiniProgramIntentClassLoaderTest {
    private val program = MiniProgram(
        appId = "remote-app-a", name = "Remote A", path = "pages/index?id=1",
        updateManifestUrl = "https://example.com/a/manifest.json",
    )
    private val hostSession: String
        get() = companionField("hostSession") as String
    private val hostGeneration: Long
        get() = companionField("hostGeneration") as Long

    private fun companionField(name: String): Any =
        DiminaActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(null)!!

    private fun invoke(name: String, intent: Intent): Any? =
        DiminaActivity.Companion::class.java.getDeclaredMethod(name, Intent::class.java)
            .apply { isAccessible = true }.invoke(DiminaActivity.Companion, intent)

    private fun isObsolete(intent: Intent) = invoke("isObsoleteHostLaunch", intent) as Boolean
    private fun readProgram(intent: Intent) = invoke("getMiniProgramFromIntent", intent) as MiniProgram?
    private fun readCurrentProgram(intent: Intent) = invoke("readCurrentMiniProgram", intent) as MiniProgram?
    private fun retainedAppId(intent: Intent) = invoke("retainedMiniProgramAppId", intent) as String?

    private fun findTask(tasks: List<Intent>, appId: String) = MiniProgramTaskLookup.find(
        tasks, null, appId, taskId = { tasks.indexOf(it) }, rootAppId = ::retainedAppId,
    )

    private fun restoredIntent(
        value: MiniProgram = program,
        session: String? = hostSession,
        generation: Long = hostGeneration,
        withIdentity: Boolean = true,
    ): Intent {
        val original = Intent().apply {
            putExtra(DiminaActivity.MINI_PROGRAM_KEY, value)
            if (session != null) {
                putExtra("dimina_host_session", session)
                putExtra("dimina_host_generation", generation)
                if (withIdentity) MiniProgramTaskIdentity.attach(this, value.appId, session, generation)
            }
        }
        return roundTripIntent(original)
    }

    private fun roundTripIntent(original: Intent, rewriteParcel: ((ByteArray) -> Unit)? = null): Intent {
        val parcel = Parcel.obtain()
        return try {
            original.writeToParcel(parcel, 0)
            if (rewriteParcel != null) {
                val bytes = parcel.marshall()
                rewriteParcel(bytes)
                parcel.unmarshall(bytes, 0, bytes.size)
            }
            parcel.setDataPosition(0)
            Intent.CREATOR.createFromParcel(parcel).apply { setExtrasClassLoader(null) }
        } finally {
            parcel.recycle()
        }
    }

    private fun unreadableRetainedIntent(): Intent = roundTripIntent(retainedIntentWithRect()) { bytes ->
        // Model an old obfuscated class name now resolving to a non-Parcelable class.
        // Equal-length platform names keep the rest of the Parcel valid.
        val parcelable = Rect::class.java.name.toByteArray(Charsets.UTF_16LE)
        val replacement = Path::class.java.name.toByteArray(Charsets.UTF_16LE)
        assertEquals(parcelable.size, replacement.size)
        val nameOffset = (0..bytes.size - parcelable.size).first { offset ->
            parcelable.indices.all { bytes[offset + it] == parcelable[it] }
        }
        replacement.copyInto(bytes, destinationOffset = nameOffset)
    }

    private fun retainedIntentWithRect() = Intent().apply {
        MiniProgramTaskIdentity.attach(this, program.appId, "previous-process", hostGeneration)
        putExtra("dimina_host_session", "previous-process")
        putExtra("dimina_host_generation", hostGeneration)
        putExtra(DiminaActivity.MINI_PROGRAM_KEY, Rect())
    }

    @Suppress("DEPRECATION")
    private fun payload(intent: Intent): MiniProgram? = intent.getParcelableExtra(DiminaActivity.MINI_PROGRAM_KEY)

    @Test fun sessionCheckPreparesParcelableBeforeReadingAnyExtras() {
        val restored = restoredIntent()
        assertFalse(isObsolete(restored))
        assertEquals(program, payload(restored))
    }

    @Test fun parcelableCanBeReadBeforeSessionCheck() {
        assertEquals(program, readProgram(restoredIntent()))
    }

    @Test fun destroyedGenerationIsStillRejected() {
        val restored = restoredIntent(generation = hostGeneration - 1)
        assertTrue(isObsolete(restored))
        assertEquals(program, payload(restored))
        assertNull(readCurrentProgram(restored))
        assertNull(retainedAppId(restored))
    }

    @Test fun previousProcessAndLegacyTaskExtrasRemainRestorable() {
        for (session in listOf("previous-process", null)) {
            val restored = restoredIntent(session = session, generation = hostGeneration - 1)
            assertFalse(isObsolete(restored))
            assertEquals(program, payload(restored))
            assertEquals(program, readCurrentProgram(restored))
        }
    }

    @Test fun scanningAnotherAppDoesNotFailOrMatchTheWrongTask() {
        val other = program.copy(appId = "remote-app-b", name = "Remote B")
        // The first Intent models a legacy task without a URI; the second has current metadata.
        val tasks = listOf(restoredIntent(withIdentity = false), restoredIntent(value = other))
        assertSame(tasks[1], findTask(tasks, other.appId))
        assertSame(tasks[0], findTask(tasks, program.appId))
        assertNull(findTask(tasks, "remote-app-c"))
    }

    @Test
    @SdkSuppress(maxSdkVersion = 32)
    fun skipsUnreadableRetainedTaskEvenWhenItHasAnAppId() {
        // Android 12 and older eagerly read the Parcelable during the string lookup.
        val error = assertThrows(InvocationTargetException::class.java) {
            isObsolete(unreadableRetainedIntent())
        }.cause
        assertTrue(error is BadParcelableException)
        assertTrue(error?.message.orEmpty().contains("requires subclassing from Parcelable on class android.graphics.Path"))

        assertUnreadableTaskIsSkipped()
    }

    @Test
    @SdkSuppress(minSdkVersion = 33)
    fun skipsUnreadableParcelableEvenWhenTheSessionCanBeRead() {
        val invalid = unreadableRetainedIntent()
        // Android 13+ resolves the session and URI while the Parcelable stays encoded.
        assertFalse(isObsolete(invalid))
        assertEquals(program.appId, MiniProgramTaskIdentity.appId(invalid, hostSession, hostGeneration))
        val error = assertThrows(InvocationTargetException::class.java) { readProgram(invalid) }.cause
        assertTrue(error is BadParcelableException)
        assertUnreadableTaskIsSkipped()
    }

    private fun assertUnreadableTaskIsSkipped() {
        val valid = restoredIntent()
        assertSame(valid, findTask(listOf(unreadableRetainedIntent(), valid), program.appId))
        assertNull(findTask(listOf(unreadableRetainedIntent()), program.appId))
        assertNull(readCurrentProgram(unreadableRetainedIntent()))
    }

    @Test fun doesNotUseUriWhenPayloadHasTheWrongType() {
        val invalid = roundTripIntent(retainedIntentWithRect())
        assertEquals(program.appId, MiniProgramTaskIdentity.appId(invalid, hostSession, hostGeneration))
        assertNull(retainedAppId(invalid))
        assertNull(readCurrentProgram(invalid))
    }

    @Test fun coldActivityFinishesWhenLaunchExtrasCannotBeRead() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val intent = unreadableRetainedIntent().setClass(context, DiminaActivity::class.java)
        ActivityScenario.launch<DiminaActivity>(intent).use { scenario ->
            assertEquals(Lifecycle.State.DESTROYED, scenario.state)
        }
    }

    @Test fun invalidNewIntentsPreserveTheCurrentActivityIntent() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        Dimina.init(context, Dimina.DiminaConfig.Builder().build())
        val launchIntent = restoredIntent().setClass(context, DiminaActivity::class.java)
        val monitor = ActivityLifecycleMonitorRegistry.getInstance()
        var checked: Result<Unit>? = null
        val callback = ActivityLifecycleCallback { activity, stage ->
            if (stage == Stage.CREATED && activity is DiminaActivity) {
                // onCreate has accepted the current intent. Verify new delivery before starting JS.
                checked = runCatching {
                    val original = activity.intent
                    val invalidIntents = listOf(
                        unreadableRetainedIntent(),
                        roundTripIntent(retainedIntentWithRect()),
                        restoredIntent(value = program.copy(appId = "another-mini-program")),
                    )
                    for (invalid in invalidIntents) {
                        // Keep ActivityScenario's lifecycle filter stable if the new Intent is accepted.
                        invalid.component = original.component
                        invalid.data = original.data
                        instrumentation.callActivityOnNewIntent(activity, invalid)
                        assertSame(original, activity.intent)
                        assertEquals(program, activity.getMiniProgram())
                    }
                }
                activity.finish()
            }
        }
        instrumentation.runOnMainSync { monitor.addLifecycleCallback(callback) }
        try {
            ActivityScenario.launch<DiminaActivity>(launchIntent).use { }
            requireNotNull(checked) { "DiminaActivity never reached onCreate" }.getOrThrow()
        } finally {
            instrumentation.runOnMainSync { monitor.removeLifecycleCallback(callback) }
        }
    }

    @Test fun strippedTaskExtrasDoNotRequireAParcelable() {
        val stripped = restoredIntent().cloneFilter()
        assertFalse(isObsolete(stripped))
        assertNull(readProgram(stripped))
        assertEquals(program.appId, retainedAppId(stripped))
        assertNull(readCurrentProgram(stripped))
    }
}
