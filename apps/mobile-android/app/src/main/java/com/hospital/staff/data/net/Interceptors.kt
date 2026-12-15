package com.hospital.staff.data.net

import java.util.Locale
import java.util.UUID
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Response

/**
 * Every request is written against a placeholder host; this sends it to the server the user chose
 * (which can change without rebuilding the client) and signs it with the session token.
 */
class SessionInterceptor(
    private val baseUrl: () -> HttpUrl?,
    private val token: () -> String?,
    private val onUnauthorized: () -> Unit,
    private val userAgent: String = "HospitalStaff-Android"
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val base = baseUrl() ?: throw java.io.IOException("server address not set")
        val url = original.url.newBuilder()
            .scheme(base.scheme)
            .host(base.host)
            .port(base.port)
            .build()
        val builder = original.newBuilder()
            .url(url)
            .header("Accept", "application/json")
            .header("Accept-Language", Locale.getDefault().language)
            .header("X-Request-Id", UUID.randomUUID().toString())
            .header("User-Agent", userAgent)
        val t = token()
        if (t != null && original.header(NO_AUTH) == null) builder.header("Authorization", "Bearer $t")
        builder.removeHeader(NO_AUTH)
        val response = chain.proceed(builder.build())
        // A rejected token on any call except sign-in itself ends the session in the app.
        if (response.code == 401 && original.header(NO_AUTH) == null && t != null) onUnauthorized()
        return response
    }

    companion object {
        const val NO_AUTH = "X-No-Auth"
        const val PLACEHOLDER = "http://hospital.invalid/api/"
    }
}
