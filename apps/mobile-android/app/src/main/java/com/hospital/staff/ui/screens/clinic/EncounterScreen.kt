package com.hospital.staff.ui.screens.clinic

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.FolderShared
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.ClinicalNote
import com.hospital.staff.data.model.ClinicalOrder
import com.hospital.staff.data.model.Encounter
import com.hospital.staff.data.model.NewNote
import com.hospital.staff.data.model.NewOrder
import com.hospital.staff.data.model.NewReferral
import com.hospital.staff.data.model.OrderItem
import com.hospital.staff.data.model.PatientProfile
import com.hospital.staff.data.model.VitalRow
import com.hospital.staff.domain.Icd10
import com.hospital.staff.domain.OrderFlow
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.ChipRow
import com.hospital.staff.ui.components.ConfirmDialog
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.Field
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.PatientHeader
import com.hospital.staff.ui.components.ReasonDialog
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.VitalsForm
import com.hospital.staff.ui.components.VitalsHistory
import com.hospital.staff.ui.components.genderLabel
import com.hospital.staff.ui.components.listSep
import com.hospital.staff.ui.components.orderStatusLabel
import com.hospital.staff.ui.components.orderStatusTone
import com.hospital.staff.ui.components.orderTypeLabel
import com.hospital.staff.ui.components.priorityLabel
import com.hospital.staff.ui.components.vitalsLine
import com.hospital.staff.ui.components.vitalsValid
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.toLoadable
import java.util.Locale
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

class EncounterViewModel(app: AppContainer, val visitId: Long) : AppViewModel(app) {
    var encounter by mutableStateOf<Loadable<Encounter>>(Loadable.Loading)
        private set
    var profile by mutableStateOf<PatientProfile?>(null)
        private set
    var history by mutableStateOf<List<ClinicalNote>?>(null)
        private set
    var vitals by mutableStateOf<List<VitalRow>?>(null)
        private set
    var specialties by mutableStateOf<List<String>>(emptyList())
        private set

    // Note form
    var complaint by mutableStateOf("")
    var historyText by mutableStateOf("")
    var exam by mutableStateOf("")
    var plan by mutableStateOf("")
    val diagnosis = mutableStateListOf<String>()
    var dxQuery by mutableStateOf("")

    // Vitals form
    val vitalValues = mutableStateMapOf<String, String>()
    var vitalNote by mutableStateOf("")

    // Order form
    var orderType by mutableStateOf("lab")
    var orderPriority by mutableStateOf("normal")
    var orderItems by mutableStateOf("")
    var orderNotes by mutableStateOf("")

    init {
        load()
        viewModelScope.launch { app.clinical.specialties().onSuccess { specialties = it } }
    }

    fun load() = viewModelScope.launch {
        val r = app.clinical.encounter(visitId)
        encounter = r.toLoadable()
        val pid = r.getOrNull()?.patient?.id ?: return@launch
        launch { profile = app.clinical.patient(pid).getOrNull() }
        launch { history = app.clinical.patientNotes(pid).getOrDefault(emptyList()) }
        launch { vitals = app.clinical.vitals(pid).getOrDefault(emptyList()) }
    }

    private fun reloadVitals() = viewModelScope.launch {
        encounter.value?.patient?.id?.let { vitals = app.clinical.vitals(it).getOrDefault(emptyList()) }
    }

    fun addDiagnosis(text: String) {
        val t = text.trim()
        if (t.isNotEmpty() && t !in diagnosis) diagnosis += t
        dxQuery = ""
    }

    fun saveNote() {
        val e = encounter.value ?: return
        if (complaint.isBlank() && diagnosis.isEmpty()) { say(UiText.Res(R.string.note_need_complaint)); return }
        act(UiText.Res(R.string.note_saved), {
            app.clinical.createNote(NewNote(
                visitId = visitId, chiefComplaint = complaint.trim().ifEmpty { null }, history = historyText.trim().ifEmpty { null },
                examination = exam.trim().ifEmpty { null }, diagnosis = diagnosis.toList(), plan = plan.trim().ifEmpty { null },
                specialty = e.visit.specialty
            ))
        }) {
            complaint = ""; historyText = ""; exam = ""; plan = ""; diagnosis.clear()
            load()
        }
    }

