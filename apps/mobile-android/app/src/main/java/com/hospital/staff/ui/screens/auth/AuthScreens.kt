package com.hospital.staff.ui.screens.auth

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Fingerprint
import androidx.compose.material.icons.outlined.LocalHospital
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.BuildConfig
import com.hospital.staff.R
import com.hospital.staff.data.net.ServerUrl
import com.hospital.staff.data.repo.LoginStep
import com.hospital.staff.data.session.SignOutReason
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.LtrField
import com.hospital.staff.ui.components.Wallpaper
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.UiText
import com.hospital.staff.util.toUiText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/** Centered glass sheet on the wallpaper, used by every screen before the app proper. */
@Composable
private fun AuthFrame(title: String, subtitle: String?, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Wallpaper {
        Column(
            Modifier.fillMaxSize().statusBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Spacer(Modifier.height(32.dp))
            Icon(Icons.Outlined.LocalHospital, null, tint = Hc.colors.accent, modifier = Modifier.size(56.dp))
            Spacer(Modifier.height(12.dp))
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineSmall, color = Hc.colors.text)
            Text(stringResource(R.string.app_tagline), style = MaterialTheme.typography.bodyMedium, color = Hc.colors.textSecondary, textAlign = TextAlign.Center)
            Spacer(Modifier.height(24.dp))
            GlassCard(Modifier.widthIn(max = 440.dp), contentPadding = 20.dp) {
                Text(title, style = MaterialTheme.typography.titleLarge, color = Hc.colors.text)
                if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.textSecondary)
                Spacer(Modifier.height(16.dp))
                content()
            }
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
private fun ErrorLine(text: String?) {
    if (text == null) return
    Text(
        text, color = Hc.colors.danger, style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier.padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }
    )
}

@Composable
private fun PrimaryButton(text: String, busy: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled && !busy, modifier = Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(8.dp)) {
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) else Text(text)
    }
}

@Composable
private fun PasswordField(value: String, onChange: (String) -> Unit, label: String, imeAction: ImeAction, onDone: () -> Unit = {}, isError: Boolean = false) {
    var visible by rememberSaveable { mutableStateOf(false) }
    OutlinedTextField(
        value = value, onValueChange = onChange, label = { Text(label) }, singleLine = true, isError = isError,
        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp),
        textStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Ltr),
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = imeAction),
        keyboardActions = KeyboardActions(onDone = { onDone() }, onGo = { onDone() }),
        trailingIcon = {
            IconButton(onClick = { visible = !visible }) {
                Icon(if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                    stringResource(if (visible) R.string.hide_password else R.string.show_password))
            }
        }
    )
}

// ---------------------------------------------------------------- Server address

class ServerViewModel(app: AppContainer) : AppViewModel(app) {
    var address by mutableStateOf(app.session.serverUrl?.toString()?.trimEnd('/') ?: BuildConfig.DEFAULT_SERVER_URL)
    var error by mutableStateOf<UiText?>(null)
        private set
    var checking by mutableStateOf(false)
        private set

    /** Checks the address answers like the hospital server (/healthz) before saving it. */
    fun save(onSaved: () -> Unit) {
        when (val r = ServerUrl.parse(address)) {
            ServerUrl.Result.Empty -> error = UiText.Res(R.string.server_required)
            ServerUrl.Result.Malformed -> error = UiText.Res(R.string.server_malformed)
            ServerUrl.Result.InsecurePublic -> error = UiText.Res(R.string.server_insecure)
            is ServerUrl.Result.Valid -> {
                checking = true; error = null
                viewModelScope.launch {
                    val ok = isHospitalServer(r.url)
                    checking = false
                    if (ok) { app.session.setServer(r.url); onSaved() } else error = UiText.Res(R.string.server_unreachable)
                }
            }
        }
    }

