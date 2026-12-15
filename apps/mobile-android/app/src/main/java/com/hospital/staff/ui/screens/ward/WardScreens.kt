package com.hospital.staff.ui.screens.ward

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Bed
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.FolderShared
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.Admission
import com.hospital.staff.data.model.Bed
import com.hospital.staff.data.model.Handover
import com.hospital.staff.data.model.MarRequest
import com.hospital.staff.data.model.NewHandover
import com.hospital.staff.data.model.NewHandoverItem
import com.hospital.staff.data.model.NewNursingNote
import com.hospital.staff.data.model.NursingNote
import com.hospital.staff.data.model.Prescription
import com.hospital.staff.data.model.RxItem
import com.hospital.staff.domain.Doses
import com.hospital.staff.domain.Shift
import com.hospital.staff.domain.wristbandMatches
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.Field
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.LtrField
import com.hospital.staff.ui.components.PatientHeader
import com.hospital.staff.ui.components.ReasonDialog
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatTile
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.looseVitalsLine
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.screens.clinic.PrescriptionPane
import com.hospital.staff.ui.screens.clinic.rxDose
import com.hospital.staff.ui.screens.scan.ScannerDialog
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

// ---------------------------------------------------------------- Shared: free-form vitals (nursing, ER)

/** Inputs for the free-form vitals the ward and ER store ({"bp":"120/80","hr":"84",...}). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LooseVitalsInputs(values: SnapshotStateMap<String, String>, pulseKey: String = "hr") {
    val num = KeyboardOptions(keyboardType = KeyboardType.Decimal)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        LtrField(values["bp"].orEmpty(), { values["bp"] = it.filter { c -> c.isDigit() || c == '/' }.take(7) }, stringResource(R.string.bp_label),
            Modifier.width(140.dp), KeyboardOptions(keyboardType = KeyboardType.Phone), supportingText = "120/80")
        LtrField(values[pulseKey].orEmpty(), { values[pulseKey] = it.take(4) }, stringResource(R.string.pulse_label), Modifier.width(110.dp), num)
        LtrField(values["temp"].orEmpty(), { values["temp"] = it.take(4) }, stringResource(R.string.temp_label), Modifier.width(110.dp), num)
        LtrField(values["spo2"].orEmpty(), { values["spo2"] = it.take(3) }, "SpO₂ %", Modifier.width(110.dp), num)
        LtrField(values["rr"].orEmpty(), { values["rr"] = it.take(3) }, stringResource(R.string.rr_label), Modifier.width(110.dp), num)
    }
}

/** Checks the free-form vitals: blood pressure as sys/dia, the rest as plausible numbers. */
fun looseVitalsValid(v: Map<String, String>): Boolean = v.all { (k, raw) ->
    val t = raw.trim()
    if (t.isEmpty()) return@all true
    when (k) {
        "bp" -> t.split('/').mapNotNull { it.toIntOrNull() }.let { it.size == 2 && it[0] in 40..300 && it[1] in 20..200 && it[0] > it[1] }
        "hr", "pulse" -> t.toDoubleOrNull()?.let { it in 20.0..250.0 } == true
        "temp" -> t.toDoubleOrNull()?.let { it in 30.0..45.0 } == true
        "spo2" -> t.toDoubleOrNull()?.let { it in 40.0..100.0 } == true
        "rr" -> t.toDoubleOrNull()?.let { it in 4.0..80.0 } == true
        else -> true
    }
}

fun looseVitalsBody(v: Map<String, String>): Map<String, JsonElement> =
    v.filterValues { it.isNotBlank() }.mapValues { (k, t) -> if (k == "bp") JsonPrimitive(t.trim()) else JsonPrimitive(t.trim().toDouble()) }

// ---------------------------------------------------------------- Ward overview

class WardViewModel(app: AppContainer) : AppViewModel(app) {
    var beds by mutableStateOf<Loadable<List<Bed>>>(Loadable.Loading)
        private set
    var admissions by mutableStateOf<Loadable<List<Admission>>>(Loadable.Loading)
        private set

    init { load() }