    fun saveVitals() {
        val filled = vitalValues.filterValues { it.isNotBlank() }
        if (filled.isEmpty()) { say(UiText.Res(R.string.vitals_need_one)); return }
        if (!vitalsValid(filled)) { say(UiText.Res(R.string.vitals_out_of_range)); return }
        val body = filled.mapValues { JsonPrimitive(it.value.toDouble()) } +
            (if (vitalNote.isNotBlank()) mapOf("note" to JsonPrimitive(vitalNote.trim())) else emptyMap())
        act(UiText.Res(R.string.vitals_saved), { app.clinical.recordVitals(visitId, body) }) {
            vitalValues.clear(); vitalNote = ""; reloadVitals()
        }
    }

    fun sendOrder() {
        val names = orderItems.split(',', '،', '\n').map { it.trim() }.filter { it.isNotEmpty() }
        if (names.isEmpty()) { say(UiText.Res(R.string.order_need_item)); return }
        act(UiText.Res(R.string.order_sent), {
            app.clinical.createOrder(NewOrder(visitId, orderType, names.map { OrderItem(name = it) }, orderPriority, orderNotes.trim().ifEmpty { null }))
        }) { orderItems = ""; orderNotes = ""; load() }
    }

    fun advance(o: ClinicalOrder) {
        val next = OrderFlow.nextOf(o.status) ?: return
        act(UiText.Res(R.string.order_updated), { app.clinical.setOrderStatus(o.id, next) }) { load() }
    }

    fun cancelOrder(o: ClinicalOrder, reason: String) =
        act(UiText.Res(R.string.order_cancelled_done), { app.clinical.setOrderStatus(o.id, "cancelled", reason) }) { load() }

    fun refer(toSpecialty: String?, external: String?, urgency: String, reason: String, done: () -> Unit) =
        act(UiText.Res(R.string.referral_sent), {
            app.clinical.refer(NewReferral(visitId, toSpecialty?.ifBlank { null }, external?.trim()?.ifEmpty { null }, urgency, reason))
        }) { done() }

    fun complete(done: () -> Unit) = act(UiText.Res(R.string.visit_completed), { app.clinical.completeVisit(visitId) }) { done() }
}

private enum class EncTab { Note, Vitals, Orders, Rx, History }

