package com.hospital.staff.tour

import android.content.Intent
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import androidx.core.os.LocaleListCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import com.hospital.staff.MainActivity
import com.hospital.staff.data.net.ServerUrl
import com.hospital.staff.data.repo.LoginStep
import com.hospital.staff.data.session.ThemeMode
import com.hospital.staff.notify.Notifier
import com.hospital.staff.ui.nav.Routes
import java.io.File
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Opens the real screens, signed in to a running hospital server with demo data, and saves a
 * screenshot of each in Arabic/light and English/dark. Skipped unless -PscreenshotServer is given.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = TestApp::class, sdk = [32], qualifiers = "w400dp-h860dp-xhdpi")
class ScreenTourTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val server = System.getProperty("hospital.screenshotServer")
    private val password = System.getProperty("hospital.screenshotPassword") ?: "Demo#Hospital2026"
    private val outDir = File(System.getProperty("hospital.screenshotDir") ?: "build/screenshots")
    private val app get() = ApplicationProvider.getApplicationContext<TestApp>()

    private fun signIn(username: String, lang: String, theme: ThemeMode) {
        assumeTrue("no -PscreenshotServer", server != null)
        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(lang))
        app.container.settings.update { it.copy(theme = theme, biometricLock = false) }
        app.container.session.setServer((ServerUrl.parse(server!!) as ServerUrl.Result.Valid).url)
        val step = runBlocking { app.container.auth.login(username, password).getOrThrow() }
        check(step is LoginStep.Done) { "the demo account asks for a second factor" }
    }

    /** Opens [route] and saves the screen once [ready] text is on it. */
    private fun shot(name: String, route: String?, vararg ready: String) {
        val intent = Intent(app, MainActivity::class.java).apply { route?.let { putExtra(Notifier.EXTRA_ROUTE, it) } }
        ActivityScenario.launch<MainActivity>(intent).use {
            ready.forEach { text ->
                compose.waitUntil(20_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
            }
            compose.mainClock.advanceTimeBy(600)
            compose.waitForIdle()
            outDir.mkdirs()
            compose.onRoot().captureRoboImage(File(outDir, "$name.png").path)
        }
    }

    private fun tour(prefix: String, lang: String, theme: ThemeMode) {
        signIn("dr1", lang, theme)
        val c = app.container.clinical
        val me = app.container.session.user!!
        val visits = runBlocking { c.openVisits(mine = false).getOrThrow() }
        val admission = runBlocking { c.admissions().getOrThrow() }.firstOrNull()
        val ticket = runBlocking { c.erTickets().getOrThrow() }.firstOrNull()

        shot("$prefix-01-home", null, me.fullName)
        shot("$prefix-02-clinic-queue", Routes.CLINIC, visits.firstOrNull()?.patientName ?: "")
        visits.firstOrNull()?.let { v -> shot("$prefix-03-encounter", Routes.encounter(v.id), v.patientName ?: v.visitNumber) }
        visits.firstOrNull()?.let { v -> shot("$prefix-04-patient-file", Routes.patient(v.patientId), v.patientName ?: "") }
        shot("$prefix-05-ward", Routes.WARD, admission?.patientName ?: "")
        admission?.let { a -> shot("$prefix-06-admission", Routes.admission(a.id), a.patientName) }
        ticket?.let { t -> shot("$prefix-07-er-ticket", Routes.erTicket(t.id), t.patientName) }
        shot("$prefix-08-er-board", Routes.ER_LIST, ticket?.patientName ?: "")
        shot("$prefix-09-referrals", Routes.REFERRALS)
        shot("$prefix-10-appointments", Routes.APPOINTMENTS)
        shot("$prefix-11-more", Routes.MORE)
        shot("$prefix-12-settings", Routes.SETTINGS, me.fullName)
        runBlocking { c.surgeries(LocalDate.now()).getOrNull() }?.firstOrNull()?.let { s -> shot("$prefix-13-surgery", Routes.surgery(s.id), s.patientName) }
    }

    @Test fun doctorArabicLight() = tour("ar-light", "ar", ThemeMode.Light)

    @Test fun doctorEnglishDark() = tour("en-dark", "en", ThemeMode.Dark)

    @Test fun nurseArabic() {
        signIn("nurse1", "ar", ThemeMode.Light)
        val admission = runBlocking { app.container.clinical.admissions().getOrThrow() }.firstOrNull()
        shot("nurse-01-home", null, app.container.session.user!!.fullName)
        admission?.let { a -> shot("nurse-02-mar", Routes.admission(a.id), a.patientName) }
        shot("nurse-03-handover", Routes.HANDOVER)
    }

    @Test fun signInScreens() {
        assumeTrue("no -PscreenshotServer", server != null)
        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags("ar"))
        app.container.settings.update { it.copy(theme = ThemeMode.Light) }
        app.container.session.clearSession(null)
        app.container.session.setServer((ServerUrl.parse(server!!) as ServerUrl.Result.Valid).url)
        shot("ar-00-login", null)
    }
}
