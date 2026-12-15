package com.hospital.staff.ui.screens.appointments

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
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
import com.hospital.staff.data.model.Appointment
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.ListRow
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.toLoadable
import java.time.LocalDate
import kotlinx.coroutines.launch

class AppointmentsViewModel(app: AppContainer) : AppViewModel(app) {
    var day by mutableStateOf(LocalDate.now())
        private set
    var list by mutableStateOf<Loadable<List<Appointment>>>(Loadable.Loading)
        private set

    init { load() }

    fun shift(days: Long) { day = day.plusDays(days); load() }
    fun today() { day = LocalDate.now(); load() }

    fun load() = viewModelScope.launch {
        list = Loadable.Loading
        list = app.clinical.appointments(day).toLoadable()
    }
}

@Composable
fun appointmentStatusLabel(s: String) = stringResource(
    when (s) {
        "booked" -> R.string.appt_booked
        "checked_in" -> R.string.appt_checked_in
        "completed" -> R.string.appt_completed
        "cancelled" -> R.string.appt_cancelled
        "no_show" -> R.string.appt_no_show
        else -> R.string.unknown
    }
)

fun appointmentStatusTone(s: String) = when (s) {
    "checked_in" -> Tone.Info
    "completed" -> Tone.Success
    "cancelled", "no_show" -> Tone.Neutral
    else -> Tone.Warning
}

@Composable
fun AppointmentsScreen(go: (String) -> Unit, back: () -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel { AppointmentsViewModel(it) }
    CollectMessages(vm)
    var mine by rememberSaveable { mutableStateOf(access.isDoctor) }

    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.appointments), onBack = back) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Arrows follow reading direction: "previous" points to the start side.
                IconButton(onClick = { vm.shift(-1) }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.previous_day)) }
                Text(Fmt.day(vm.day), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text, modifier = Modifier.weight(1f))
                IconButton(onClick = { vm.shift(1) }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.next_day)) }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (vm.day != LocalDate.now()) TextButton(onClick = vm::today) { Text(stringResource(R.string.today)) }
                if (access.isDoctor) { Spacer(Modifier.width(4.dp)); FilterChip(selected = mine, onClick = { mine = !mine }, label = { Text(stringResource(R.string.mine_only)) }) }
            }
            Spacer(Modifier.height(8.dp))
            LoadableContent(vm.list, { vm.load() }) { all ->
                val list = all.filter { !mine || it.doctorName == access.user.fullName }.sortedBy { it.scheduledAt }
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_appointments))
                else GlassCard(contentPadding = 8.dp) {
                    list.forEach { a ->
                        ListRow(
                            title = a.patientName.orEmpty(),
                            subtitle = listOfNotNull(a.patientMrn, a.specialty, if (!mine) a.doctorName else null, a.notes).joinToString(" · "),
                            leading = { Text(Fmt.time(a.scheduledAt), style = MaterialTheme.typography.titleSmall, color = Hc.colors.accent) },
                            trailing = { StatusPill(appointmentStatusLabel(a.status), appointmentStatusTone(a.status)) },
                            onClick = { go(Routes.patient(a.patientId)) }
                        )
                    }
                }
            }
        }
    }
}