@Composable
fun EncounterScreen(visitId: Long, go: (String) -> Unit, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel(key = "enc-$visitId") { EncounterViewModel(it, visitId) }
    CollectMessages(vm)
    var tab by rememberSaveable { mutableStateOf(EncTab.Note) }
    var confirmComplete by rememberSaveable { mutableStateOf(false) }
    var referring by rememberSaveable { mutableStateOf(false) }
    val e = vm.encounter.value

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = {
            AppTopBar(e?.patient?.fullName ?: stringResource(R.string.encounter), onBack = back, subtitle = e?.visit?.visitNumber) {
                if (e != null) IconButton(onClick = { go(Routes.patient(e.patient.id)) }) { Icon(Icons.Outlined.FolderShared, stringResource(R.string.patient_file)) }
            }
        },
        bottomBar = {
            if (e != null && access.emrWrite) Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).imePadding(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedButton(onClick = { referring = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(8.dp)) {
                    Icon(Icons.Outlined.SwapHoriz, null); Spacer(Modifier.width(6.dp)); Text(stringResource(R.string.refer))
                }
                Button(onClick = { confirmComplete = true }, enabled = !vm.busy, modifier = Modifier.weight(1f), shape = RoundedCornerShape(8.dp)) {
                    Icon(Icons.Outlined.CheckCircle, null); Spacer(Modifier.width(6.dp)); Text(stringResource(R.string.complete_visit))
                }
            }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            LoadableContent(vm.encounter, onRetry = { vm.load() }) { enc ->
                val p = vm.profile
                PatientHeader(
                    enc.patient.fullName, enc.patient.mrn,
                    listOf(Fmt.age(enc.patient.dateOfBirth ?: p?.dateOfBirth), genderLabel(enc.patient.gender),
                        enc.patient.bloodType?.let { stringResource(R.string.blood_type_n, it) }.orEmpty()),
                    enc.patient.allergies
                ) {
                    Spacer(Modifier.height(6.dp))
                    ChipRow(stringResource(R.string.chronic), p?.chronicConditions.orEmpty(), Tone.Warning)
                    Spacer(Modifier.height(6.dp))
                    ChipRow(stringResource(R.string.current_meds), p?.currentMedications.orEmpty(), Tone.Neutral)
                    vm.vitals?.firstOrNull()?.let { v ->
                        Spacer(Modifier.height(6.dp))
                        Text("${stringResource(R.string.latest_vitals)}: ${vitalsLine(v.values)}", style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                    }
                }
                Spacer(Modifier.height(12.dp))
                val openOrders = enc.orders.count { OrderFlow.isOpen(it.status) }
                val tabs = buildList {
                    add(EncTab.Note to stringResource(R.string.tab_note))
                    add(EncTab.Vitals to stringResource(R.string.tab_vitals))
                    add(EncTab.Orders to if (openOrders > 0) stringResource(R.string.tab_orders_n, openOrders) else stringResource(R.string.tab_orders))
                    if (access.prescribe) add(EncTab.Rx to stringResource(R.string.tab_rx))
                    add(EncTab.History to stringResource(R.string.tab_history))
                }
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    Segmented(tabs, tab, { tab = it }, Modifier.width((tabs.size * 96).dp))
                }
                Spacer(Modifier.height(12.dp))
                when (tab) {
                    EncTab.Note -> NotePane(vm, enc, access.emrWrite)
                    EncTab.Vitals -> {
                        if (access.recordVitals) GlassCard {
                            Text(stringResource(R.string.record_vitals), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                            Spacer(Modifier.height(8.dp))
                            VitalsForm(vm.vitalValues)
                            Field(vm.vitalNote, { vm.vitalNote = it.take(500) }, stringResource(R.string.note_optional))
                            Spacer(Modifier.height(8.dp))
                            Button(onClick = vm::saveVitals, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.save_vitals)) }
                        }
                        Spacer(Modifier.height(12.dp))
                        vm.vitals?.let { VitalsHistory(it) }
                    }
                    EncTab.Orders -> OrdersPane(vm, enc, access.orders)
                    EncTab.Rx -> PrescriptionPane(enc.patient.id, enc.visit.id, null, access.prescribe)
                    EncTab.History -> HistoryPane(vm.history)
                }
            }
        }
    }

    if (confirmComplete) ConfirmDialog(
        stringResource(R.string.complete_visit), stringResource(R.string.complete_visit_confirm), stringResource(R.string.complete_visit),
        onDismiss = { confirmComplete = false }, onConfirm = { confirmComplete = false; vm.complete(back) }
    )
    if (referring) ReferralDialog(vm.specialties.filter { it != e?.visit?.specialty }, onDismiss = { referring = false }) { sp, ext, urg, reason ->
        vm.refer(sp, ext, urg, reason) { referring = false }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NotePane(vm: EncounterViewModel, enc: Encounter, canWrite: Boolean) {
    val english = Locale.getDefault().language == "en"
    if (canWrite) GlassCard {
        Field(vm.complaint, { vm.complaint = it }, stringResource(R.string.chief_complaint), minLines = 2)
        Field(vm.historyText, { vm.historyText = it }, stringResource(R.string.history_of_illness), minLines = 2)
        Field(vm.exam, { vm.exam = it }, stringResource(R.string.examination), minLines = 2)
        Spacer(Modifier.height(8.dp))
        Text(stringResource(R.string.diagnosis_icd), style = MaterialTheme.typography.labelLarge, color = Hc.colors.textSecondary)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            vm.diagnosis.forEach { d ->
                InputChip(selected = true, onClick = { vm.diagnosis.remove(d) }, label = { Text(d) },
                    trailingIcon = { Icon(Icons.Outlined.Close, stringResource(R.string.remove_n, d)) })
            }
        }
        Field(vm.dxQuery, { vm.dxQuery = it }, stringResource(R.string.diagnosis_search), placeholder = stringResource(R.string.diagnosis_search_hint))
        val hits = Icd10.search(vm.dxQuery)
        if (hits.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            hits.forEach { h -> FilterChip(selected = false, onClick = { vm.addDiagnosis(h.label(english)) }, label = { Text(h.label(english)) }) }
        } else if (vm.dxQuery.isNotBlank()) TextButton(onClick = { vm.addDiagnosis(vm.dxQuery) }) { Text(stringResource(R.string.add_as_typed, vm.dxQuery.trim())) }
        Field(vm.plan, { vm.plan = it }, stringResource(R.string.plan), minLines = 2)
        Spacer(Modifier.height(12.dp))
        Button(onClick = vm::saveNote, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.save_note)) }
    }
    if (enc.notes.isNotEmpty()) {
        SectionTitle(stringResource(R.string.visit_notes))
        enc.notes.forEach { NoteCard(it) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NoteCard(n: ClinicalNote) {
    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp) {
        Text(listOfNotNull(n.doctorName, n.specialty, Fmt.dateTime(n.createdAt)).joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary)
        n.chiefComplaint?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.chief_complaint), it) }
        n.history?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.history_of_illness), it) }
        n.examination?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.examination), it) }
        if (n.diagnosis.isNotEmpty()) FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) { n.diagnosis.forEach { StatusPill(it, Tone.Info) } }
        n.plan?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.plan), it) }
    }
}