    fun load() = viewModelScope.launch {
        beds = beds.refreshing(); admissions = admissions.refreshing()
        val b = async { app.clinical.beds() }
        val a = async { app.clinical.admissions() }
        beds = b.await().toLoadable()
        admissions = a.await().toLoadable()
    }

    fun setBedStatus(bed: Bed, status: String) =
        act(UiText.Res(R.string.bed_status_saved), { app.clinical.setBedStatus(bed.id, status) }) { load() }
}

private enum class WardTab { Patients, Beds }

@Composable
fun WardScreen(go: (String) -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel { WardViewModel(it) }
    CollectMessages(vm)
    var tab by rememberSaveable { mutableStateOf(WardTab.Patients) }
    var filter by rememberSaveable { mutableStateOf("") }
    var editing by remember { mutableStateOf<Bed?>(null) }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = {
            AppTopBar(stringResource(R.string.nav_ward)) {
                IconButton(onClick = { go(Routes.HANDOVER) }) { Icon(Icons.Outlined.SwapVert, stringResource(R.string.handover)) }
                IconButton(onClick = { vm.load() }) { Icon(Icons.Outlined.Refresh, stringResource(R.string.refresh)) }
            }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            vm.beds.value?.let { beds ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StatTile(stringResource(R.string.beds_occupied), "${beds.count { it.status == "occupied" }}/${beds.size}", Icons.Outlined.Bed, Modifier.weight(1f))
                    StatTile(stringResource(R.string.beds_available), beds.count { it.status == "available" }.toString(), Icons.Outlined.CheckCircle, Modifier.weight(1f), Tone.Success)
                }
                Spacer(Modifier.height(12.dp))
            }
            Segmented(listOf(WardTab.Patients to stringResource(R.string.inpatients), WardTab.Beds to stringResource(R.string.beds)), tab, { tab = it })
            Spacer(Modifier.height(12.dp))
            Field(filter, { filter = it }, stringResource(R.string.filter_ward_hint))
            Spacer(Modifier.height(8.dp))
            val f = filter.trim()
            when (tab) {
                WardTab.Patients -> LoadableContent(vm.admissions, { vm.load() }) { list ->
                    val shown = list.filter { f.isEmpty() || it.patientName.contains(f, true) || it.mrn.contains(f, true) || it.bedCode.orEmpty().contains(f, true) || it.ward.orEmpty().contains(f, true) }
                    if (shown.isEmpty()) EmptyBox(stringResource(R.string.no_inpatients))
                    shown.groupBy { it.ward ?: "" }.forEach { (ward, rows) ->
                        SectionTitle(ward.ifBlank { stringResource(R.string.ward_unknown) })
                        GlassCard(contentPadding = 8.dp) {
                            rows.forEach { a -> AdmissionRow(a) { go(Routes.admission(a.id)) } }
                        }
                    }
                }
                WardTab.Beds -> LoadableContent(vm.beds, { vm.load() }) { list ->
                    val shown = list.filter { f.isEmpty() || it.code.contains(f, true) || it.ward.orEmpty().contains(f, true) || it.patientName.orEmpty().contains(f, true) }
                    shown.groupBy { it.ward ?: "" }.forEach { (ward, rows) ->
                        SectionTitle("${ward.ifBlank { stringResource(R.string.ward_unknown) }} · ${rows.count { it.status == "occupied" }}/${rows.size}")
                        BedGrid(rows) { bed ->
                            when {
                                bed.currentAdmissionId != null -> go(Routes.admission(bed.currentAdmissionId))
                                access.bedManage -> editing = bed
                            }
                        }
                    }
                }
            }
        }
    }
    editing?.let { bed -> BedStatusDialog(bed, onDismiss = { editing = null }) { vm.setBedStatus(bed, it); editing = null } }
}

