package com.hospital.staff.ui.screens.patients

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import com.hospital.staff.data.model.LabResult
import com.hospital.staff.data.model.PatientHit
import com.hospital.staff.data.model.PatientTimeline
import com.hospital.staff.data.model.RadiologyReport
import com.hospital.staff.data.model.TimelineEvent
import com.hospital.staff.data.model.VitalRow
import com.hospital.staff.data.net.ApiException
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.Avatar
import com.hospital.staff.ui.components.ChipRow
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.ErrorBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.KeyValue
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.LoadingBox
import com.hospital.staff.ui.components.MessageBox
import com.hospital.staff.ui.components.PatientHeader
import com.hospital.staff.ui.components.ReasonDialog
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.VitalsHistory
import com.hospital.staff.ui.components.genderLabel
import com.hospital.staff.ui.components.labFlagLabel
import com.hospital.staff.ui.components.labFlagTone
import com.hospital.staff.ui.components.looseVitalsLine
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.screens.clinic.NoteCard
import com.hospital.staff.ui.screens.clinic.PrescriptionPane
import com.hospital.staff.ui.screens.scan.ScannerDialog
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// ---------------------------------------------------------------- Search

class PatientSearchViewModel(app: AppContainer) : AppViewModel(app) {
    var query by mutableStateOf("")
        private set
    var results by mutableStateOf<Loadable<List<PatientHit>>?>(null)
        private set
    private var job: Job? = null

    fun onQuery(q: String) {
        query = q
        job?.cancel()
        if (q.trim().length < 2) { results = null; return }
        job = viewModelScope.launch {
            delay(350)
            results = Loadable.Loading
            results = app.clinical.findPatients(q).toLoadable()
        }
    }

    fun retry() = onQuery(query)

    fun openScanned(code: String, open: (Long) -> Unit) = viewModelScope.launch {
        app.clinical.findPatients(code).fold(
            onSuccess = { list ->
                val hit = list.firstOrNull { it.mrn.equals(code.trim(), true) } ?: list.singleOrNull()
                if (hit != null) open(hit.id) else { query = code; results = Loadable.Ready(list); if (list.isEmpty()) say(UiText.Res(R.string.scan_no_patient, listOf(code))) }
            },
            onFailure = { say(UiText.Res(R.string.error_network)) }
        )
    }
}

@Composable
fun PatientSearchScreen(go: (String) -> Unit) {
    val vm = appViewModel { PatientSearchViewModel(it) }
    CollectMessages(vm)
    var scanning by rememberSaveable { mutableStateOf(false) }
    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.nav_patients)) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().padding(horizontal = 16.dp)) {
            OutlinedTextField(
                value = vm.query, onValueChange = vm::onQuery, singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text(stringResource(R.string.patient_search_hint)) },
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                trailingIcon = { IconButton(onClick = { scanning = true }) { Icon(Icons.Outlined.QrCodeScanner, stringResource(R.string.scan_wristband)) } },
                textStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Content),
                shape = RoundedCornerShape(8.dp)
            )
            Spacer(Modifier.height(12.dp))
            when (val r = vm.results) {
                null -> MessageBox(Icons.Outlined.Search, stringResource(R.string.patient_search_title), stringResource(R.string.patient_search_body))
                Loadable.Loading -> LoadingBox()
                is Loadable.Failed -> ErrorBox(r.error, vm::retry)
                is Loadable.Ready -> if (r.data.isEmpty()) EmptyBox(stringResource(R.string.no_patients_found)) else LazyColumn {
                    items(r.data, key = { it.id }) { p -> PatientRow(p) { go(Routes.patient(p.id)) } }
                }
            }
        }
    }
    if (scanning) ScannerDialog(stringResource(R.string.scan_wristband), onResult = { scanning = false; vm.openScanned(it) { id -> go(Routes.patient(id)) } }, onDismiss = { scanning = false })
}

