package com.hospital.staff.ui.screens.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Bed
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.LocalHospital
import androidx.compose.material.icons.outlined.MedicalServices
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Science
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.Vaccines
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.CriticalResult
import com.hospital.staff.data.model.ErTicket
import com.hospital.staff.data.model.Visit
import com.hospital.staff.domain.Access
import com.hospital.staff.domain.Shift
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.StatTile
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.screens.er.triageTone
import com.hospital.staff.ui.screens.scan.ScannerDialog
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.UiText
import java.time.LocalDate
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

data class HomeData(
    val queue: List<Visit>? = null,
    val critical: List<CriticalResult>? = null,
    val occupied: Int? = null,
    val bedsTotal: Int? = null,
    val admissions: Int? = null,
    val er: List<ErTicket>? = null,
    val handoversToReceive: Int? = null,
    val referrals: Int? = null,
    val appointmentsToday: Int? = null
)

class HomeViewModel(app: AppContainer) : AppViewModel(app) {
    var data by mutableStateOf(HomeData())
        private set
    var loading by mutableStateOf(true)
        private set

    fun load(a: Access) {
        loading = true
        viewModelScope.launch {
            val me = a.user
            data = coroutineScope {
                val queue = async { if (a.clinic && a.isDoctor) app.clinical.openVisits(mine = true).getOrNull() else null }
                val critical = async { if (a.labAlerts) app.clinical.criticalResults().getOrNull() else null }
                val beds = async { if (a.ward) app.clinical.beds().getOrNull() else null }
                val adm = async { if (a.ward) app.clinical.admissions().getOrNull() else null }
                val er = async { if (a.er) app.clinical.erTickets().getOrNull() else null }
                val ho = async { if (a.ward && a.nursingWrite) app.clinical.handovers().getOrNull() else null }
                val ref = async { if (a.referrals && a.isDoctor) app.clinical.referralsInbox().getOrNull() else null }
                val appt = async { if (a.appointments && a.isDoctor) app.clinical.appointments(LocalDate.now()).getOrNull() else null }
                HomeData(
                    queue = queue.await()?.filter { it.queueStatus == "waiting" || it.queueStatus == "called" },
                    critical = critical.await(),
                    occupied = beds.await()?.count { it.status == "occupied" },
                    bedsTotal = beds.await()?.size,
                    admissions = adm.await()?.size,
                    er = er.await()?.filter { it.status != "discharged" && it.status != "admitted" && it.status != "left" },
                    handoversToReceive = ho.await()?.count { it.acknowledgedAt == null && it.createdBy != me.id },
                    referrals = ref.await()?.count { it.status == "pending" },
                    appointmentsToday = appt.await()?.count { (it.doctorName == me.fullName) && it.status == "booked" }
                )
            }
            loading = false
        }
    }

