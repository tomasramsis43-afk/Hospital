package com.hospital.staff

import android.content.Context
import com.hospital.staff.data.net.AppJson
import com.hospital.staff.data.net.HospitalApi
import com.hospital.staff.data.net.SessionInterceptor
import com.hospital.staff.data.repo.AuthRepository
import com.hospital.staff.data.repo.ClinicalRepository
import com.hospital.staff.data.session.SessionStore
import com.hospital.staff.data.session.SettingsStore
import com.hospital.staff.data.session.SignOutReason
import com.hospital.staff.notify.AlertState
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/** The app's single set of services, built once in [HospitalApp]. */
class AppContainer(context: Context, val session: SessionStore = SessionStore(context)) {
    val settings = SettingsStore(context)
    val alertState = AlertState(context)

    private val http = OkHttpClient.Builder()
        .addInterceptor(SessionInterceptor(
            baseUrl = { session.serverUrl },
            token = { session.token },
            onUnauthorized = { session.clearSession(SignOutReason.Expired) },
            // Shown in the web app's session list; header values must stay ASCII.
            userAgent = "HospitalStaff-Android/${BuildConfig.VERSION_NAME} (${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL})"
                .filter { it.code in 32..126 }
        ))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    val api: HospitalApi = Retrofit.Builder()
        .baseUrl(SessionInterceptor.PLACEHOLDER)
        .client(http)
        .addConverterFactory(AppJson.asConverterFactory("application/json".toMediaType()))
        .build()
        .create(HospitalApi::class.java)

    val auth = AuthRepository(api, session)
    val clinical = ClinicalRepository(api)
}
