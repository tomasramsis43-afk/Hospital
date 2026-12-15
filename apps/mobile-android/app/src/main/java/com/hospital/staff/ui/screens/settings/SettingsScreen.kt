package com.hospital.staff.ui.screens.settings

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.os.LocaleListCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.BuildConfig
import com.hospital.staff.R
import com.hospital.staff.data.model.SessionInfo
import com.hospital.staff.data.session.AppSettings
import com.hospital.staff.data.session.ThemeMode
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.ConfirmDialog
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.KeyValue
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.screens.auth.ChangePasswordForm
import com.hospital.staff.ui.screens.auth.PasswordViewModel
import com.hospital.staff.ui.screens.auth.canUseBiometric
import com.hospital.staff.ui.screens.home.roleLabel
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.UiText
import kotlinx.coroutines.launch

class SettingsViewModel(app: AppContainer) : AppViewModel(app) {
    val settings = app.settings.settings
    val server: String = app.session.serverUrl?.toString()?.removeSuffix("/").orEmpty()
    var sessions by mutableStateOf<List<SessionInfo>?>(null)
        private set

    init { loadSessions() }

    fun update(change: (AppSettings) -> AppSettings) = app.settings.update(change)

    fun loadSessions() = viewModelScope.launch { sessions = app.auth.sessions().getOrNull() }

    fun endOthers() = act(UiText.Res(R.string.sessions_ended), { app.auth.endOtherSessions() }) { loadSessions() }

    fun signOut() = viewModelScope.launch { app.auth.logout() }
}

