package com.hospital.staff

import android.app.Application
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import com.hospital.staff.data.session.SessionState
import com.hospital.staff.notify.AlertsWorker
import com.hospital.staff.notify.Notifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch

open class HospitalApp : Application() {
    lateinit var container: AppContainer
        private set
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    protected open fun createContainer() = AppContainer(this)

    /** Periodic checks through WorkManager; screenshot tests run without them. */
    protected open val backgroundAlerts = true

    override fun onCreate() {
        super.onCreate()
        container = createContainer()
        // Arabic is the hospital's default language; staff can switch to English in Settings.
        if (AppCompatDelegate.getApplicationLocales().isEmpty) {
            AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags("ar"))
        }
        Notifier.createChannels(this)
        if (!backgroundAlerts) return
        // Background alerts run only while someone is signed in on this device.
        scope.launch {
            container.session.state.distinctUntilChangedBy { it is SessionState.SignedIn }.collect { s ->
                if (s is SessionState.SignedIn) AlertsWorker.schedule(this@HospitalApp)
                else { AlertsWorker.cancel(this@HospitalApp); container.alertState.reset() }
            }
        }
    }
}
