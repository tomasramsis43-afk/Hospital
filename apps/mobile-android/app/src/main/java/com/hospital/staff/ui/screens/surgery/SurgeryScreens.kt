package com.hospital.staff.ui.screens.surgery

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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.Surgery
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.KeyValue
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.PatientHeader
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import java.time.LocalDate
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** WHO surgical safety checklist, in the server's stage and item keys. */
val CHECKLIST = linkedMapOf(
    "sign_in" to listOf("identity", "site", "consent", "anesthesia", "allergies"),
    "time_out" to listOf("team", "procedure", "antibiotic", "imaging"),
    "sign_out" to listOf("counts", "specimens", "equipment")
)

@Composable
fun stageLabel(s: String) = stringResource(
    when (s) { "sign_in" -> R.string.stage_sign_in; "time_out" -> R.string.stage_time_out; else -> R.string.stage_sign_out }
)

@Composable
fun checkItemLabel(i: String) = stringResource(
    when (i) {
        "identity" -> R.string.chk_identity
        "site" -> R.string.chk_site
        "consent" -> R.string.chk_consent
        "anesthesia" -> R.string.chk_anesthesia
        "allergies" -> R.string.chk_allergies
        "team" -> R.string.chk_team
        "procedure" -> R.string.chk_procedure
        "antibiotic" -> R.string.chk_antibiotic
        "imaging" -> R.string.chk_imaging
        "counts" -> R.string.chk_counts
        "specimens" -> R.string.chk_specimens
        else -> R.string.chk_equipment
    }
)

@Composable
fun surgeryStatusLabel(s: String) = stringResource(
    when (s) {
        "scheduled" -> R.string.surgery_scheduled
        "in_progress" -> R.string.surgery_in_progress
        "completed" -> R.string.surgery_completed
        "cancelled" -> R.string.surgery_cancelled
        else -> R.string.unknown
    }
)

fun surgeryStatusTone(s: String) = when (s) {
    "in_progress" -> Tone.Info
    "completed" -> Tone.Success
    "cancelled" -> Tone.Neutral
    else -> Tone.Warning
}

private fun Surgery.signedAt(stage: String): String? =
    ((checklist[stage] as? JsonObject)?.get("at") as? JsonPrimitive)?.contentOrNull

// ---------------------------------------------------------------- List

class SurgeriesViewModel(app: AppContainer) : AppViewModel(app) {
    var day by mutableStateOf(LocalDate.now())
        private set
    var list by mutableStateOf<Loadable<List<Surgery>>>(Loadable.Loading)
        private set

    init { load() }

    fun shift(days: Long) { day = day.plusDays(days); load() }

    fun load() = viewModelScope.launch {
        list = Loadable.Loading
        list = app.clinical.surgeries(day).toLoadable()
    }
}

@Composable
fun SurgeriesScreen(go: (String) -> Unit, back: () -> Unit) {
    val vm = appViewModel { SurgeriesViewModel(it) }
    CollectMessages(vm)
    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.surgeries), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { vm.shift(-1) }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.previous_day)) }
                Text(Fmt.day(vm.day), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text, modifier = Modifier.weight(1f))
                IconButton(onClick = { vm.shift(1) }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.next_day)) }
            }
            Spacer(Modifier.height(8.dp))
            LoadableContent(vm.list, { vm.load() }) { list ->
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_surgeries))
                else GlassCard(contentPadding = 8.dp) {
                    list.sortedBy { it.scheduledAt }.forEach { s ->
                        ListRow(
                            title = "${s.procedureName} — ${s.patientName}",
                            subtitle = listOfNotNull(s.roomCode, s.surgeonName, s.anesthesiaType).joinToString(" · "),
                            leading = { Text(Fmt.time(s.scheduledAt), style = MaterialTheme.typography.titleSmall, color = Hc.colors.accent) },
                            trailing = { StatusPill(surgeryStatusLabel(s.status), surgeryStatusTone(s.status)) },
                            onClick = { go(Routes.surgery(s.id)) }
                        )
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------- Checklist

class SurgeryViewModel(app: AppContainer, val surgeryId: Long) : AppViewModel(app) {
    var surgery by mutableStateOf<Loadable<Surgery>>(Loadable.Loading)
        private set
    val ticked = mutableStateListOf<String>()

    init { load() }

    fun load() = viewModelScope.launch {
        surgery = surgery.refreshing()
        surgery = app.clinical.surgery(surgeryId).toLoadable()
    }

    fun sign(stage: String) {
        val items = CHECKLIST.getValue(stage).filter { it in ticked }
        act(UiText.Res(R.string.stage_signed), { app.clinical.signChecklist(surgeryId, stage, items) }) { ticked.clear(); load() }
    }
}

@Composable
fun SurgeryScreen(surgeryId: Long, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel(key = "surgery-$surgeryId") { SurgeryViewModel(it, surgeryId) }
    CollectMessages(vm)
    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(vm.surgery.value?.procedureName ?: stringResource(R.string.surgery), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            LoadableContent(vm.surgery, { vm.load() }) { s ->
                PatientHeader(s.patientName, s.mrn.orEmpty(), listOf(Fmt.dateTime(s.scheduledAt)), s.allergies) {
                    Spacer(Modifier.height(6.dp))
                    StatusPill(surgeryStatusLabel(s.status), surgeryStatusTone(s.status))
                    KeyValue(stringResource(R.string.procedure), s.procedureName)
                    KeyValue(stringResource(R.string.surgeon), s.surgeonName)
                    KeyValue(stringResource(R.string.room), s.roomCode)
                    KeyValue(stringResource(R.string.anesthesia), s.anesthesiaType)
                    s.cancelReason?.let { KeyValue(stringResource(R.string.cancel_reason), it) }
                }
                SectionTitle(stringResource(R.string.safety_checklist))
                // Stages must be signed in order; sign-out only once the operation has started.
                val next = CHECKLIST.keys.firstOrNull { s.signedAt(it) == null }
                CHECKLIST.forEach { (stage, items) ->
                    val signed = s.signedAt(stage)
                    val canSign = access.checklist && stage == next && when (stage) {
                        "sign_out" -> s.status == "in_progress"
                        else -> s.status == "scheduled"
                    }
                    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, highlight = if (canSign) Hc.colors.accent else null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(stageLabel(stage), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text, modifier = Modifier.weight(1f))
                            if (signed != null) StatusPill(stringResource(R.string.signed_at_n, Fmt.time(signed)), Tone.Success)
                        }
                        items.forEach { item ->
                            val checked = signed != null || item in vm.ticked
                            Row(
                                Modifier.fillMaxWidth().toggleable(checked, enabled = canSign, role = Role.Checkbox) { on -> if (on) vm.ticked += item else vm.ticked -= item },
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Checkbox(checked = checked, onCheckedChange = null, enabled = canSign || signed != null)
                                Text(checkItemLabel(item), style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text)
                            }
                        }
                        if (canSign) Button(
                            onClick = { vm.sign(stage) }, enabled = !vm.busy && items.all { it in vm.ticked },
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp), shape = RoundedCornerShape(8.dp)
                        ) { Text(stringResource(R.string.sign_stage)) }
                    }
                }
            }
        }
    }
}