@Composable
private fun AdmissionRow(a: Admission, onClick: () -> Unit) {
    ListRow(
        title = a.patientName,
        subtitle = listOfNotNull(a.bedCode, a.mrn, a.diagnosis, a.doctorName, stringResource(R.string.since_n, Fmt.ago(a.admittedAt))).joinToString(" · "),
        leading = { StatusPill(a.bedCode ?: "—", Tone.Info) },
        trailing = if (a.allergies.isNotEmpty()) ({ StatusPill(stringResource(R.string.allergic), Tone.Danger) }) else null,
        onClick = onClick
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BedGrid(beds: List<Bed>, onClick: (Bed) -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        beds.forEach { b ->
            GlassCard(Modifier.width(160.dp), onClick = { onClick(b) }, contentPadding = 10.dp, highlight = if (b.status == "occupied") Hc.colors.accent.copy(alpha = 0.5f) else null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(b.code, style = MaterialTheme.typography.titleSmall, color = Hc.colors.text, modifier = Modifier.weight(1f))
                    StatusPill(bedStatusLabel(b.status), bedStatusTone(b.status))
                }
                Text(b.patientName ?: listOfNotNull(b.room, b.unitType).joinToString(" · ").ifBlank { "—" }, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, maxLines = 1)
            }
        }
    }
}

@Composable
fun bedStatusLabel(s: String) = stringResource(
    when (s) {
        "available" -> R.string.bed_available
        "occupied" -> R.string.bed_occupied
        "reserved" -> R.string.bed_reserved
        "maintenance" -> R.string.bed_maintenance
        "cleaning" -> R.string.bed_cleaning
        else -> R.string.unknown
    }
)

fun bedStatusTone(s: String) = when (s) {
    "available" -> Tone.Success
    "occupied" -> Tone.Info
    "cleaning", "reserved" -> Tone.Warning
    "maintenance" -> Tone.Danger
    else -> Tone.Neutral
}

