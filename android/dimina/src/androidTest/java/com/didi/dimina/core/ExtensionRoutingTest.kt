package com.didi.dimina.core

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.didi.dimina.engine.qjs.JSValue
import com.didi.dimina.engine.qjs.QuickJSEngine
import com.didi.dimina.ui.container.DiminaActivity
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.zip.ZipInputStream

@RunWith(AndroidJUnit4::class)
class ExtensionRoutingTest {
    @Test
    fun extensionRoutingDistinguishesSameNamedBuiltinsAndOrdinaryModuleOptions() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        lateinit var activity: DiminaActivity
        lateinit var app: MiniApp
        instrumentation.runOnMainSync {
            activity = DiminaActivity()
            app = MiniApp.getInstance()
        }
        val context = instrumentation.targetContext
        val appId = "extension-parity-${UUID.randomUUID()}"
        val module = "TestModule-$appId"
        val calls = mutableListOf<Pair<String, String>>()
        app.registerExtModule(module) { event, data, callback ->
            val detail = data.optString("detail")
            calls += event to detail
            if (detail == "fail") {
                callback.onFail(JSONObject().put("errMsg", "$event:fail test rejection"))
            } else {
                callback.onSuccess(JSONObject().put("detail", detail))
            }
            null
        }

        val serviceFile = File.createTempFile("extension-routing-service", ".js", context.cacheDir)
        val engine = QuickJSEngine()
        try {
            ZipInputStream(context.assets.open("jssdk/main.zip")).use { zip ->
                var entry = zip.nextEntry
                while (entry != null && entry.name != "main/assets/service.js") entry = zip.nextEntry
                requireNotNull(entry) { "Bundled JSSDK is missing service.js" }
                serviceFile.outputStream().use { zip.copyTo(it) }
            }
            assertTrue(engine.initialize())
            val replies = mutableListOf<JSONObject>()
            engine.setInvokeCallback("") { message ->
                val body = message.getJSONObject("body")
                app.invokeAPI(appId, activity, body.getString("name"), body.getJSONObject("params"),
                    structuredResponseCallback = { replies += it }, onUnhandled = null,
                    extBridge = body.opt("extBridge") as? Boolean) { replies += JSONObject(it) }
            }

            assertNotEquals(JSValue.Type.ERROR, engine.evaluateFromFile(serviceFile.path).type)
            engine.evaluate("globalThis.outcomes = []")
            fun callExtension(target: String, event: String, data: String, expected: List<String>) {
                replies.clear()
                engine.evaluate("""
                    wx.extBridge({
                        module: ${JSONObject.quote(target)}, event: ${JSONObject.quote(event)}, data: $data,
                        success: () => outcomes.push('success'), fail: () => outcomes.push('fail'),
                        complete: () => outcomes.push('complete')
                    })
                """.trimIndent()).also { assertNotEquals(it.toString(), JSValue.Type.ERROR, it.type) }
                replies.forEach(engine::sendMessage)
                val outcomes = JSONArray(engine.evaluate("JSON.stringify(outcomes.splice(0))").stringValue)
                assertEquals(expected, (0 until outcomes.length()).map(outcomes::getString))
            }

            callExtension(module, "canIUse", "{detail: 'extension'}", listOf("success", "complete"))
            callExtension(module, "canIUse", "{detail: 'fail'}", listOf("fail", "complete"))
            callExtension(module, "FileSystemManager.readFileSync", "{toJSON: () => ({detail: 'json'})}",
                listOf("success", "complete"))
            callExtension("missing-$module", "canIUse", "{}", listOf("fail", "complete"))
            assertEquals(listOf("canIUse" to "extension", "canIUse" to "fail", "FileSystemManager.readFileSync" to "json"), calls)

            fun rawInvoke(event: String, extBridge: Boolean?): JSValue {
                val params = JSONObject().put("module", module).put("args", "canIUse")
                    .put("data", JSONObject().put("detail", "legacy"))
                val body = JSONObject().put("bridgeId", "").put("name", event).put("params", params)
                extBridge?.let { body.put("extBridge", it) }
                return engine.evaluate("DiminaServiceBridge.invoke(${JSONObject().put("type", "invokeAPI").put("target", "container").put("body", body)})")
            }
            assertTrue(rawInvoke("canIUse", false).booleanValue)
            assertTrue(rawInvoke("canIUse", null).booleanValue)
            assertEquals(3, calls.size)
            rawInvoke("legacyExtensionOnly", false)
            assertEquals(3, calls.size)
            rawInvoke("legacyExtensionOnly", null)
            assertEquals("legacyExtensionOnly" to "legacy", calls.last())
        } finally {
            app.registerExtModule(module) { _, _, _ -> null }
            engine.destroy()
            serviceFile.delete()
        }
    }
}
