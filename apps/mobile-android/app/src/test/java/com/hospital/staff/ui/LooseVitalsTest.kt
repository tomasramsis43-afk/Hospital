package com.hospital.staff.ui

import com.hospital.staff.ui.screens.ward.looseVitalsBody
import com.hospital.staff.ui.screens.ward.looseVitalsValid
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LooseVitalsTest {
    @Test fun `blank fields are fine`() = assertTrue(looseVitalsValid(mapOf("bp" to "", "hr" to " ")))

    @Test fun `blood pressure must be systolic over a lower diastolic`() {
        assertTrue(looseVitalsValid(mapOf("bp" to "120/80")))
        assertFalse(looseVitalsValid(mapOf("bp" to "80/120")))
        assertFalse(looseVitalsValid(mapOf("bp" to "120")))
    }

    @Test fun `numbers outside the plausible range are refused`() {
        assertFalse(looseVitalsValid(mapOf("temp" to "50")))
        assertFalse(looseVitalsValid(mapOf("spo2" to "101")))
        assertTrue(looseVitalsValid(mapOf("pulse" to "88", "rr" to "18")))
    }

    @Test fun `body keeps blood pressure as text and the rest as numbers`() {
        val b = looseVitalsBody(mapOf("bp" to " 120/80 ", "hr" to "84", "temp" to ""))
        assertEquals(JsonPrimitive("120/80"), b["bp"])
        assertEquals(JsonPrimitive(84.0), b["hr"])
        assertFalse("temp" in b)
    }
}