@Composable
private fun BedStatusDialog(bed: Bed, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    // "occupied" is set by admitting a patient, never by hand.
    val options = listOf("available", "cleaning", "reserved", "maintenance").filter { it != bed.status }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.bed_n, bed.code)) },
        text = {
            Column {
                Text(stringResource(R.string.bed_current_n, bedStatusLabel(bed.status)), color = Hc.colors.textSecondary)
                Spacer(Modifier.height(8.dp))
                options.forEach { s -> TextButton(onClick = { onPick(s) }, modifier = Modifier.fillMaxWidth()) { Text(bedStatusLabel(s)) } }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}

// ---------------------------------------------------------------- Admission

class AdmissionViewModel(app: AppContainer, val admissionId: Long) : AppViewModel(app) {
    var admission by mutableStateOf<Loadable<Admission>>(Loadable.Loading)
        private set
    var mar by mutableStateOf<Loadable<List<Prescription>>>(Loadable.Loading)
        private set
    var notes by mutableStateOf<Loadable<List<NursingNote>>>(Loadable.Loading)
        private set

    val noteVitals = mutableStateMapOf<String, String>()
    var noteText by mutableStateOf("")

    init { load() }

    fun load() = viewModelScope.launch {
        val a = app.clinical.admission(admissionId)
        admission = a.toLoadable()
        val pid = a.getOrNull()?.patientId ?: return@launch
        launch { mar = app.clinical.mar(pid).map { list -> list.filter { it.admissionId == null || it.admissionId == admissionId } }.toLoadable() }
        launch { notes = app.clinical.nursingNotes(admissionId).toLoadable() }
    }

    private fun reloadMar() = viewModelScope.launch {
        admission.value?.patientId?.let { pid -> mar = app.clinical.mar(pid).map { l -> l.filter { it.admissionId == null || it.admissionId == admissionId } }.toLoadable() }
    }

    fun administer(item: RxItem, status: String, wristband: String?, drug: String?, note: String, done: () -> Unit) =
        act(UiText.Res(if (status == "given") R.string.dose_given else R.string.dose_recorded), {
            app.clinical.administer(MarRequest(item.id, status, wristband, drug, note.trim().ifEmpty { null }, rxDoseText(item)))
        }) { done(); reloadMar() }

    fun addNote() {
        if (noteText.isBlank()) { say(UiText.Res(R.string.note_required)); return }
        if (!looseVitalsValid(noteVitals)) { say(UiText.Res(R.string.vitals_out_of_range)); return }
        act(UiText.Res(R.string.note_saved), { app.clinical.addNursingNote(admissionId, NewNursingNote(noteText.trim(), looseVitalsBody(noteVitals))) }) {
            noteText = ""; noteVitals.clear()
            notes = app.clinical.nursingNotes(admissionId).toLoadable()
        }
    }

    fun discharge(reason: String, type: String, done: () -> Unit) =
        act(null, { app.clinical.discharge(admissionId, reason, type) }) { r ->
            say(r.billingWarning?.let { UiText.Raw(it) } ?: UiText.Res(if (type == "transfer") R.string.transferred else R.string.discharged))
            done()
        }
}

private fun rxDoseText(i: RxItem) = listOfNotNull(i.strengthMg?.let { "$it mg" }, i.doseText).joinToString(" ").ifBlank { null }

private enum class AdmTab { Mar, Nursing, Rx }

@Composable
fun AdmissionScreen(admissionId: Long, go: (String) -> Unit, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel(key = "adm-$admissionId") { AdmissionViewModel(it, admissionId) }
    CollectMessages(vm)
    var tab by rememberSaveable { mutableStateOf(if (access.administer) AdmTab.Mar else if (access.nursingRead) AdmTab.Nursing else AdmTab.Rx) }
    var discharging by rememberSaveable { mutableStateOf(false) }
    val a = vm.admission.value

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = {
            AppTopBar(a?.patientName ?: stringResource(R.string.admission), onBack = back, subtitle = a?.let { listOfNotNull(it.ward, it.bedCode).joinToString(" · ") }) {
                if (a != null) IconButton(onClick = { go(Routes.patient(a.patientId)) }) { Icon(Icons.Outlined.FolderShared, stringResource(R.string.patient_file)) }
            }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            LoadableContent(vm.admission, { vm.load() }) { adm ->
                PatientHeader(adm.patientName, adm.mrn, listOfNotNull(adm.bedCode, adm.doctorName, stringResource(R.string.since_n, Fmt.date(adm.admittedAt))), adm.allergies) {
                    adm.diagnosis?.takeIf { it.isNotBlank() }?.let {
                        Spacer(Modifier.height(6.dp))
                        Text("${stringResource(R.string.diagnosis)}: $it", style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text)
                    }
                    if (adm.status != "admitted") {
                        Spacer(Modifier.height(6.dp))
                        StatusPill(stringResource(R.string.discharged_on_n, Fmt.dateTime(adm.dischargedAt)), Tone.Neutral)
                    }
                    if (access.discharge && adm.status == "admitted") {
                        Spacer(Modifier.height(10.dp))
                        OutlinedButton(onClick = { discharging = true }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.discharge)) }
                    }
                }
                Spacer(Modifier.height(12.dp))
                val tabs = buildList {
                    if (access.rxRead) add(AdmTab.Mar to stringResource(R.string.tab_mar))
                    if (access.nursingRead) add(AdmTab.Nursing to stringResource(R.string.tab_nursing))
                    if (access.prescribe) add(AdmTab.Rx to stringResource(R.string.tab_rx))
                }
                if (tabs.size > 1) Segmented(tabs, tab, { tab = it })
                Spacer(Modifier.height(12.dp))
                when (tab) {
                    AdmTab.Mar -> MarPane(vm, adm, access.administer && adm.status == "admitted")
                    AdmTab.Nursing -> NursingPane(vm, access.nursingWrite && adm.status == "admitted")
                    AdmTab.Rx -> PrescriptionPane(adm.patientId, null, adm.id, access.prescribe && adm.status == "admitted")
                }
            }
        }
    }
    if (discharging) DischargeDialog(onDismiss = { discharging = false }) { reason, type -> vm.discharge(reason, type) { discharging = false; vm.load() } }
}

