package com.hospital.staff.data.session

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.hospital.staff.data.model.User
import com.hospital.staff.data.net.AppJson
import com.hospital.staff.data.net.ServerUrl
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.HttpUrl

/** Who is signed in. The token never leaves encrypted storage except in the Authorization header. */
sealed interface SessionState {
    data object NoServer : SessionState
    data class SignedOut(val reason: SignOutReason? = null) : SessionState
    data class SignedIn(val user: User) : SessionState
}

enum class SignOutReason { Expired, ByUser }

class SessionStore(private val prefs: SharedPreferences) {
    /** The app always keeps the session in encrypted storage; the plain constructor is for tests. */
    constructor(context: Context) : this(openEncrypted(context))

    @Volatile private var cachedToken: String? = prefs.getString(KEY_TOKEN, null)
    @Volatile private var cachedUrl: HttpUrl? = prefs.getString(KEY_SERVER, null)?.let { (ServerUrl.parse(it) as? ServerUrl.Result.Valid)?.url }

    private val _state = MutableStateFlow(initialState())
    val state: StateFlow<SessionState> = _state.asStateFlow()

    val token: String? get() = cachedToken
    val serverUrl: HttpUrl? get() = cachedUrl
    val lastUsername: String? get() = prefs.getString(KEY_LAST_USER, null)
    val user: User? get() = (state.value as? SessionState.SignedIn)?.user

    private fun initialState(): SessionState {
        if (cachedUrl == null) return SessionState.NoServer
        val user = prefs.getString(KEY_USER, null)?.let { runCatching { AppJson.decodeFromString(User.serializer(), it) }.getOrNull() }
        return if (cachedToken != null && user != null) SessionState.SignedIn(user) else SessionState.SignedOut()
    }

    fun setServer(url: HttpUrl) {
        val changed = url != cachedUrl
        cachedUrl = url
        prefs.edit().putString(KEY_SERVER, url.toString()).apply()
        // A different hospital server never inherits the previous session.
        if (changed) clearSession(null) else if (_state.value is SessionState.NoServer) _state.value = SessionState.SignedOut()
    }

    fun signIn(token: String, user: User) {
        cachedToken = token
        prefs.edit()
            .putString(KEY_TOKEN, token)
            .putString(KEY_USER, AppJson.encodeToString(User.serializer(), user))
            .putString(KEY_LAST_USER, user.username)
            .apply()
        _state.value = SessionState.SignedIn(user)
    }

    /** Fresh roles and permissions from /auth/me, keeping the token. */
    fun updateUser(user: User) {
        if (cachedToken == null) return
        prefs.edit().putString(KEY_USER, AppJson.encodeToString(User.serializer(), user)).apply()
        _state.value = SessionState.SignedIn(user)
    }

    fun clearSession(reason: SignOutReason?) {
        cachedToken = null
        prefs.edit().remove(KEY_TOKEN).remove(KEY_USER).apply()
        _state.value = if (cachedUrl == null) SessionState.NoServer else SessionState.SignedOut(reason)
    }

    private companion object {
        const val KEY_TOKEN = "token"
        const val KEY_USER = "user"
        const val KEY_SERVER = "server"
        const val KEY_LAST_USER = "last_username"

        fun openEncrypted(context: Context): SharedPreferences {
            val key = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
            return EncryptedSharedPreferences.create(
                context, "session", key,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        }
    }
}
