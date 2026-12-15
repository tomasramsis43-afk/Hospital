package com.hospital.staff.domain

import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import kotlin.math.ceil

/** Vital signs the hospital records, in the order the web screens use (apps/web-react/src/lib/vitals.tsx). */
enum class Vital(val key: String, val unit: String, val min: Double, val max: Double, val decimals: Boolean = false) {
    BpSys("bpSys", "mmHg", 40.0, 300.0),
    BpDia("bpDia", "mmHg", 20.0, 200.0),
    Pulse("pulse", "/min", 20.0, 250.0),
    Temp("temp", "°C", 30.0, 45.0, decimals = true),
    Rr("rr", "/min", 4.0, 80.0),
    Spo2("spo2", "%", 50.0, 100.0),
    Weight("weightKg", "kg", 0.3, 400.0, decimals = true),
    Height("heightCm", "cm", 30.0, 250.0),
    Glucose("glucose", "mg/dL", 10.0, 1000.0),
    Pain("pain", "", 0.0, 10.0);

    fun inRange(v: Double) = v in min..max

    companion object {
        /** Adult reference ranges; outside them a reading is shown in the warning colour. */
        private val normal = mapOf(
            "bpSys" to (90.0 to 140.0), "bpDia" to (60.0 to 90.0), "pulse" to (55.0 to 105.0),
            "temp" to (36.0 to 37.8), "rr" to (10.0 to 24.0), "spo2" to (94.0 to 100.0), "glucose" to (70.0 to 200.0),
            "hr" to (55.0 to 105.0)
        )

        fun abnormal(key: String, v: Double?): Boolean {
            if (v == null) return false
            val r = normal[key] ?: return false
            return v < r.first || v > r.second
        }

        /** "120/80" from a free-form blood pressure field, both parts checked. */
        fun abnormalBp(text: String?): Boolean {
            val parts = text?.split('/')?.mapNotNull { it.trim().toDoubleOrNull() } ?: return false
            if (parts.size != 2) return false
            return abnormal("bpSys", parts[0]) || abnormal("bpDia", parts[1])
        }
    }
}

object Doses {
    /**
     * A dose is due when nothing was given yet, or when 90% of the interval between doses has passed
     * since the last dose actually given (held and refused doses do not count).
     */
    fun isDue(timesPerDay: String?, lastGivenAt: Instant?, now: Instant = Instant.now()): Boolean {
        if (lastGivenAt == null) return true
        val perDay = timesPerDay?.toDoubleOrNull()?.takeIf { it > 0 } ?: 1.0
        val intervalSeconds = 24 * 3600 / perDay
        return Duration.between(lastGivenAt, now).seconds >= intervalSeconds * 0.9
    }

    /** Quantity the pharmacy dispenses: times a day × days, rounded up. */
    fun quantity(timesPerDay: String?, durationDays: String?): String? {
        val t = timesPerDay?.toDoubleOrNull() ?: return null
        val d = durationDays?.toDoubleOrNull() ?: return null
        if (t <= 0 || d <= 0) return null
        return ceil(t * d).toLong().toString()
    }
}

enum class Shift(val key: String) {
    Day("day"), Evening("evening"), Night("night");

    companion object {
        /** 07–15 day, 15–23 evening, otherwise night (same split as the ward screen). */
        fun at(time: LocalTime = LocalTime.now(ZoneId.systemDefault())): Shift = when (time.hour) {
            in 7..14 -> Day
            in 15..22 -> Evening
            else -> Night
        }
    }
}

/** Order life cycle the clinic can move forward, in the web screen's order. */
object OrderFlow {
    private val next = mapOf("pending" to "paid", "paid" to "in_progress", "in_progress" to "completed")
    fun nextOf(status: String): String? = next[status]
    fun isOpen(status: String) = status != "completed" && status != "cancelled"
}

/** Initials for a patient avatar: first letters of the first two words. */
fun initials(name: String): String = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2).joinToString("") { it.take(1) }

/** Accepts a scanned wristband for this patient: its MRN or its numeric id. */
fun wristbandMatches(scanned: String, mrn: String, patientId: Long): Boolean {
    val s = scanned.trim()
    return s.isNotEmpty() && (s.equals(mrn.trim(), ignoreCase = true) || s == patientId.toString())
}
