package com.hospital.staff.data.net

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The hospital server address typed by staff: the public gateway (https://hospital.example.com)
 * or the machine on the hospital network (http://192.168.1.10:3000).
 *
 * Plain http is accepted only for a private network address, so patient data never crosses
 * the internet unencrypted.
 */
object ServerUrl {
    sealed interface Result {
        data class Valid(val url: HttpUrl) : Result
        data object Empty : Result
        data object Malformed : Result
        data object InsecurePublic : Result
    }

    fun parse(input: String): Result {
        var text = input.trim()
        if (text.isEmpty()) return Result.Empty
        // Decide on the scheme before trimming slashes, so "http://" alone stays malformed.
        if (!text.contains("://")) text = (if (looksPrivate(text.substringBefore('/').substringBefore(':'))) "http://" else "https://") + text
        text = text.trimEnd('/')
        val url = "$text/".toHttpUrlOrNull() ?: return Result.Malformed
        if (url.host.isBlank()) return Result.Malformed
        // The app adds /api itself: an address copied from a screen URL keeps only its origin.
        val base = url.newBuilder().encodedPath("/").query(null).fragment(null).build()
        if (!base.isHttps && !looksPrivate(base.host)) return Result.InsecurePublic
        return Result.Valid(base)
    }

    /** localhost, 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale) and *.local names. */
    fun looksPrivate(host: String): Boolean {
        val h = host.lowercase().removePrefix("[").removeSuffix("]")
        if (h == "localhost" || h.endsWith(".local") || h == "::1" || h == "10.0.2.2") return true
        val parts = h.split('.')
        if (parts.size != 4 || parts.any { p -> p.toIntOrNull()?.let { it !in 0..255 } ?: true }) return false
        val (a, b) = parts[0].toInt() to parts[1].toInt()
        return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 100 && b in 64..127)
    }
}
