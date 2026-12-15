package com.hospital.staff.util

import android.content.Context
import com.hospital.staff.R
import com.hospital.staff.data.net.ApiException

/** A message for a snackbar: a resource in the app's language, or the server's own wording. */
sealed interface UiText {
    data class Res(val id: Int, val args: List<Any> = emptyList()) : UiText
    data class Raw(val text: String) : UiText

    fun resolve(context: Context): String = when (this) {
        is Res -> context.getString(id, *args.toTypedArray())
        is Raw -> text
    }
}

fun ApiException.toUiText(): UiText = when (this) {
    is ApiException.Network -> UiText.Res(R.string.error_network)
    is ApiException.Unauthorized -> UiText.Res(R.string.error_session_ended)
    is ApiException.PasswordChangeRequired -> UiText.Res(R.string.error_password_change_required)
    is ApiException.ModuleDisabled -> UiText.Res(R.string.error_module_disabled)
    is ApiException.Server -> when {
        serverMessage.isNotBlank() -> UiText.Raw(serverMessage)
        status == 403 -> UiText.Res(R.string.error_forbidden)
        status == 404 -> UiText.Res(R.string.error_not_found)
        status == 429 -> UiText.Res(R.string.error_rate_limited)
        else -> UiText.Res(R.string.error_server, listOf(status))
    }
}

fun Throwable.toUiText(): UiText = (this as? ApiException ?: ApiException.from(this)).toUiText()