@Composable
private fun PatientRow(p: PatientHit, onClick: () -> Unit) {
    GlassCard(Modifier.padding(bottom = 8.dp), onClick = onClick, contentPadding = 12.dp) {
        ListRow(
            title = p.fullName,
            subtitle = listOfNotNull(p.mrn, genderLabel(p.gender).ifBlank { null }, p.bloodType, p.phone).joinToString(" · "),
            leading = { Avatar(p.fullName, size = 40.dp) },
            trailing = if (p.allergies.isNotEmpty()) ({ StatusPill(stringResource(R.string.allergic), Tone.Danger) }) else null
        )
    }
}

// ---------------------------------------------------------------- Patient file

enum class FileTab { Timeline, Notes, Vitals, Labs, Imaging, Meds }

class PatientFileViewModel(app: AppContainer, val patientId: Long) : AppViewModel(app) {
    var timeline by mutableStateOf<Loadable<PatientTimeline>>(Loadable.Loading)
        private set
    var notes by mutableStateOf<Loadable<List<ClinicalNote>>?>(null)
        private set
    var vitals by mutableStateOf<Loadable<List<VitalRow>>?>(null)
        private set
    var labs by mutableStateOf<Loadable<List<LabResult>>?>(null)
        private set
    var imaging by mutableStateOf<Loadable<List<RadiologyReport>>?>(null)
        private set

    init { load() }

    fun load() = viewModelScope.launch { timeline = app.clinical.timeline(patientId).toLoadable() }

    fun open(tab: FileTab, force: Boolean = false) = viewModelScope.launch {
        when (tab) {
            FileTab.Notes -> if (force || notes !is Loadable.Ready) { notes = Loadable.Loading; notes = app.clinical.patientNotes(patientId).toLoadable() }
            FileTab.Vitals -> if (force || vitals !is Loadable.Ready) { vitals = Loadable.Loading; vitals = app.clinical.vitals(patientId).toLoadable() }
            FileTab.Labs -> if (force || labs !is Loadable.Ready) { labs = Loadable.Loading; labs = app.clinical.labResults(patientId).toLoadable() }
            FileTab.Imaging -> if (force || imaging !is Loadable.Ready) { imaging = Loadable.Loading; imaging = app.clinical.radiology(patientId).toLoadable() }
            else -> Unit
        }
    }

    /** Emergency access to a file outside the doctor's care assignment; the server audits it. */
    fun breakGlass(reason: String, tab: FileTab) =
        act(UiText.Res(R.string.break_glass_opened), { app.clinical.breakGlass(patientId, reason) }) { load(); open(tab, force = true) }
}

/** The server says "no care relationship" with a plain 403; that is the case break-glass is for. */
private fun Loadable<*>?.isNoAccess() = this is Loadable.Failed && (error as? ApiException.Server)?.let { it.status == 403 && it.code == "FORBIDDEN" } == true

