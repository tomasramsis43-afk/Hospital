package com.hospital.staff

import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.hospital.staff.data.session.SessionState
import com.hospital.staff.data.session.ThemeMode
import com.hospital.staff.notify.AlertChecker
import com.hospital.staff.notify.Notifier
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.HospitalRoot
import com.hospital.staff.ui.theme.HospitalTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    private val app get() = (application as HospitalApp).container

    /** Locked until the fingerprint or device PIN is given (when the setting is on). */
    var locked by mutableStateOf(false)
        private set
    private var backgroundedAt = 0L

    /** Where a tapped notification asked to go; consumed by the navigation once. */
    var pendingRoute by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Patient data never appears in screenshots or in the recent-apps preview.
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        locked = savedInstanceState == null && app.settings.settings.value.biometricLock && app.session.state.value is SessionState.SignedIn
        pendingRoute = intent?.getStringExtra(Notifier.EXTRA_ROUTE)?.takeIf(Routes::isKnown)

        setContent {
            val settings by app.settings.settings.collectAsStateWithLifecycle()
            val dark = when (settings.theme) {
                ThemeMode.System -> isSystemInDarkTheme()
                ThemeMode.Light -> false
                ThemeMode.Dark -> true
            }
            HospitalTheme(darkTheme = dark) {
                HospitalRoot(app = app, locked = locked, onUnlocked = { locked = false }, activity = this)
            }
        }

        // While the app is open, look for new alerts every minute (the background worker covers the rest).
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                val checker = AlertChecker(applicationContext, app)
                while (true) {
                    checker.check()
                    delay(60_000)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra(Notifier.EXTRA_ROUTE)?.takeIf(Routes::isKnown)?.let { pendingRoute = it }
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) backgroundedAt = SystemClock.elapsedRealtime()
    }

    override fun onStart() {
        super.onStart()
        val s = app.settings.settings.value
        if (backgroundedAt > 0 && s.biometricLock && app.session.state.value is SessionState.SignedIn &&
            SystemClock.elapsedRealtime() - backgroundedAt > s.lockAfterMinutes * 60_000L) {
            locked = true
        }
    }
}