    fun openScanned(code: String, open: (Long) -> Unit) {
        viewModelScope.launch {
            app.clinical.findPatients(code).fold(
                onSuccess = { list ->
                    val hit = list.firstOrNull { it.mrn.equals(code.trim(), true) } ?: list.singleOrNull()
                    if (hit != null) open(hit.id) else say(UiText.Res(R.string.scan_no_patient, listOf(code)))
                },
                onFailure = { say(UiText.Res(R.string.error_network)) }
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(go: (String) -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel { HomeViewModel(it) }
    CollectMessages(vm)
    LaunchedEffect(access) { vm.load(access) }
    var scanning by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    val d = vm.data

    PullToRefreshBox(isRefreshing = vm.loading, onRefresh = { vm.load(access) }, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().padding(16.dp)) {
            Greeting(access)
            Spacer(Modifier.height(16.dp))

            // Critical lab results come first, before anything else.
            if (!d.critical.isNullOrEmpty()) {
                GlassCard(highlight = Hc.colors.danger, onClick = { go(Routes.ALERTS) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.NotificationsActive, null, tint = Hc.colors.danger)
                        Spacer(Modifier.padding(4.dp))
                        Text(stringResource(R.string.critical_results_count, d.critical.size), style = MaterialTheme.typography.titleMedium, color = Hc.colors.danger, modifier = Modifier.weight(1f))
                    }
                    d.critical.take(3).forEach { r ->
                        ListRow(r.patientName, r.items.joinToString(stringResource(R.string.list_sep)) { "${it.name} ${it.value.orEmpty()} ${it.unit.orEmpty()}".trim() },
                            onClick = { go(Routes.patient(r.patientId)) })
                    }
                }
                Spacer(Modifier.height(12.dp))
            }

            val tiles = buildList<@Composable (Modifier) -> Unit> {
                d.queue?.let { q -> add { m -> StatTile(stringResource(R.string.tile_my_queue), q.size.toString(), Icons.Outlined.MedicalServices, m, onClick = { go(Routes.CLINIC) }) } }
                d.er?.let { e -> add { m -> StatTile(stringResource(R.string.tile_er_active), e.size.toString(), Icons.Outlined.LocalHospital, m, tone = if (e.any { (it.triageLevel ?: 5) <= 2 }) Tone.Danger else Tone.Info, onClick = { go(Routes.erEntry(access)) }) } }
                d.admissions?.let { n -> add { m -> StatTile(stringResource(R.string.tile_inpatients), n.toString(), Icons.Outlined.Bed, m, onClick = { go(Routes.WARD) }) } }
                if (d.occupied != null && d.bedsTotal != null) add { m -> StatTile(stringResource(R.string.tile_beds), "${d.occupied}/${d.bedsTotal}", Icons.Outlined.Bed, m, tone = Tone.Neutral, onClick = { go(Routes.WARD) }) }
                d.handoversToReceive?.let { n -> add { m -> StatTile(stringResource(R.string.tile_handover), n.toString(), Icons.Outlined.SwapHoriz, m, tone = if (n > 0) Tone.Warning else Tone.Neutral, onClick = { go(Routes.WARD) }) } }
                d.referrals?.let { n -> add { m -> StatTile(stringResource(R.string.tile_referrals), n.toString(), Icons.Outlined.Inbox, m, tone = if (n > 0) Tone.Warning else Tone.Neutral, onClick = { go(Routes.REFERRALS) }) } }
                d.appointmentsToday?.let { n -> add { m -> StatTile(stringResource(R.string.tile_appointments), n.toString(), Icons.Outlined.CalendarMonth, m, tone = Tone.Neutral, onClick = { go(Routes.APPOINTMENTS) }) } }
                d.critical?.let { c -> add { m -> StatTile(stringResource(R.string.tile_critical), c.size.toString(), Icons.Outlined.Science, m, tone = if (c.isEmpty()) Tone.Success else Tone.Danger, onClick = { go(Routes.ALERTS) }) } }
            }
            tiles.chunked(2).forEach { pair ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    pair.forEach { it(Modifier.weight(1f)) }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
                Spacer(Modifier.height(12.dp))
            }

            SectionTitle(stringResource(R.string.quick_actions))
            GlassCard(contentPadding = 8.dp) {
                if (access.patients) ListRow(stringResource(R.string.action_scan_wristband), stringResource(R.string.action_scan_wristband_sub),
                    leading = { Icon(Icons.Outlined.QrCodeScanner, null, tint = Hc.colors.accent) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { scanning = true })
                if (access.clinic) ListRow(stringResource(R.string.action_open_queue), null,
                    leading = { Icon(Icons.Outlined.MedicalServices, null, tint = Hc.colors.accent) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { go(Routes.CLINIC) })
                if (access.ward && access.administer) ListRow(stringResource(R.string.action_give_meds), stringResource(R.string.action_give_meds_sub),
                    leading = { Icon(Icons.Outlined.Vaccines, null, tint = Hc.colors.accent) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { go(Routes.WARD) })
                if (access.ward && access.nursingWrite) ListRow(stringResource(R.string.action_handover), null,
                    leading = { Icon(Icons.Outlined.SwapHoriz, null, tint = Hc.colors.accent) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { go(Routes.HANDOVER) })
                ListRow(stringResource(R.string.settings), null,
                    leading = { Icon(Icons.Outlined.Settings, null, tint = Hc.colors.textSecondary) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { go(Routes.SETTINGS) })
            }

            if (!d.er.isNullOrEmpty()) {
                SectionTitle(stringResource(R.string.er_now))
                GlassCard(contentPadding = 8.dp) {
                    d.er.sortedBy { it.triageLevel ?: 9 }.take(4).forEach { t ->
                        ListRow(t.patientName, t.complaint, onClick = { go(Routes.erTicket(t.id)) },
                            trailing = { StatusPill(t.triageLevel?.let { stringResource(R.string.triage_level_n, it) } ?: stringResource(R.string.not_triaged), triageTone(t.triageLevel)) })
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    if (scanning) ScannerDialog(stringResource(R.string.action_scan_wristband), onResult = { code ->
        scanning = false
        vm.openScanned(code) { go(Routes.patient(it)) }
    }, onDismiss = { scanning = false })
}

@Composable
private fun Greeting(access: Access) {
    val hour = java.time.LocalTime.now().hour
    val hello = stringResource(if (hour in 5..11) R.string.good_morning else R.string.good_evening)
    val shift = when (Shift.at()) {
        Shift.Day -> R.string.shift_day; Shift.Evening -> R.string.shift_evening; Shift.Night -> R.string.shift_night
    }
    Text(stringResource(R.string.greeting, hello, access.user.fullName), style = MaterialTheme.typography.headlineSmall, color = Hc.colors.text)
    Text("${Fmt.day(LocalDate.now())} · ${stringResource(shift)}", style = MaterialTheme.typography.bodyMedium, color = Hc.colors.textSecondary)
    Spacer(Modifier.height(4.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        access.user.roles.forEach { StatusPill(roleLabel(it), Tone.Info) }
    }
}

@Composable
fun roleLabel(role: String): String = when (role) {
    "doctor" -> stringResource(R.string.role_doctor)
    "nurse" -> stringResource(R.string.role_nurse)
    "medical_director" -> stringResource(R.string.role_medical_director)
    "general_manager" -> stringResource(R.string.role_general_manager)
    "super_admin" -> stringResource(R.string.role_super_admin)
    else -> role
}

@Composable
fun MoreScreen(go: (String) -> Unit) {
    val a = LocalAccess.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().padding(16.dp)) {
        Text(stringResource(R.string.tab_more), style = MaterialTheme.typography.headlineSmall, color = Hc.colors.text)
        Spacer(Modifier.height(12.dp))
        GlassCard(contentPadding = 8.dp) {
            @Composable
            fun item(title: Int, sub: Int?, icon: androidx.compose.ui.graphics.vector.ImageVector, route: String) =
                ListRow(stringResource(title), sub?.let { stringResource(it) },
                    leading = { Icon(icon, null, tint = Hc.colors.accent) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) }, onClick = { go(route) })
            if (a.labAlerts) item(R.string.alerts_title, R.string.alerts_sub, Icons.Outlined.NotificationsActive, Routes.ALERTS)
            if (a.er) item(R.string.er_title, R.string.er_sub, Icons.Outlined.LocalHospital, Routes.erEntry(a))
            if (a.referrals) item(R.string.referrals_title, R.string.referrals_sub, Icons.Outlined.Inbox, Routes.REFERRALS)
            if (a.appointments) item(R.string.appointments_title, R.string.appointments_sub, Icons.Outlined.CalendarMonth, Routes.APPOINTMENTS)
            if (a.surgery) item(R.string.surgeries_title, R.string.surgeries_sub, Icons.Outlined.MedicalServices, Routes.SURGERIES)
            if (a.ward && a.nursingRead) item(R.string.handover_title, R.string.handover_sub, Icons.Outlined.SwapHoriz, Routes.HANDOVER)
            item(R.string.settings, R.string.settings_sub, Icons.Outlined.Settings, Routes.SETTINGS)
        }
    }
}
