package com.didi.dimina.api.ui

import com.didi.dimina.api.ApiRegistry
import com.didi.dimina.bean.App
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UiApiContractTest {
    @Test
    fun `only games default to hidden and only miniapp exposes status bar APIs`() {
        val registry = ApiRegistry()
        NavigationBarApi().registerWith(registry)
        for (method in listOf("hideStatusBar", "showStatusBar")) {
            assertTrue(registry.isApiAvailable("miniapp.$method"))
            assertFalse(registry.isApiAvailable(method))
        }
        fun visible(fields: String) = Json.decodeFromString<App>("""{"pages":[],$fields}""").initialStatusBarVisible
        assertTrue(visible(""""window":{"navigationStyle":"custom"}"""))
        assertTrue(visible(""""showStatusBar":false"""))
        assertFalse(visible(""""runtimeType":"game""""))
        assertFalse(visible(""""runtimeType":"game","showStatusBar":false"""))
        assertTrue(visible(""""runtimeType":"game","showStatusBar":true"""))
    }

    @Test
    fun `setNavigationBarColor frontColor only accepts white and black`() {
        assertTrue(isValidNavigationBarFrontColor("#ffffff"))
        assertTrue(isValidNavigationBarFrontColor("#FFFFFF"))
        assertTrue(isValidNavigationBarFrontColor("#000000"))
        assertFalse(isValidNavigationBarFrontColor("#ff0000"))
        assertFalse(isValidNavigationBarFrontColor("white"))
        assertFalse(isValidNavigationBarFrontColor(""))
    }

    @Test
    fun `showActionSheet rejects empty itemList and itemList larger than 6`() {
        val emptyResult = parseActionSheetItems(JSONObject())
        assertTrue(emptyResult.isFailure)
        assertTrue(emptyResult.exceptionOrNull()?.message?.contains("empty") == true)

        val validSix = parseActionSheetItems(
            JSONObject().put("itemList", JSONArray(listOf("1", "2", "3", "4", "5", "6")))
        )
        assertTrue(validSix.isSuccess)
        assertEquals(6, validSix.getOrThrow().size)

        val tooMany = parseActionSheetItems(
            JSONObject().put("itemList", JSONArray(listOf("1", "2", "3", "4", "5", "6", "7")))
        )
        assertTrue(tooMany.isFailure)
        assertTrue(tooMany.exceptionOrNull()?.message?.contains("6") == true)
    }

    @Test
    fun `navigation bar handler registers loading and alertBeforeUnload APIs and validates message`() {
        val registry = ApiRegistry()
        NavigationBarApi().registerWith(registry)
        val names = registry.getRegisteredApiNames()
        assertTrue(names.contains("showNavigationBarLoading"))
        assertTrue(names.contains("hideNavigationBarLoading"))
        assertTrue(names.contains("enableAlertBeforeUnload"))
        assertTrue(names.contains("disableAlertBeforeUnload"))

        assertTrue(parseAlertBeforeUnloadMessage(JSONObject()).isFailure)
        assertTrue(parseAlertBeforeUnloadMessage(JSONObject().put("message", "")).isFailure)
        assertTrue(parseAlertBeforeUnloadMessage(JSONObject().put("message", 123)).isFailure)
        assertEquals("确认离开？", parseAlertBeforeUnloadMessage(JSONObject().put("message", "确认离开？")).getOrThrow())
    }

    @Test
    fun `showModal result includes edited content only when editable and confirmed`() {
        val editableConfirm = buildShowModalResult(confirmed = true, editable = true, editedContent = "hello")
        assertTrue(editableConfirm.getBoolean("confirm"))
        assertFalse(editableConfirm.getBoolean("cancel"))
        assertEquals("hello", editableConfirm.getString("content"))
        assertEquals("showModal:ok", editableConfirm.getString("errMsg"))

        val editableCancel = buildShowModalResult(confirmed = false, editable = true, editedContent = "hello")
        assertFalse(editableCancel.getBoolean("confirm"))
        assertTrue(editableCancel.getBoolean("cancel"))
        assertFalse(editableCancel.has("content"))

        val plainConfirm = buildShowModalResult(confirmed = true, editable = false, editedContent = null)
        assertTrue(plainConfirm.getBoolean("confirm"))
        assertFalse(plainConfirm.has("content"))
    }
}