    private suspend fun isHospitalServer(base: HttpUrl): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val client = OkHttpClient.Builder().callTimeout(java.time.Duration.ofSeconds(10)).build()
            client.newCall(Request.Builder().url(base.resolve("healthz")!!).build()).execute().use {
                it.code in 200..299 && it.body?.string()?.contains("\"status\"") == true
            }
        }.getOrDefault(false)
    }
}

@Composable
fun ServerScreen(onDone: () -> Unit = {}, onCancel: (() -> Unit)? = null) {
    val vm = appViewModel { ServerViewModel(it) }
    val ctx = LocalContext.current
    AuthFrame(stringResource(R.string.server_title), stringResource(R.string.server_hint)) {
        LtrField(
            vm.address, { vm.address = it }, stringResource(R.string.server_address),
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
            isError = vm.error != null
        )
        Text(stringResource(R.string.server_examples), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary,
            modifier = Modifier.padding(top = 6.dp))
        ErrorLine(vm.error?.resolve(ctx))
        Spacer(Modifier.height(16.dp))
        PrimaryButton(stringResource(R.string.server_connect), vm.checking) { vm.save(onDone) }
        if (onCancel != null) TextButton(onClick = onCancel, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.cancel)) }
    }
}

// ---------------------------------------------------------------- Sign in

class LoginViewModel(app: AppContainer) : AppViewModel(app) {
    var username by mutableStateOf(app.session.lastUsername.orEmpty())
    var password by mutableStateOf("")
    var code by mutableStateOf("")
    var error by mutableStateOf<UiText?>(null)
        private set
    var challenge by mutableStateOf<LoginStep.NeedsCode?>(null)
        private set
    var working by mutableStateOf(false)
        private set

    val server: String get() = app.session.serverUrl?.host.orEmpty()

    fun signIn() {
        if (username.isBlank() || password.isEmpty()) { error = UiText.Res(R.string.login_required); return }
        run { app.auth.login(username, password) }
    }

    fun verify() {
        val c = challenge ?: return
        if (code.isBlank()) { error = UiText.Res(R.string.code_required); return }
        run { app.auth.verifyCode(c.challengeToken, code) }
    }

    fun backToPassword() { challenge = null; code = ""; error = null }

    private fun run(block: suspend () -> Result<LoginStep>) {
        if (working) return
        working = true; error = null
        viewModelScope.launch {
            block().fold(
                onSuccess = { step ->
                    password = ""
                    if (step is LoginStep.NeedsCode) challenge = step
                },
                onFailure = { error = it.toUiText() }
            )
            working = false
        }
    }
}

@Composable
fun LoginScreen(reason: SignOutReason?, onChangeServer: () -> Unit) {
    val vm = appViewModel { LoginViewModel(it) }
    val ctx = LocalContext.current
    val challenge = vm.challenge
    if (challenge == null) {
        AuthFrame(stringResource(R.string.login_title), stringResource(R.string.login_server, vm.server)) {
            if (reason == SignOutReason.Expired) {
                Text(stringResource(R.string.session_expired), color = Hc.colors.warning, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
            }
            LtrField(
                vm.username, { vm.username = it }, stringResource(R.string.username), Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next)
            )
            Spacer(Modifier.height(8.dp))
            PasswordField(vm.password, { vm.password = it }, stringResource(R.string.password), ImeAction.Go, onDone = vm::signIn)
            ErrorLine(vm.error?.resolve(ctx))
            Spacer(Modifier.height(16.dp))
            PrimaryButton(stringResource(R.string.sign_in), vm.working, onClick = vm::signIn)
            TextButton(onClick = onChangeServer, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.change_server)) }
        }
    } else {
        AuthFrame(stringResource(R.string.twofa_title), stringResource(R.string.twofa_hint, challenge.fullName)) {
            LtrField(
                vm.code, { vm.code = it.take(20) }, stringResource(R.string.twofa_code), Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done)
            )
            Text(stringResource(R.string.twofa_backup), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 6.dp))
            ErrorLine(vm.error?.resolve(ctx))
            Spacer(Modifier.height(16.dp))
            PrimaryButton(stringResource(R.string.verify), vm.working, onClick = vm::verify)
            TextButton(onClick = vm::backToPassword, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.back)) }
        }
    }
}

