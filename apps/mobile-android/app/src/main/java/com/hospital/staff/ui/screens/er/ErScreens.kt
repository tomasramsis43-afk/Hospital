package com.hospital.staff.ui.screens.er

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.FolderShared
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.ErTicket
import com.hospital.staff.data.model.TriageBody
import com.hospital.staff.data.net.textOf
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.Field
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.KeyValue
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.PatientHeader
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.looseVitalsLine
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.screens.ward.LooseVitalsInputs
import com.hospital.staff.ui.screens.ward.looseVitalsBody
import com.hospital.staff.ui.screens.ward.looseVitalsValid
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Triage colours follow the five-level scale: 1 resuscitation … 5 non-urgent. */
fun triageTone(level: Int?): Tone = when (level) {
    1, 2 -> Tone.Danger
    3 -> Tone.Warning
    4 -> Tone.Info
    5 -> Tone.Success
    else -> Tone.Neutral
}

@Composable
fun triageLabel(level: Int?) = if (level == null) stringResource(R.string.not_triaged) else stringResource(R.string.triage_level_n, level)

@Composable
fun erStatusLabel(s: String) = stringResource(
    when (s) {
        "waiting" -> R.string.er_waiting
        "triaged" -> R.string.er_triaged
        "in_treatment" -> R.string.er_in_treatment
        "discharged" -> R.string.er_discharged
        "admitted" -> R.string.er_admitted
        "left" -> R.string.er_left
        else -> R.string.unknown
    }
)

private fun isOpen(s: String) = s == "waiting" || s == "triaged" || s == "in_treatment"

// ---------------------------------------------------------------- List

class ErListViewModel(app: AppContainer) : AppViewModel(app) {
    var tickets by mutableStateOf<Loadable<List<ErTicket>>>(Loadable.Loading)
        private set

    fun load() = viewModelScope.launch {
        tickets = tickets.refreshing()
        tickets = app.clinical.erTickets().toLoadable()
    }
}

@Composable
fun ErListScreen(go: (String) -> Unit, onBack: (() -> Unit)?) {
    val vm = appViewModel { ErListViewModel(it) }
    CollectMessages(vm)
    // The ER board moves fast: refresh every 30 seconds while it is on screen.
    LaunchedEffect(Unit) { while (isActive) { vm.load(); delay(30_000) } }
    var filter by rememberSaveable { mutableStateOf("open") }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.nav_er), onBack = onBack) { IconButton(onClick = { vm.load() }) { Icon(Icons.Outlined.Refresh, stringResource(R.string.refresh)) } } }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Segmented(
                listOf("open" to stringResource(R.string.er_filter_open), "waiting" to stringResource(R.string.er_filter_untriaged), "treatment" to stringResource(R.string.er_in_treatment)),
                filter, { filter = it }
            )
            Spacer(Modifier.height(12.dp))
            LoadableContent(vm.tickets, { vm.load() }) { all ->
                val list = all.filter {
                    when (filter) {
                        "waiting" -> it.status == "waiting"
                        "treatment" -> it.status == "in_treatment"
                        else -> isOpen(it.status)
                    }
                }.sortedWith(compareBy<ErTicket> { it.triageLevel ?: 0 }.thenBy { it.createdAt })
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_er_tickets))
                list.forEach { t ->
                    GlassCard(Modifier.padding(bottom = 8.dp), onClick = { go(Routes.erTicket(t.id)) }, contentPadding = 12.dp,
                        highlight = if (t.triageLevel in 1..2) Hc.colors.danger else null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(t.patientName, style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                                Text(listOfNotNull(t.ticketNumber, t.mrn, stringResource(R.string.waiting_for_n, Fmt.ago(t.createdAt))).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                            }
                            StatusPill(triageLabel(t.triageLevel), triageTone(t.triageLevel))
                        }
                        Text(t.complaint, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.padding(top = 4.dp), maxLines = 2)
                        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            StatusPill(erStatusLabel(t.status), if (t.status == "in_treatment") Tone.Info else Tone.Neutral)
                            if (t.allergies.isNotEmpty()) StatusPill(stringResource(R.string.allergic), Tone.Danger)
                            t.doctorName?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary) }
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------- Ticket

class ErTicketViewModel(app: AppContainer, val ticketId: Long) : AppViewModel(app) {
    var ticket by mutableStateOf<Loadable<ErTicket>>(Loadable.Loading)
        private set
    var level by mutableIntStateOf(0)
    val vitals = mutableStateMapOf<String, String>()

    init { load() }

    fun load() = viewModelScope.launch {
        ticket = ticket.refreshing()
        val r = app.clinical.erTicket(ticketId)
        ticket = r.toLoadable()
        r.getOrNull()?.let { t ->
            if (level == 0) level = t.triageLevel ?: 0
            if (vitals.isEmpty()) listOf("bp", "pulse", "temp", "spo2", "rr").forEach { k ->
                (t.vitals.textOf(k) ?: if (k == "pulse") t.vitals.textOf("hr") else null)?.let { vitals[k] = it }
            }
        }
    }