@Composable
private fun Labeled(label: String, text: String) {
    Text("$label: $text", style = MaterialTheme.typography.bodyMedium.copy(textDirection = TextDirection.Content), color = Hc.colors.text, modifier = Modifier.padding(top = 4.dp))
}

@Composable
private fun OrdersPane(vm: EncounterViewModel, enc: Encounter, canOrder: Boolean) {
    var cancelling by rememberSaveable { mutableStateOf<Long?>(null) }
    if (canOrder) GlassCard {
        Segmented(listOf("lab" to stringResource(R.string.order_type_lab), "radiology" to stringResource(R.string.order_type_radiology), "procedure" to stringResource(R.string.order_type_procedure)), vm.orderType, { vm.orderType = it })
        Spacer(Modifier.height(8.dp))
        Segmented(listOf("normal" to stringResource(R.string.priority_normal), "urgent" to stringResource(R.string.priority_urgent), "stat" to stringResource(R.string.priority_stat)), vm.orderPriority, { vm.orderPriority = it })
        Field(vm.orderItems, { vm.orderItems = it }, stringResource(R.string.order_items), placeholder = stringResource(R.string.order_items_hint), minLines = 2)
        Field(vm.orderNotes, { vm.orderNotes = it }, stringResource(R.string.note_optional))
        Spacer(Modifier.height(8.dp))
        Button(onClick = vm::sendOrder, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.send_order)) }
    }
    SectionTitle(stringResource(R.string.visit_orders))
    if (enc.orders.isEmpty()) EmptyBox(stringResource(R.string.no_orders))
    val sep = listSep()
    enc.orders.forEach { o ->
        GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("${orderTypeLabel(o.orderType)} — ${o.items.mapNotNull { it.name ?: it.description }.joinToString(sep)}", style = MaterialTheme.typography.titleSmall, color = Hc.colors.text)
                    Text("${priorityLabel(o.priority)} · ${o.orderedByName.orEmpty()}", style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                }
                StatusPill(orderStatusLabel(o.status), orderStatusTone(o.status))
            }
            if (canOrder && OrderFlow.isOpen(o.status)) Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OrderFlow.nextOf(o.status)?.let { next -> OutlinedButton(onClick = { vm.advance(o) }, enabled = !vm.busy) { Text(orderStatusLabel(next)) } }
                TextButton(onClick = { cancelling = o.id }) { Text(stringResource(R.string.cancel_order)) }
            }
        }
    }
    cancelling?.let { id ->
        ReasonDialog(stringResource(R.string.cancel_order), stringResource(R.string.cancel_reason), stringResource(R.string.cancel_order),
            onDismiss = { cancelling = null }) { r -> enc.orders.firstOrNull { it.id == id }?.let { vm.cancelOrder(it, r) }; cancelling = null }
    }
}

@Composable
private fun HistoryPane(history: List<ClinicalNote>?) {
    when {
        history == null -> com.hospital.staff.ui.components.LoadingBox()
        history.isEmpty() -> EmptyBox(stringResource(R.string.no_history))
        else -> history.forEach { NoteCard(it) }
    }
}

@Composable
private fun ReferralDialog(specialties: List<String>, onDismiss: () -> Unit, onSend: (String?, String?, String, String) -> Unit) {
    var specialty by rememberSaveable { mutableStateOf(specialties.firstOrNull().orEmpty()) }
    var external by rememberSaveable { mutableStateOf("") }
    var urgency by rememberSaveable { mutableStateOf("routine") }
    var reason by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.refer_patient)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.refer_to_specialty), style = MaterialTheme.typography.labelLarge)
                @OptIn(ExperimentalLayoutApi::class)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    specialties.forEach { s -> FilterChip(selected = specialty == s && external.isBlank(), onClick = { specialty = s; external = "" }, label = { Text(s) }) }
                }
                Field(external, { external = it }, stringResource(R.string.refer_external))
                Spacer(Modifier.height(8.dp))
                Segmented(listOf("routine" to stringResource(R.string.urgency_routine), "urgent" to stringResource(R.string.urgency_urgent), "emergency" to stringResource(R.string.urgency_emergency)), urgency, { urgency = it })
                Field(reason, { reason = it }, stringResource(R.string.refer_reason), minLines = 3)
            }
        },
        confirmButton = {
            Button(onClick = { onSend(if (external.isBlank()) specialty else null, external, urgency, reason.trim()) }, enabled = reason.trim().length >= 3 && (specialty.isNotBlank() || external.isNotBlank())) {
                Text(stringResource(R.string.send))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}
