package com.hospital.staff.data.repo

import com.hospital.staff.data.model.ChangePasswordRequest
import com.hospital.staff.data.model.LoginRequest
import com.hospital.staff.data.model.LoginResponse
import com.hospital.staff.data.model.SessionInfo
import com.hospital.staff.data.model.TwoFactorRequest
import com.hospital.staff.data.model.User
import com.hospital.staff.data.net.ApiException
import com.hospital.staff.data.net.HospitalApi
import com.hospital.staff.data.session.SessionStore
import com.hospital.staff.data.session.SignOutReason

/** Result of the password step: signed in, or the second factor is needed. */
sealed interface LoginStep {
    data class Done(val user: User, val previousLoginAt: String?) : LoginStep
    data class NeedsCode(val challengeToken: String, val fullName: String) : LoginStep
}

class AuthRepository(private val api: HospitalApi, private val session: SessionStore) {

    suspend fun login(username: String, password: String): Result<LoginStep> =
        apiCall { api.login(LoginRequest(username.trim(), password)) }.mapCatching(::finish)

    suspend fun verifyCode(challengeToken: String, code: String): Result<LoginStep> =
        apiCall { api.verify2fa(TwoFactorRequest(challengeToken, code.filter { !it.isWhitespace() })) }.mapCatching(::finish)

    private fun finish(r: LoginResponse): LoginStep {
        if (r.requires2fa && r.challengeToken != null) return LoginStep.NeedsCode(r.challengeToken, r.user?.fullName.orEmpty())
        val token = r.token ?: throw ApiException.Server(500, "NO_TOKEN", "", null)
        val user = r.user ?: throw ApiException.Server(500, "NO_USER", "", null)
        session.signIn(token, user)
        return LoginStep.Done(user, r.previousLoginAt)
    }

    /** Re-reads roles and permissions: an administrator's change applies without signing in again. */
    suspend fun refreshUser(): Result<User> = apiCall { api.me().user }.onSuccess(session::updateUser)

    suspend fun changePassword(current: String, new: String): Result<Unit> = apiCall {
        val r = api.changePassword(ChangePasswordRequest(current, new))
        val token = r.token ?: throw ApiException.Server(500, "NO_TOKEN", "", null)
        val user = r.user ?: throw ApiException.Server(500, "NO_USER", "", null)
        session.signIn(token, user.copy(mustChangePassword = false))
        // The answer carries no permission list: read it with the new token.
        session.updateUser(api.me().user)
    }

    suspend fun sessions(): Result<List<SessionInfo>> = apiCall { api.sessions() }

    suspend fun endOtherSessions(): Result<Unit> = apiCall { api.endOtherSessions(); Unit }

    /** Ends the session on the server too; the device forgets it whatever the server answers. */
    suspend fun logout() {
        apiCall { api.logout() }
        session.clearSession(SignOutReason.ByUser)
    }
}