@Composable
fun SettingsScreen(back: () -> Unit) {
    val ctx = LocalContext.current
    val access = LocalAccess.current
    val vm = appViewModel { SettingsViewModel(it) }
    CollectMessages(vm)
    val s by vm.settings.collectAsStateWithLifecycle()
    var changingPassword by rememberSaveable { mutableStateOf(false) }
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    val language = AppCompatDelegate.getApplicationLocales().toLanguageTags().take(2).ifEmpty { "ar" }

    var notifyAllowed by remember {
        mutableStateOf(Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    }
    val askNotify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { notifyAllowed = it }
    val biometricAvailable = remember { (ctx as? FragmentActivity)?.let(::canUseBiometric) == true }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.settings), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            GlassCard {
                Text(access.user.fullName, style = MaterialTheme.typography.titleLarge, color = Hc.colors.text)
                Text(listOf(access.user.username).plus(access.user.roles.map { roleLabel(it) }).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }

            SectionTitle(stringResource(R.string.appearance))
            GlassCard {
                Text(stringResource(R.string.language), style = MaterialTheme.typography.labelLarge, color = Hc.colors.textSecondary)
                Spacer(Modifier.height(6.dp))
                Segmented(listOf("ar" to "العربية", "en" to "English"), language, { tag ->
                    AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(tag))
                })
                Spacer(Modifier.height(12.dp))
                Text(stringResource(R.string.theme), style = MaterialTheme.typography.labelLarge, color = Hc.colors.textSecondary)
                Spacer(Modifier.height(6.dp))
                Segmented(
                    listOf(ThemeMode.System to stringResource(R.string.theme_system), ThemeMode.Light to stringResource(R.string.theme_light), ThemeMode.Dark to stringResource(R.string.theme_dark)),
                    s.theme, { t -> vm.update { it.copy(theme = t) } }
                )
            }

            SectionTitle(stringResource(R.string.security))
            GlassCard {
                SwitchRow(stringResource(R.string.biometric_lock), stringResource(if (biometricAvailable) R.string.biometric_lock_sub else R.string.biometric_unavailable),
                    s.biometricLock, enabled = biometricAvailable) { on -> vm.update { it.copy(biometricLock = on) } }
                if (s.biometricLock) {
                    Text(stringResource(R.string.lock_after), style = MaterialTheme.typography.labelLarge, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 8.dp))
                    Spacer(Modifier.height(6.dp))
                    Segmented(listOf(0, 2, 5, 15).map { it to if (it == 0) stringResource(R.string.lock_immediately) else stringResource(R.string.minutes_n, it) },
                        s.lockAfterMinutes, { m -> vm.update { it.copy(lockAfterMinutes = m) } })
                }
                Spacer(Modifier.height(12.dp))
                if (!changingPassword) OutlinedButton(onClick = { changingPassword = true }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.change_password)) }
                else {
                    val pvm = appViewModel { PasswordViewModel(it) }
                    CollectMessages(pvm)
                    ChangePasswordForm(pvm) { changingPassword = false; vm.loadSessions() }
                    TextButton(onClick = { changingPassword = false }) { Text(stringResource(R.string.cancel)) }
                }
            }

            SectionTitle(stringResource(R.string.notifications))
            GlassCard {
                if (!notifyAllowed) {
                    Text(stringResource(R.string.notify_blocked), style = MaterialTheme.typography.bodyMedium, color = Hc.colors.warning)
                    Button(onClick = { if (Build.VERSION.SDK_INT >= 33) askNotify.launch(Manifest.permission.POST_NOTIFICATIONS) }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.allow_notifications)) }
                    Spacer(Modifier.height(8.dp))
                }
                if (access.labAlerts) SwitchRow(stringResource(R.string.notify_critical), null, s.notifyCritical) { on -> vm.update { it.copy(notifyCritical = on) } }
                if (access.clinic && access.isDoctor) SwitchRow(stringResource(R.string.notify_queue), null, s.notifyQueue) { on -> vm.update { it.copy(notifyQueue = on) } }
                if (access.ward && access.nursingWrite) SwitchRow(stringResource(R.string.notify_ward), null, s.notifyWard) { on -> vm.update { it.copy(notifyWard = on) } }
                if (access.er) SwitchRow(stringResource(R.string.notify_er), null, s.notifyEr) { on -> vm.update { it.copy(notifyEr = on) } }
                Text(stringResource(R.string.notify_note), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 6.dp))
            }

            SectionTitle(stringResource(R.string.sessions))
            GlassCard(contentPadding = 8.dp) {
                vm.sessions?.forEach { x ->
                    ListRow(
                        title = x.userAgent?.let(::deviceName) ?: stringResource(R.string.unknown_device),
                        subtitle = listOfNotNull(x.ip, x.lastSeenAt?.let { Fmt.ago(it) }).joinToString(" · "),
                        trailing = if (x.current) ({ StatusPill(stringResource(R.string.this_device), Tone.Success) }) else null
                    )
                }
                if ((vm.sessions?.count { !it.current } ?: 0) > 0) TextButton(onClick = vm::endOthers, enabled = !vm.busy) { Text(stringResource(R.string.end_other_sessions)) }
            }

            SectionTitle(stringResource(R.string.connection))
            GlassCard {
                KeyValue(stringResource(R.string.server), vm.server)
                KeyValue(stringResource(R.string.app_version), BuildConfig.VERSION_NAME)
                Text(stringResource(R.string.change_server_hint), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }
            Spacer(Modifier.height(16.dp))
            Button(onClick = { confirmSignOut = true }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp),
                colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = Hc.colors.danger)) { Text(stringResource(R.string.sign_out)) }
            Spacer(Modifier.height(24.dp))
        }
    }
    if (confirmSignOut) ConfirmDialog(stringResource(R.string.sign_out), stringResource(R.string.sign_out_confirm), stringResource(R.string.sign_out),
        onDismiss = { confirmSignOut = false }, onConfirm = { confirmSignOut = false; vm.signOut() }, danger = true)
}

@Composable
private fun SwitchRow(title: String, subtitle: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(checked, enabled = enabled, role = Role.Switch, onValueChange = onChange).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = Hc.colors.text)
            subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary) }
        }
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

/** A short device name from a browser or app user agent. */
private fun deviceName(ua: String): String = when {
    ua.startsWith("HospitalStaff-Android") -> "Android · " + ua.substringAfter("(", "").substringBefore(")").ifBlank { "app" }
    "Windows" in ua -> "Windows"
    "Macintosh" in ua || "Mac OS" in ua -> "Mac"
    "iPhone" in ua -> "iPhone"
    "Android" in ua -> "Android"
    "Linux" in ua -> "Linux"
    else -> ua.take(40)
}
