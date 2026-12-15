package com.hospital.staff.notify

import android.content.Context

/**
 * Which alerts this device has already announced, per kind, so each critical result, queued patient,
 * handover or ER case is notified once. The first check after sign-in only records what is already
 * there: nobody gets a burst of old alerts.
 */
class AlertState(context: Context) {
    private val prefs = context.getSharedPreferences("alerts", Context.MODE_PRIVATE)

    fun seen(kind: String): Set<String> = prefs.getStringSet("seen_$kind", emptySet()) ?: emptySet()
    fun hasBaseline(kind: String) = prefs.getBoolean("base_$kind", false)

    /** Records [current] as seen and returns the ids that are new since last time (none on the first check). */
    fun diff(kind: String, current: Set<String>): Set<String> {
        val fresh = if (hasBaseline(kind)) current - seen(kind) else emptySet()
        // Keep only ids still present: the set cannot grow without bound.
        prefs.edit().putStringSet("seen_$kind", current).putBoolean("base_$kind", true).apply()
        return fresh
    }

    fun reset() = prefs.edit().clear().apply()
}