@Composable
fun PatientFileScreen(patientId: Long, go: (String) -> Unit, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel(key = "patient-$patientId") { PatientFileViewModel(it, patientId) }
    CollectMessages(vm)
    var tab by rememberSaveable { mutableStateOf(FileTab.Timeline) }
    var askReason by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(tab) { vm.open(tab) }
    val t = vm.timeline.value

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(t?.patient?.fullName ?: stringResource(R.string.patient_file), onBack = back, subtitle = t?.patient?.mrn) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            when (val s = vm.timeline) {
                Loadable.Loading -> LoadingBox()
                is Loadable.Failed -> ErrorBox(s.error, { vm.load() })
                is Loadable.Ready -> FileHeader(s.data)
            }
            Spacer(Modifier.height(12.dp))
            val tabs = buildList {
                add(FileTab.Timeline to stringResource(R.string.tab_timeline))
                if (access.emrRead) {
                    add(FileTab.Notes to stringResource(R.string.tab_notes))
                    add(FileTab.Vitals to stringResource(R.string.tab_vitals))
                    add(FileTab.Labs to stringResource(R.string.tab_labs))
                    add(FileTab.Imaging to stringResource(R.string.tab_imaging))
                }
                if (access.rxRead) add(FileTab.Meds to stringResource(R.string.tab_meds))
            }
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                Segmented(tabs, tab, { tab = it }, Modifier.width((tabs.size * 88).dp))
            }
            Spacer(Modifier.height(12.dp))
            val state: Loadable<*>? = when (tab) {
                FileTab.Notes -> vm.notes
                FileTab.Vitals -> vm.vitals
                FileTab.Labs -> vm.labs
                FileTab.Imaging -> vm.imaging
                else -> null
            }
            if (state.isNoAccess() && access.emrRead) {
                MessageBox(Icons.Outlined.Lock, stringResource(R.string.no_care_relation), stringResource(R.string.break_glass_body)) {
                    Button(onClick = { askReason = true }, shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.break_glass)) }
                }
            } else when (tab) {
                FileTab.Timeline -> t?.let { Timeline(it.events, go) }
                FileTab.Notes -> Section(vm.notes, { vm.open(tab, true) }) { list ->
                    if (list.isEmpty()) EmptyBox(stringResource(R.string.no_history)) else list.forEach { NoteCard(it) }
                }
                FileTab.Vitals -> Section(vm.vitals, { vm.open(tab, true) }) { VitalsHistory(it) }
                FileTab.Labs -> Section(vm.labs, { vm.open(tab, true) }) { list ->
                    if (list.isEmpty()) EmptyBox(stringResource(R.string.no_labs)) else list.forEach { LabCard(it) }
                }
                FileTab.Imaging -> Section(vm.imaging, { vm.open(tab, true) }) { list ->
                    if (list.isEmpty()) EmptyBox(stringResource(R.string.no_imaging)) else list.forEach { ImagingCard(it) }
                }
                FileTab.Meds -> PrescriptionPane(patientId, null, null, canWrite = false)
            }
        }
    }
    if (askReason) ReasonDialog(
        stringResource(R.string.break_glass), stringResource(R.string.break_glass_reason), stringResource(R.string.break_glass), minLength = 10,
        onDismiss = { askReason = false }
    ) { askReason = false; vm.breakGlass(it, tab) }
}

@Composable
private fun <T> Section(state: Loadable<T>?, retry: () -> Unit, content: @Composable (T) -> Unit) {
    when (state) {
        null, Loadable.Loading -> LoadingBox()
        is Loadable.Failed -> ErrorBox(state.error, retry)
        is Loadable.Ready -> content(state.data)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FileHeader(t: PatientTimeline) {
    val p = t.patient
    PatientHeader(
        p.fullName, p.mrn,
        listOf(p.age?.label ?: Fmt.age(p.dateOfBirth), genderLabel(p.gender), p.bloodType?.let { stringResource(R.string.blood_type_n, it) }.orEmpty()),
        p.allergies
    ) {
        Spacer(Modifier.height(6.dp))
        ChipRow(stringResource(R.string.chronic), p.chronicConditions, Tone.Warning)
        Spacer(Modifier.height(6.dp))
        ChipRow(stringResource(R.string.current_meds), p.currentMedications, Tone.Neutral)
        val h = t.header
        Spacer(Modifier.height(8.dp))
        h.admission?.let { a ->
            KeyValue(stringResource(R.string.admitted_now), listOfNotNull(a.ward, a.room, a.bed).joinToString(" · ") + " — " + Fmt.date(a.since))
        }
        h.lastVisitAt?.let { KeyValue(stringResource(R.string.last_visit), Fmt.dateTime(it)) }
        h.nextAppointment?.let { KeyValue(stringResource(R.string.next_appointment), listOfNotNull(Fmt.dateTime(it.at), it.specialty, it.doctor).joinToString(" · ")) }
        h.vitals?.let { v -> looseVitalsLine(v.values).takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.latest_vitals), it) } }
        p.phone?.let { KeyValue(stringResource(R.string.phone), it) }
        p.emergencyContact?.takeIf { !it.name.isNullOrBlank() }?.let { c -> KeyValue(stringResource(R.string.emergency_contact), listOfNotNull(c.name, c.relation, c.phone).joinToString(" · ")) }
        if (h.criticalResults > 0) {
            Spacer(Modifier.height(6.dp))
            StatusPill(stringResource(R.string.critical_results_n, h.criticalResults), Tone.Danger)
        }
        if (h.diagnoses.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            ChipRow(stringResource(R.string.diagnoses), h.diagnoses, Tone.Info)
        }
    }
}