// ---------------------------------------------------------------- Password change

class PasswordViewModel(app: AppContainer) : AppViewModel(app) {
    var current by mutableStateOf("")
    var new by mutableStateOf("")
    var confirm by mutableStateOf("")
    var error by mutableStateOf<UiText?>(null)
        private set
    var working by mutableStateOf(false)
        private set

    fun submit(onDone: () -> Unit) {
        error = when {
            current.isEmpty() || new.isEmpty() -> UiText.Res(R.string.password_fill_all)
            new.length < 10 -> UiText.Res(R.string.password_too_short)
            new != confirm -> UiText.Res(R.string.password_mismatch)
            new == current -> UiText.Res(R.string.password_same)
            else -> null
        }
        if (error != null || working) return
        working = true
        viewModelScope.launch {
            app.auth.changePassword(current, new).fold(
                onSuccess = { current = ""; new = ""; confirm = ""; say(UiText.Res(R.string.password_changed)); onDone() },
                onFailure = { error = it.toUiText() }
            )
            working = false
        }
    }

    fun signOut() = viewModelScope.launch { app.auth.logout() }
}

/** Forced after an administrator reset (must_change_password) and offered from Settings. */
@Composable
fun ChangePasswordForm(vm: PasswordViewModel, onDone: () -> Unit) {
    val ctx = LocalContext.current
    PasswordField(vm.current, { vm.current = it }, stringResource(R.string.password_current), ImeAction.Next)
    Spacer(Modifier.height(8.dp))
    PasswordField(vm.new, { vm.new = it }, stringResource(R.string.password_new), ImeAction.Next)
    Spacer(Modifier.height(8.dp))
    PasswordField(vm.confirm, { vm.confirm = it }, stringResource(R.string.password_confirm), ImeAction.Done, onDone = { vm.submit(onDone) })
    Text(stringResource(R.string.password_rules), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 6.dp))
    ErrorLine(vm.error?.resolve(ctx))
    Spacer(Modifier.height(16.dp))
    PrimaryButton(stringResource(R.string.password_save), vm.working) { vm.submit(onDone) }
}

@Composable
fun ForcedPasswordScreen() {
    val vm = appViewModel { PasswordViewModel(it) }
    AuthFrame(stringResource(R.string.password_forced_title), stringResource(R.string.password_forced_hint)) {
        ChangePasswordForm(vm) {}
        TextButton(onClick = { vm.signOut() }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.sign_out)) }
    }
}

// ---------------------------------------------------------------- Biometric lock

fun canUseBiometric(activity: FragmentActivity): Boolean =
    BiometricManager.from(activity).canAuthenticate(
        BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
    ) == BiometricManager.BIOMETRIC_SUCCESS

fun askBiometric(activity: FragmentActivity, title: String, subtitle: String, onSuccess: () -> Unit) {
    val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onSuccess()
    })
    prompt.authenticate(
        BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            .build()
    )
}

@Composable
fun LockScreen(activity: FragmentActivity, userName: String, onUnlocked: () -> Unit, onSignOut: () -> Unit) {
    val title = stringResource(R.string.lock_title)
    val subtitle = stringResource(R.string.lock_hint)
    val unlock = {
        if (canUseBiometric(activity)) askBiometric(activity, title, subtitle, onUnlocked) else onUnlocked()
    }
    LaunchedEffect(Unit) { unlock() }
    AuthFrame(title, userName) {
        Icon(Icons.Outlined.Fingerprint, null, tint = Hc.colors.accent, modifier = Modifier.size(48.dp).align(Alignment.CenterHorizontally))
        Spacer(Modifier.height(16.dp))
        PrimaryButton(stringResource(R.string.unlock), busy = false, onClick = unlock)
        TextButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.sign_out)) }
    }
}