@Composable
private fun MarPane(vm: AdmissionViewModel, adm: Admission, canGive: Boolean) {
    var acting by remember { mutableStateOf<Pair<RxItem, String>?>(null) }
    LoadableContent(vm.mar, { vm.load() }) { list ->
        val items = list.flatMap { rx -> rx.items.map { rx to it } }
        if (items.isEmpty()) { EmptyBox(stringResource(R.string.no_active_meds)); return@LoadableContent }
        items.forEach { (rx, item) ->
            val lastGiven = item.administrations.filter { it.status == "given" }.maxByOrNull { it.givenAt }
            val due = Doses.isDue(item.timesPerDay, Fmt.parse(lastGiven?.givenAt))
            GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, highlight = if (due) Hc.colors.warning else null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(item.drugName, style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                        Text(rxDose(item), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                    }
                    StatusPill(stringResource(if (due) R.string.dose_due else R.string.dose_not_due), if (due) Tone.Warning else Tone.Success)
                }
                item.instructions?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Hc.colors.text, modifier = Modifier.padding(top = 4.dp)) }
                Text(stringResource(R.string.rx_by_n, rx.rxNumber, rx.prescriberName.orEmpty()), style = MaterialTheme.typography.labelSmall, color = Hc.colors.textSecondary, modifier = Modifier.padding(top = 4.dp))
                item.administrations.take(4).forEach { g ->
                    Text(
                        "${Fmt.time(g.givenAt)} · ${marStatusLabel(g.status)} · ${g.givenBy.orEmpty()}" +
                            (if (g.patientScanned && g.drugScanned) " · ${stringResource(R.string.scanned)}" else "") +
                            (g.note?.let { " · $it" } ?: ""),
                        style = MaterialTheme.typography.bodySmall, color = if (g.status == "given") Hc.colors.success else Hc.colors.warning
                    )
                }
                if (canGive) Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { acting = item to "given" }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.give_dose)) }
                    OutlinedButton(onClick = { acting = item to "held" }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.hold_dose)) }
                    TextButton(onClick = { acting = item to "refused" }) { Text(stringResource(R.string.refused_dose)) }
                }
            }
        }
    }
    acting?.let { (item, status) ->
        if (status == "given") GiveDoseDialog(item, adm, vm, onDismiss = { acting = null })
        else ReasonDialog(
            stringResource(if (status == "held") R.string.hold_dose else R.string.refused_dose), stringResource(R.string.reason), stringResource(R.string.save),
            onDismiss = { acting = null }
        ) { r -> vm.administer(item, status, null, null, r) { acting = null } }
    }
}

@Composable
fun marStatusLabel(s: String) = stringResource(
    when (s) { "given" -> R.string.mar_given; "held" -> R.string.mar_held; "refused" -> R.string.mar_refused; else -> R.string.unknown }
)

/**
 * The five rights at the bedside: scan the wristband (checked here and on the server), scan the drug
 * (checked on the server against the dispensed item), or write why the dose is given without scanning.
 */
@Composable
private fun GiveDoseDialog(item: RxItem, adm: Admission, vm: AdmissionViewModel, onDismiss: () -> Unit) {
    var wristband by rememberSaveable { mutableStateOf<String?>(null) }
    var drug by rememberSaveable { mutableStateOf<String?>(null) }
    var note by rememberSaveable { mutableStateOf("") }
    var scanning by rememberSaveable { mutableStateOf<String?>(null) }
    val wrongPatient = wristband != null && !wristbandMatches(wristband!!, adm.mrn, adm.patientId)
    val bothScanned = wristband != null && drug != null && !wrongPatient
    val ok = !wrongPatient && (bothScanned || note.trim().length >= 3)

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.give_n, item.drugName)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("${adm.patientName} · ${adm.mrn}", style = MaterialTheme.typography.titleSmall, color = Hc.colors.text)
                Text(rxDose(item), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                if (adm.allergies.isNotEmpty()) Text(stringResource(R.string.allergies) + ": " + adm.allergies.joinToString(", "), color = Hc.colors.danger, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(12.dp))
                ScanStep(stringResource(R.string.scan_wristband), wristband, bad = wrongPatient) { scanning = "patient" }
                if (wrongPatient) Text(stringResource(R.string.wrong_patient), color = Hc.colors.danger, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
                ScanStep(stringResource(R.string.scan_drug), drug, bad = false) { scanning = "drug" }
                Spacer(Modifier.height(8.dp))
                Field(note, { note = it.take(300) }, stringResource(if (bothScanned) R.string.note_optional else R.string.why_no_scan), minLines = 2)
            }
        },
        confirmButton = {
            Button(onClick = { vm.administer(item, "given", wristband, drug, note, onDismiss) }, enabled = ok && !vm.busy) { Text(stringResource(R.string.confirm_given)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
    scanning?.let { what ->
        ScannerDialog(
            stringResource(if (what == "patient") R.string.scan_wristband else R.string.scan_drug),
            onResult = { code -> if (what == "patient") wristband = code else drug = code; scanning = null },
            onDismiss = { scanning = null }
        )
    }
}

@Composable
private fun ScanStep(label: String, value: String?, bad: Boolean, onScan: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelLarge, color = Hc.colors.text)
            Text(value ?: stringResource(R.string.not_scanned), style = MaterialTheme.typography.bodySmall,
                color = when { bad -> Hc.colors.danger; value != null -> Hc.colors.success; else -> Hc.colors.textSecondary })
        }
        OutlinedButton(onClick = onScan, shape = RoundedCornerShape(8.dp)) {
            Icon(Icons.Outlined.QrCodeScanner, null); Spacer(Modifier.width(6.dp)); Text(stringResource(R.string.scan))
        }
    }
}

