package com.hospital.staff.util

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * Dates from the server are ISO instants in UTC; staff read them in the hospital's local time,
 * with Western digits in both languages (the convention of the web screens, ar-EG-u-nu-latn).
 */
object Fmt {
    private val zone: ZoneId get() = ZoneId.systemDefault()

    private fun locale(): Locale {
        val l = Locale.getDefault()
        return if (l.language == "ar") Locale.Builder().setLanguage("ar").setRegion("EG").setExtension('u', "nu-latn").build() else l
    }

    fun parse(iso: String?): Instant? {
        if (iso.isNullOrBlank()) return null
        return runCatching { Instant.parse(iso) }
            .recoverCatching { OffsetDateTime.parse(iso).toInstant() }
            .recoverCatching { LocalDateTime.parse(iso).atZone(zone).toInstant() }
            .recoverCatching { LocalDate.parse(iso.take(10)).atStartOfDay(zone).toInstant() }
            .getOrNull()
    }

    fun dateTime(iso: String?): String = parse(iso)?.let {
        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale()).format(it.atZone(zone))
    } ?: ""

    fun date(iso: String?): String = parse(iso)?.let {
        DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale()).format(it.atZone(zone))
    } ?: ""

    fun time(iso: String?): String = parse(iso)?.let {
        DateTimeFormatter.ofPattern("HH:mm", locale()).format(it.atZone(zone))
    } ?: ""

    /** 37.0 -> "37", 37.25 -> "37.25"; Western digits in both languages. */
    fun num(v: Double): String =
        if (v == Math.floor(v) && !v.isInfinite() && kotlin.math.abs(v) < 1e15) v.toLong().toString()
        else java.math.BigDecimal(v).setScale(2, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()

    fun day(d: LocalDate): String = DateTimeFormatter.ofPattern("EEEE d MMMM", locale()).format(d)

    /** Minutes, hours or days since [iso], short: "5 د" / "5 min". */
    fun ago(iso: String?, now: Instant = Instant.now()): String {
        val t = parse(iso) ?: return ""
        val m = Duration.between(t, now).toMinutes().coerceAtLeast(0)
        val ar = Locale.getDefault().language == "ar"
        return when {
            m < 1 -> if (ar) "الآن" else "now"
            m < 60 -> if (ar) "$m د" else "$m min"
            m < 60 * 24 -> if (ar) "${m / 60} س" else "${m / 60} h"
            else -> if (ar) "${m / (60 * 24)} يوم" else "${m / (60 * 24)} d"
        }
    }

    /** Age from a date of birth: years from 2, months below. */
    fun age(dob: String?, today: LocalDate = LocalDate.now(zone)): String {
        val d = parse(dob)?.atZone(ZoneId.of("UTC"))?.toLocalDate() ?: return ""
        val p = java.time.Period.between(d, today)
        val ar = Locale.getDefault().language == "ar"
        return if (p.years >= 2) (if (ar) "${p.years} سنة" else "${p.years} y")
        else (p.toTotalMonths().coerceAtLeast(0)).let { if (ar) "$it شهر" else "$it mo" }
    }
}
