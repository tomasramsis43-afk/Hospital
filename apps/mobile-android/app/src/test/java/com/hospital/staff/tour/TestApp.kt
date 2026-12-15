package com.hospital.staff.tour

import android.content.Context
import com.hospital.staff.AppContainer
import com.hospital.staff.HospitalApp
import com.hospital.staff.data.session.SessionStore

/** The real app, with session storage the JVM can open (no Android keystore) and no WorkManager. */
class TestApp : HospitalApp() {
    override fun createContainer() = AppContainer(this, SessionStore(getSharedPreferences("session_test", Context.MODE_PRIVATE)))
    override val backgroundAlerts = false
}