    fun triage() {
        if (level !in 1..5) { say(UiText.Res(R.string.pick_triage_level)); return }
        if (!looseVitalsValid(vitals)) { say(UiText.Res(R.string.vitals_out_of_range)); return }
        act(UiText.Res(R.string.triage_saved), { app.clinical.triage(ticketId, TriageBody(level, looseVitalsBody(vitals))) }) { load() }
    }

    fun start() = act(UiText.Res(R.string.treatment_started), { app.clinical.startTreatment(ticketId) }) { load() }

    fun close(status: String, disposition: String, done: () -> Unit) =
        act(UiText.Res(R.string.ticket_closed), { app.clinical.closeTicket(ticketId, status, disposition.trim().ifEmpty { null }) }) { done(); load() }
}

@Composable
fun ErTicketScreen(ticketId: Long, go: (String) -> Unit, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel(key = "er-$ticketId") { ErTicketViewModel(it, ticketId) }
    CollectMessages(vm)
    var closing by rememberSaveable { mutableStateOf(false) }
    val t = vm.ticket.value

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = {
            AppTopBar(t?.patientName ?: stringResource(R.string.er_ticket), onBack = back, subtitle = t?.ticketNumber) {
                if (t != null) IconButton(onClick = { go(Routes.patient(t.patientId)) }) { Icon(Icons.Outlined.FolderShared, stringResource(R.string.patient_file)) }
            }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            LoadableContent(vm.ticket, { vm.load() }) { tk ->
                val open = isOpen(tk.status)
                PatientHeader(tk.patientName, tk.mrn.orEmpty(), listOf(stringResource(R.string.arrived_n, Fmt.dateTime(tk.createdAt))), tk.allergies) {
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        StatusPill(triageLabel(tk.triageLevel), triageTone(tk.triageLevel))
                        StatusPill(erStatusLabel(tk.status), if (tk.status == "in_treatment") Tone.Info else Tone.Neutral)
                    }
                    Spacer(Modifier.height(6.dp))
                    KeyValue(stringResource(R.string.complaint), tk.complaint)
                    looseVitalsLine(tk.vitals).takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.latest_vitals), it) }
                    tk.doctorName?.let { KeyValue(stringResource(R.string.doctor), listOfNotNull(it, tk.doctorSpecialty).joinToString(" · ")) }
                    tk.disposition?.let { KeyValue(stringResource(R.string.disposition), it) }
                }
                if (tk.team.isNotEmpty()) {
                    SectionTitle(stringResource(R.string.er_team))
                    GlassCard(contentPadding = 8.dp) {
                        tk.team.forEach { m -> ListRow(m.name.orEmpty(), m.levelLabel ?: m.level) }
                    }
                }
                if (open && access.triage) {
                    SectionTitle(stringResource(R.string.triage))
                    GlassCard {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            (1..5).forEach { n ->
                                val selected = vm.level == n
                                val desc = stringResource(R.string.triage_level_n, n)
                                if (selected) Button(onClick = { vm.level = n }, Modifier.weight(1f).semantics { contentDescription = desc }, shape = RoundedCornerShape(8.dp)) { Text("$n") }
                                else OutlinedButton(onClick = { vm.level = n }, Modifier.weight(1f).semantics { contentDescription = desc }, shape = RoundedCornerShape(8.dp)) { Text("$n") }
                            }
                        }
                        Text(stringResource(R.string.triage_scale_hint), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 4.dp))
                        Spacer(Modifier.height(8.dp))
                        LooseVitalsInputs(vm.vitals, pulseKey = "pulse")
                        Spacer(Modifier.height(8.dp))
                        Button(onClick = vm::triage, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.save_triage)) }
                    }
                }
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (open && access.erManage && tk.status != "in_treatment") Button(onClick = vm::start, enabled = !vm.busy, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.start_treatment)) }
                    if (tk.visitId != null && access.emrWrite) OutlinedButton(onClick = { go(Routes.encounter(tk.visitId)) }, shape = RoundedCornerShape(8.dp)) {
                        Icon(Icons.Outlined.EditNote, null); Spacer(Modifier.width(6.dp)); Text(stringResource(R.string.open_encounter))
                    }
                }
                if (open && access.erManage) TextButton(onClick = { closing = true }, modifier = Modifier.padding(top = 4.dp)) { Text(stringResource(R.string.close_ticket)) }
            }
        }
    }
    if (closing) CloseTicketDialog(onDismiss = { closing = false }) { s, d -> vm.close(s, d) { closing = false } }
}

@Composable
private fun CloseTicketDialog(onDismiss: () -> Unit, onConfirm: (String, String) -> Unit) {
    var status by rememberSaveable { mutableStateOf("discharged") }
    var disposition by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.close_ticket)) },
        text = {
            Column {
                Segmented(listOf("discharged" to stringResource(R.string.er_discharged), "admitted" to stringResource(R.string.er_admitted), "left" to stringResource(R.string.er_left)), status, { status = it })
                Spacer(Modifier.height(8.dp))
                Field(disposition, { disposition = it.take(1000) }, stringResource(R.string.disposition), minLines = 3)
                if (status == "admitted") Text(stringResource(R.string.admit_from_web_hint), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }
        },
        confirmButton = { Button(onClick = { onConfirm(status, disposition) }) { Text(stringResource(R.string.confirm)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}
