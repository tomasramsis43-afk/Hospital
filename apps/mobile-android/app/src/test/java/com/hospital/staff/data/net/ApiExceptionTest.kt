package com.hospital.staff.data.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiExceptionTest {
    private fun body(code: String, details: String = "null") =
        """{"error":{"code":"$code","message":"رسالة","details":$details,"requestId":"r1"}}"""

    @Test fun `401 ends the session`() = assertTrue(ApiException.fromHttp(401, body("UNAUTHORIZED")) is ApiException.Unauthorized)

    @Test fun `special codes map to their own types`() {
        assertTrue(ApiException.fromHttp(403, body("PASSWORD_CHANGE_REQUIRED")) is ApiException.PasswordChangeRequired)
        assertTrue(ApiException.fromHttp(403, body("MODULE_DISABLED")) is ApiException.ModuleDisabled)
    }

    @Test fun `validation fields and prescription alerts are read from details`() {
        val e = ApiException.fromHttp(400, body("VALIDATION_ERROR", """{"fields":["note"],"alerts":[{"severity":"major","message":"تداخل"}]}""")) as ApiException.Server
        assertEquals("رسالة", e.serverMessage)
        assertEquals(listOf("note"), e.fields)
        assertEquals("major", e.rxAlerts.single().severity)
    }

    @Test fun `a body that is not the error envelope still gives a status`() {
        val e = ApiException.fromHttp(502, "<html>bad gateway</html>") as ApiException.Server
        assertEquals(502, e.status)
        assertEquals("HTTP_502", e.code)
    }
}
