package com.didi.dimina.api.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UiApiContractTest {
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
}
