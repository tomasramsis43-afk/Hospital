package com.hospital.staff.ui.screens.referrals

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.Referral
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.KeyValue
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.ReasonDialog
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.launch

class ReferralsViewModel(app: AppContainer) : AppViewModel(app) {
    var referrals by mutableStateOf<Loadable<List<Referral>>>(Loadable.Loading)
        private set

    init { load() }

    fun load() = viewModelScope.launch {
        referrals = referrals.refreshing()
        referrals = app.clinical.referralsInbox().toLoadable()
    }

    fun respond(r: Referral, status: String, note: String?) =
        act(UiText.Res(R.string.referral_updated), { app.clinical.setReferralStatus(r.id, status, note) }) { load() }
}

@Composable
fun urgencyLabel(u: String) = stringResource(
    when (u) { "urgent" -> R.string.urgency_urgent; "emergency" -> R.string.urgency_emergency; else -> R.string.urgency_routine }
)

fun urgencyTone(u: String) = when (u) { "emergency" -> Tone.Danger; "urgent" -> Tone.Warning; else -> Tone.Neutral }

@Composable
fun referralStatusLabel(s: String) = stringResource(
    when (s) {
        "pending" -> R.string.ref_pending
        "accepted" -> R.string.ref_accepted
        "declined" -> R.string.ref_declined
        "completed" -> R.string.ref_completed
        "cancelled" -> R.string.ref_cancelled
        else -> R.string.unknown
    }
)

@Composable
fun ReferralsScreen(go: (String) -> Unit, back: () -> Unit) {
    val vm = appViewModel { ReferralsViewModel(it) }
    CollectMessages(vm)
    var filter by rememberSaveable { mutableStateOf("open") }
    var responding by remember { mutableStateOf<Pair<Referral, String>?>(null) }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.referrals), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Segmented(listOf("open" to stringResource(R.string.ref_open), "all" to stringResource(R.string.all)), filter, { filter = it })
            Spacer(Modifier.height(12.dp))
            LoadableContent(vm.referrals, { vm.load() }) { all ->
                val list = all.filter { filter == "all" || it.status == "pending" || it.status == "accepted" }
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_referrals))
                list.forEach { r ->
                    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, onClick = { go(Routes.patient(r.patientId)) },
                        highlight = if (r.status == "pending" && r.urgency == "emergency") Hc.colors.danger else null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(r.patientName.orEmpty(), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                                Text(listOfNotNull(r.mrn, stringResource(R.string.from_n, r.fromDoctorName.orEmpty()), Fmt.ago(r.createdAt)).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                            }
                            StatusPill(urgencyLabel(r.urgency), urgencyTone(r.urgency))
                        }
                        Text(r.reason, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.padding(top = 6.dp))
                        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            StatusPill(referralStatusLabel(r.status), if (r.status == "pending") Tone.Info else Tone.Neutral)
                            (r.toSpecialty ?: r.externalFacility)?.let { StatusPill(it, Tone.Neutral) }
                        }
                        r.responseNote?.takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.response), "$it — ${r.respondedByName.orEmpty()}") }
                        when (r.status) {
                            "pending" -> Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = { vm.respond(r, "accepted", null) }, enabled = !vm.busy, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.accept)) }
                                OutlinedButton(onClick = { responding = r to "declined" }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.decline)) }
                            }
                            "accepted" -> TextButton(onClick = { responding = r to "completed" }) { Text(stringResource(R.string.mark_completed)) }
                        }
                    }
                }
            }
        }
    }
    responding?.let { (r, status) ->
        ReasonDialog(
            stringResource(if (status == "declined") R.string.decline else R.string.mark_completed),
            stringResource(R.string.note), stringResource(R.string.save), minLength = if (status == "declined") 3 else 0,
            onDismiss = { responding = null }
        ) { note -> vm.respond(r, status, note.ifBlank { null }); responding = null }
    }
}