@Composable
private fun NursingPane(vm: AdmissionViewModel, canWrite: Boolean) {
    if (canWrite) GlassCard {
        Text(stringResource(R.string.new_nursing_note), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
        Spacer(Modifier.height(8.dp))
        LooseVitalsInputs(vm.noteVitals)
        Field(vm.noteText, { vm.noteText = it.take(4000) }, stringResource(R.string.note), minLines = 3)
        Spacer(Modifier.height(8.dp))
        Button(onClick = vm::addNote, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.save_note)) }
    }
    SectionTitle(stringResource(R.string.nursing_notes))
    LoadableContent(vm.notes, { vm.load() }) { list ->
        if (list.isEmpty()) EmptyBox(stringResource(R.string.no_nursing_notes))
        list.forEach { n ->
            GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp) {
                Text(listOfNotNull(n.nurseName, Fmt.dateTime(n.createdAt)).joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary)
                looseVitalsLine(n.vitals).takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Hc.colors.accent) }
                Text(n.note, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.padding(top = 4.dp))
            }
        }
    }
}

@Composable
private fun DischargeDialog(onDismiss: () -> Unit, onConfirm: (String, String) -> Unit) {
    var type by rememberSaveable { mutableStateOf("discharge") }
    var reason by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.discharge)) },
        text = {
            Column {
                Segmented(listOf("discharge" to stringResource(R.string.discharge_home), "transfer" to stringResource(R.string.transfer)), type, { type = it })
                Spacer(Modifier.height(8.dp))
                Field(reason, { reason = it.take(500) }, stringResource(R.string.discharge_summary), minLines = 3)
                Text(stringResource(R.string.discharge_billing_note), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }
        },
        confirmButton = {
            Button(onClick = { onConfirm(reason.trim(), type) }, enabled = reason.trim().length >= 3,
                colors = ButtonDefaults.buttonColors(containerColor = Hc.colors.danger)) { Text(stringResource(R.string.confirm)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}

// ---------------------------------------------------------------- Handover

class HandoverViewModel(app: AppContainer) : AppViewModel(app) {
    var handovers by mutableStateOf<Loadable<List<Handover>>>(Loadable.Loading)
        private set
    var admissions by mutableStateOf<List<Admission>>(emptyList())
        private set

    var shift by mutableStateOf(Shift.at().key)
    var summary by mutableStateOf("")
    val watch = mutableStateMapOf<Long, Boolean>()
    val notes = mutableStateMapOf<Long, String>()

    init { load() }

    fun load() = viewModelScope.launch {
        handovers = handovers.refreshing()
        launch { admissions = app.clinical.admissions().getOrDefault(emptyList()) }
        handovers = app.clinical.handovers().toLoadable()
    }

    fun send(done: () -> Unit) {
        val items = admissions.map { NewHandoverItem(it.id, if (watch[it.id] == true) "watch" else "stable", notes[it.id].orEmpty().trim()) }
        act(UiText.Res(R.string.handover_sent), { app.clinical.createHandover(NewHandover(shift, summary.trim().ifEmpty { null }, items)) }) {
            summary = ""; watch.clear(); notes.clear(); done(); load()
        }
    }

    fun acknowledge(h: Handover) = act(UiText.Res(R.string.handover_received), { app.clinical.acknowledgeHandover(h.id) }) { load() }
}

@Composable
fun shiftLabel(key: String) = stringResource(
    when (key) { "day" -> R.string.shift_day; "evening" -> R.string.shift_evening; "night" -> R.string.shift_night; else -> R.string.unknown }
)

@Composable
fun HandoverScreen(back: () -> Unit) {
    val access = LocalAccess.current
    val me = access.user.id
    val vm = appViewModel { HandoverViewModel(it) }
    CollectMessages(vm)
    var writing by rememberSaveable { mutableStateOf(false) }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.handover), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            if (access.nursingWrite) {
                if (!writing) Button(onClick = { writing = true }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.write_handover)) }
                else HandoverForm(vm) { writing = false }
                Spacer(Modifier.height(12.dp))
            }
            LoadableContent(vm.handovers, { vm.load() }) { list ->
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_handovers))
                list.sortedBy { it.acknowledgedAt != null || it.createdBy == me }.forEach { h ->
                    val pending = h.acknowledgedAt == null && h.createdBy != me
                    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, highlight = if (pending) Hc.colors.accent else null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("${shiftLabel(h.shift)} · ${h.createdByName.orEmpty()}", style = MaterialTheme.typography.titleSmall, color = Hc.colors.text)
                                Text(listOfNotNull(h.unit, Fmt.dateTime(h.createdAt)).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                            }
                            if (h.acknowledgedAt != null) StatusPill(stringResource(R.string.received_by_n, h.acknowledgedByName.orEmpty()), Tone.Success)
                        }
                        h.summary?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.padding(top = 6.dp)) }
                        h.items.forEach { i ->
                            Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.Top) {
                                StatusPill(stringResource(if (i.status == "watch") R.string.status_watch else R.string.status_stable), if (i.status == "watch") Tone.Warning else Tone.Success)
                                Spacer(Modifier.width(8.dp))
                                Text(listOfNotNull(i.bed, i.patientName).joinToString(" · ") + (if (i.note.isNotBlank()) " — ${i.note}" else ""),
                                    style = MaterialTheme.typography.bodySmall, color = Hc.colors.text)
                            }
                        }
                        if (pending && access.nursingWrite) Button(onClick = { vm.acknowledge(h) }, enabled = !vm.busy, modifier = Modifier.padding(top = 8.dp), shape = RoundedCornerShape(8.dp)) {
                            Text(stringResource(R.string.acknowledge))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HandoverForm(vm: HandoverViewModel, close: () -> Unit) {
    GlassCard {
        Text(stringResource(R.string.write_handover), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
        Spacer(Modifier.height(8.dp))
        Segmented(Shift.entries.map { it.key to shiftLabel(it.key) }, vm.shift, { vm.shift = it })
        Field(vm.summary, { vm.summary = it.take(2000) }, stringResource(R.string.handover_summary), minLines = 2)
        Spacer(Modifier.height(8.dp))
        vm.admissions.forEach { a ->
            Column(Modifier.padding(vertical = 6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${a.bedCode ?: "—"} · ${a.patientName}", style = MaterialTheme.typography.titleSmall, color = Hc.colors.text, modifier = Modifier.weight(1f))
                    FilterChip(selected = vm.watch[a.id] == true, onClick = { vm.watch[a.id] = vm.watch[a.id] != true }, label = { Text(stringResource(R.string.status_watch)) })
                }
                Field(vm.notes[a.id].orEmpty(), { vm.notes[a.id] = it.take(1000) }, stringResource(R.string.note_optional))
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { vm.send(close) }, enabled = !vm.busy, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.send)) }
            TextButton(onClick = close) { Text(stringResource(R.string.cancel)) }
        }
    }
}
