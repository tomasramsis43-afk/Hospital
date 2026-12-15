package com.hospital.staff.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.hospital.staff.AppContainer
import com.hospital.staff.HospitalApp
import com.hospital.staff.util.UiText
import com.hospital.staff.util.toUiText
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/** Shared by every screen: one action at a time, and a message stream for the snackbar. */
abstract class AppViewModel(protected val app: AppContainer) : ViewModel() {
    private val _messages = MutableSharedFlow<UiText>(extraBufferCapacity = 8)
    val messages: SharedFlow<UiText> = _messages.asSharedFlow()

    var busy by mutableStateOf(false)
        private set

    protected fun say(text: UiText) { _messages.tryEmit(text) }

    /**
     * Runs a change on the server. On success shows [done] and runs [after] (usually a reload);
     * on failure shows the server's reason. Returns nothing: screens observe state.
     */
    protected fun <T> act(
        done: UiText? = null,
        block: suspend () -> Result<T>,
        onError: (Throwable) -> Unit = {},
        after: suspend (T) -> Unit = {}
    ) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                block().fold(
                    onSuccess = { done?.let(::say); after(it) },
                    onFailure = { say(it.toUiText()); onError(it) }
                )
            } finally {
                busy = false
            }
        }
    }
}

/** A view model built from the app container, keyed so each patient or visit gets its own. */
@Composable
inline fun <reified VM : ViewModel> appViewModel(key: String? = null, crossinline create: (AppContainer) -> VM): VM {
    val app = (LocalContext.current.applicationContext as HospitalApp).container
    return viewModel(key = key, factory = viewModelFactory { initializer { create(app) } })
}