@Composable
private fun Timeline(events: List<TimelineEvent>, go: (String) -> Unit) {
    if (events.isEmpty()) { EmptyBox(stringResource(R.string.no_events)); return }
    GlassCard(contentPadding = 8.dp) {
        events.forEach { e ->
            ListRow(
                title = e.title,
                subtitle = listOfNotNull(Fmt.dateTime(e.at), e.by, e.detail?.takeIf { it.isNotBlank() }).joinToString(" · "),
                leading = { StatusPill(eventTypeLabel(e.type), eventTypeTone(e.type)) },
                onClick = when {
                    e.type == "visit" && e.id != null -> ({ go(Routes.encounter(e.id)) })
                    e.type == "admission" && e.id != null -> ({ go(Routes.admission(e.id)) })
                    else -> null
                }
            )
        }
    }
}

@Composable
private fun eventTypeLabel(t: String) = stringResource(
    when (t) {
        "visit" -> R.string.ev_visit
        "note" -> R.string.ev_note
        "lab" -> R.string.ev_lab
        "radiology" -> R.string.ev_radiology
        "admission" -> R.string.ev_admission
        "appointment" -> R.string.ev_appointment
        "pharmacy" -> R.string.ev_pharmacy
        "nursing" -> R.string.ev_nursing
        "attachment" -> R.string.ev_attachment
        "invoice" -> R.string.ev_invoice
        else -> R.string.ev_other
    }
)

private fun eventTypeTone(t: String) = when (t) {
    "lab", "radiology" -> Tone.Info
    "admission" -> Tone.Warning
    "visit", "note" -> Tone.Success
    else -> Tone.Neutral
}

@Composable
fun LabCard(r: LabResult) {
    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, highlight = if (r.critical) Hc.colors.danger else null) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(Fmt.dateTime(r.verifiedAt ?: r.enteredAt), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary, modifier = Modifier.weight(1f))
            if (r.critical) StatusPill(stringResource(R.string.critical), Tone.Danger)
            else if (r.verifiedAt == null) StatusPill(stringResource(R.string.not_verified), Tone.Warning)
        }
        r.tests.forEach { test ->
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(test.name, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text)
                    test.referenceRange?.let { Text(stringResource(R.string.reference_n, it), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary) }
                }
                Text(
                    listOfNotNull(test.value, test.unit).joinToString(" "),
                    style = MaterialTheme.typography.titleSmall.copy(textDirection = TextDirection.Ltr),
                    color = if (test.flag == "normal") Hc.colors.text else Hc.colors.danger
                )
                if (test.flag != "normal") { Spacer(Modifier.width(6.dp)); StatusPill(labFlagLabel(test.flag), labFlagTone(test.flag)) }
            }
        }
    }
}

@Composable
private fun ImagingCard(r: RadiologyReport) {
    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp) {
        Text(listOfNotNull(r.modality, r.bodyPart).joinToString(" — "), style = MaterialTheme.typography.titleSmall, color = Hc.colors.text)
        Text(listOfNotNull(Fmt.dateTime(r.reportedAt), r.reportedByName).joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary)
        r.findings?.takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.findings), it) }
        r.impression?.takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.impression), it) }
        r.recommendation?.takeIf { it.isNotBlank() }?.let { KeyValue(stringResource(R.string.recommendation), it) }
    }
}
