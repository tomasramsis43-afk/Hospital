package com.hospital.staff.util

import com.hospital.staff.data.net.ApiException

/** What a screen has for one piece of data. Old data stays visible while it reloads. */
sealed interface Loadable<out T> {
    data object Loading : Loadable<Nothing>
    data class Ready<T>(val data: T, val refreshing: Boolean = false) : Loadable<T>
    data class Failed(val error: ApiException) : Loadable<Nothing>

    val value: T? get() = (this as? Ready<T>)?.data
}

fun <T> Result<T>.toLoadable(): Loadable<T> = fold(
    onSuccess = { Loadable.Ready(it) },
    onFailure = { Loadable.Failed(it as? ApiException ?: ApiException.from(it)) }
)

/** Keeps showing the current data with a refresh indicator instead of a blank loading screen. */
fun <T> Loadable<T>.refreshing(): Loadable<T> = when (this) {
    is Loadable.Ready -> copy(refreshing = true)
    else -> Loadable.Loading
}
