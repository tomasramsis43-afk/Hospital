package com.hospital.staff.data.session

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class ThemeMode { System, Light, Dark }

data class AppSettings(
    val theme: ThemeMode = ThemeMode.System,
    /** Ask for the fingerprint or device PIN when the app comes back after [lockAfterMinutes]. */
    val biometricLock: Boolean = false,
    val lockAfterMinutes: Int = 2,
    val notifyCritical: Boolean = true,
    val notifyQueue: Boolean = true,
    val notifyWard: Boolean = true,
    val notifyEr: Boolean = true
)

/** Device preferences that are not secret (the language lives with AppCompat's per-app locale). */
class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val _settings = MutableStateFlow(read())
    val settings: StateFlow<AppSettings> = _settings.asStateFlow()

    private fun read() = AppSettings(
        theme = runCatching { ThemeMode.valueOf(prefs.getString("theme", null) ?: "System") }.getOrDefault(ThemeMode.System),
        biometricLock = prefs.getBoolean("biometric", false),
        lockAfterMinutes = prefs.getInt("lock_after", 2),
        notifyCritical = prefs.getBoolean("n_critical", true),
        notifyQueue = prefs.getBoolean("n_queue", true),
        notifyWard = prefs.getBoolean("n_ward", true),
        notifyEr = prefs.getBoolean("n_er", true)
    )

    fun update(change: (AppSettings) -> AppSettings) {
        val s = change(_settings.value)
        prefs.edit()
            .putString("theme", s.theme.name)
            .putBoolean("biometric", s.biometricLock)
            .putInt("lock_after", s.lockAfterMinutes)
            .putBoolean("n_critical", s.notifyCritical)
            .putBoolean("n_queue", s.notifyQueue)
            .putBoolean("n_ward", s.notifyWard)
            .putBoolean("n_er", s.notifyEr)
            .apply()
        _settings.value = s
    }
}
