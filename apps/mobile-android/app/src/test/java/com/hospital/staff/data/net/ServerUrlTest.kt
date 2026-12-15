package com.hospital.staff.data.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerUrlTest {
    private fun valid(input: String) = (ServerUrl.parse(input) as ServerUrl.Result.Valid).url.toString()

    @Test fun `LAN address without scheme gets http and keeps the port`() =
        assertEquals("http://192.168.1.10:3000/", valid("192.168.1.10:3000"))

    @Test fun `public name without scheme gets https`() =
        assertEquals("https://hospital.example.com/", valid("hospital.example.com"))

    @Test fun `a copied screen address keeps only its origin`() =
        assertEquals("https://hospital.example.com/", valid("https://hospital.example.com/patients/12?tab=notes#x"))

    @Test fun `plain http to a public host is refused`() =
        assertEquals(ServerUrl.Result.InsecurePublic, ServerUrl.parse("http://hospital.example.com"))

    @Test fun `plain http is allowed on private networks`() {
        listOf("http://10.0.0.5", "http://172.20.1.1:3000", "http://localhost:3000", "http://his.local", "http://10.0.2.2:3000", "http://100.100.1.2")
            .forEach { assertTrue(it, ServerUrl.parse(it) is ServerUrl.Result.Valid) }
    }

    @Test fun `empty and malformed input`() {
        assertEquals(ServerUrl.Result.Empty, ServerUrl.parse("   "))
        assertEquals(ServerUrl.Result.Malformed, ServerUrl.parse("http://"))
    }

    @Test fun `private ranges stop at their edges`() {
        assertTrue(ServerUrl.looksPrivate("172.31.255.1"))
        assertFalse(ServerUrl.looksPrivate("172.32.0.1"))
        assertFalse(ServerUrl.looksPrivate("192.169.0.1"))
        assertFalse(ServerUrl.looksPrivate("8.8.8.8"))
        assertFalse(ServerUrl.looksPrivate("10.0.0"))
    }
}
