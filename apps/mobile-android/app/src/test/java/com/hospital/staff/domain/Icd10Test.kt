package com.hospital.staff.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class Icd10Test {
    @Test fun `the full list from the web app is present`() = assertEquals(124, Icd10.all.size)

    @Test fun `search by code`() = assertTrue(Icd10.search("J18").any { it.code.startsWith("J18") })

    @Test fun `search by English name, any case`() = assertTrue(Icd10.search("PNEUMONIA").isNotEmpty())

    @Test fun `Arabic search ignores hamza and taa marbuta differences`() {
        val withHamza = Icd10.search("التهاب")
        val withoutHamza = Icd10.search("التهاب".replace('ا', 'أ'))
        assertTrue(withHamza.isNotEmpty())
        assertEquals(withHamza, withoutHamza)
    }

    @Test fun `every typed word must match`() = assertTrue(Icd10.search("J18 zzzz").isEmpty())

    @Test fun `labels follow the language`() {
        val icd = Icd10.all.first()
        assertTrue(icd.label(english = true).startsWith(icd.code + " " + icd.en))
        assertTrue(icd.label(english = false).endsWith(icd.ar))
    }
}
