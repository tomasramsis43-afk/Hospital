package com.hospital.staff.data.net

import com.hospital.staff.data.model.Prescription
import com.hospital.staff.data.model.User
import com.hospital.staff.data.model.VitalRow
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Shapes taken from the real server responses (PostgreSQL numerics arrive as strings). */
class JsonTest {
    @Test fun `prescription with quoted id and numeric strings`() {
        val rx = AppJson.decodeFromString(Prescription.serializer(), """
            {"id":"1","rxNumber":"RX-1","patientId":3,"status":"active","createdAt":"2026-12-15T08:00:00Z",
             "items":[{"id":7,"drugName":"Amoxicillin","strengthMg":"500.00","timesPerDay":3,"durationDays":"7","quantity":null,
                       "route":"oral","administrations":[]}],
             "somethingNew":{"a":1}}
        """)
        assertEquals("1", rx.id)
        val i = rx.items.single()
        assertEquals("500", i.strengthMg)
        assertEquals("3", i.timesPerDay)
        assertEquals("7", i.durationDays)
        assertNull(i.quantity)
    }

    @Test fun `vitals values may be numbers or strings`() {
        val v = AppJson.decodeFromString(VitalRow.serializer(), """{"id":"e1","source":"er","values":{"pulse":"88","temp":37.2,"spo2":null},"at":"x"}""")
        assertEquals("e1", v.id)
        assertEquals(88.0, v.values["pulse"]!!, 0.0)
        assertEquals(37.2, v.values["temp"]!!, 0.0)
        assertNull(v.values["spo2"])
    }

    @Test fun `nulls keep defaults`() {
        val u = AppJson.decodeFromString(User.serializer(), """{"id":5,"username":"dr1","fullName":null,"roles":null,"permissions":["emr:read"]}""")
        assertEquals("", u.fullName)
        assertTrue(u.roles.isEmpty())
        assertEquals(listOf("emr:read"), u.permissions)
    }

    @Test fun `trimNumber only touches plain decimals`() {
        assertEquals("37.2", trimNumber("37.20"))
        assertEquals("500", trimNumber("500.00"))
        assertEquals("12", trimNumber("12"))
        assertEquals("1.2.3", trimNumber("1.2.3"))
    }

    @Test fun `textOf reads the first present key`() {
        val m = buildJsonObject { put("hr", 84); put("bp", "120/80"); put("temp", JsonPrimitive("")) }
        assertEquals("84", m.textOf("pulse", "hr"))
        assertEquals("120/80", m.textOf("bp"))
        assertNull(m.textOf("temp"))
    }
}
