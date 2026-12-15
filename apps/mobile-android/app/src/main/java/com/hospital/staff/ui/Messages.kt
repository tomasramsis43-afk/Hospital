package com.hospital.staff.ui

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext

val LocalSnackbar = staticCompositionLocalOf { SnackbarHostState() }

/** Shows a view model's messages in the app's snackbar. */
@Composable
fun CollectMessages(vm: AppViewModel) {
    val host = LocalSnackbar.current
    val ctx = LocalContext.current
    LaunchedEffect(vm) {
        vm.messages.collect { host.showSnackbar(it.resolve(ctx), withDismissAction = true) }
    }
}
