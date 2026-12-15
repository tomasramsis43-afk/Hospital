package com.hospital.staff.domain

import java.time.Instant
import java.time.LocalTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ClinicalTest {
    private val now = Instant.parse("2026-12-15T12:00:00Z")

    @Test fun `first dose is always due`() = assertTrue(Doses.isDue("3", null, now))

    @Test fun `three times a day is due after about seven hours`() {
        assertFalse(Doses.isDue("3", now.minusSeconds(6 * 3600), now))
        assertTrue(Doses.isDue("3", now.minusSeconds(7 * 3600 + 15 * 60), now))
    }

    @Test fun `missing frequency counts as once a day`() {
        assertFalse(Doses.isDue(null, now.minusSeconds(20 * 3600), now))
        assertTrue(Doses.isDue("x", now.minusSeconds(22 * 3600), now))
    }

    @Test fun `quantity rounds up`() {
        assertEquals("21", Doses.quantity("3", "7"))
        assertEquals("4", Doses.quantity("1.5", "2.5"))
        assertNull(Doses.quantity("0", "5"))
        assertNull(Doses.quantity(null, "5"))
    }

    @Test fun `shifts split the day`() {
        assertEquals(Shift.Night, Shift.at(LocalTime.of(6, 59)))
        assertEquals(Shift.Day, Shift.at(LocalTime.of(7, 0)))
        assertEquals(Shift.Evening, Shift.at(LocalTime.of(15, 0)))
        assertEquals(Shift.Night, Shift.at(LocalTime.of(23, 0)))
    }

    @Test fun `orders move forward only along the web flow`() {
        assertEquals("paid", OrderFlow.nextOf("pending"))
        assertEquals("completed", OrderFlow.nextOf("in_progress"))
        assertNull(OrderFlow.nextOf("completed"))
        assertFalse(OrderFlow.isOpen("cancelled"))
        assertTrue(OrderFlow.isOpen("paid"))
    }

    @Test fun `wristband matches MRN or patient id only`() {
        assertTrue(wristbandMatches(" mrn-000123 ", "MRN-000123", 9))
        assertTrue(wristbandMatches("9", "MRN-000123", 9))
        assertFalse(wristbandMatches("MRN-000124", "MRN-000123", 9))
        assertFalse(wristbandMatches("", "MRN-000123", 9))
    }

    @Test fun `vital ranges and abnormal flags`() {
        assertTrue(Vital.Temp.inRange(37.0))
        assertFalse(Vital.Spo2.inRange(101.0))
        assertTrue(Vital.abnormal("spo2", 90.0))
        assertFalse(Vital.abnormal("spo2", 97.0))
        assertFalse(Vital.abnormal("weightKg", 300.0))
        assertTrue(Vital.abnormalBp("160/95"))
        assertFalse(Vital.abnormalBp("120/80"))
        assertFalse(Vital.abnormalBp("bad"))
    }

    @Test fun `initials take two words`() = assertEquals("أم", initials("  أحمد   محمد علي "))
}
