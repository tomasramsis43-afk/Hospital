package com.hospital.staff.ui.screens.clinic

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Campaign
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.Visit
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalAccess
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.Segmented
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.queueStatusLabel
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class QueueViewModel(app: AppContainer, isDoctor: Boolean) : AppViewModel(app) {
    var mine by mutableStateOf(isDoctor)
    var visits by mutableStateOf<Loadable<List<Visit>>>(Loadable.Loading)
        private set
    var specialties by mutableStateOf(listOf("عام"))
        private set
    var specialtyPick by mutableStateOf<String?>(null)

    init {
        viewModelScope.launch { app.clinical.specialties().onSuccess { if (it.isNotEmpty()) specialties = it } }
        // The queue changes as the cashier admits patients: refresh every 30 seconds while open.
        viewModelScope.launch { while (true) { load(); delay(30_000) } }
    }

    fun load() {
        visits = visits.refreshing()
        viewModelScope.launch { visits = app.clinical.openVisits(mine).toLoadable() }
    }

    /** The doctor's own specialty is the default for calling the next patient. */
    val specialty: String
        get() = specialtyPick ?: visits.value?.firstNotNullOfOrNull { it.specialty }?.takeIf { mine } ?: specialties.first()

    fun callNext(open: (Long) -> Unit) = act(block = { app.clinical.callNext(specialty) }) { v ->
        say(UiText.Res(R.string.called_patient, listOf(v.patientName ?: v.visitNumber, v.queueNumber?.toString() ?: "—")))
        load()
        if (v.id > 0) open(v.id)
    }
}

private fun rank(v: Visit) = when (v.queueStatus) { "called" -> 0; "waiting" -> 1; else -> 2 }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QueueScreen(go: (String) -> Unit) {
    val access = LocalAccess.current
    val vm = appViewModel { QueueViewModel(it, access.isDoctor) }
    CollectMessages(vm)
    var filter by rememberSaveable { mutableStateOf("") }

    Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(12.dp))
        Text(stringResource(R.string.queue_title), style = MaterialTheme.typography.headlineSmall, color = Hc.colors.text)
        Spacer(Modifier.height(8.dp))
        if (access.isDoctor) {
            Segmented(listOf(true to stringResource(R.string.queue_mine), false to stringResource(R.string.queue_all)), vm.mine, { vm.mine = it; vm.load() })
            Spacer(Modifier.height(8.dp))
        }
        OutlinedTextField(
            filter, { filter = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(8.dp),
            placeholder = { Text(stringResource(R.string.queue_filter)) }, leadingIcon = { Icon(Icons.Outlined.Search, null) }
        )
        Spacer(Modifier.height(8.dp))
        CallNextBar(vm, onOpen = { go(Routes.encounter(it)) })
        Spacer(Modifier.height(8.dp))
        PullToRefreshBox(isRefreshing = (vm.visits as? Loadable.Ready)?.refreshing == true, onRefresh = vm::load, modifier = Modifier.weight(1f)) {
            LoadableContent(vm.visits, onRetry = vm::load) { all ->
                val term = filter.trim().lowercase()
                val list = all.filter { term.isEmpty() || it.patientName.orEmpty().lowercase().contains(term) || it.visitNumber.lowercase().contains(term) || it.patientMrn.orEmpty().lowercase().contains(term) }
                    .sortedWith(compareBy<Visit>({ rank(it) }, { it.queueNumber ?: 0 }))
                if (list.isEmpty()) EmptyBox(stringResource(if (vm.mine) R.string.queue_empty_mine else R.string.queue_empty), body = stringResource(R.string.queue_empty_hint))
                else LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    item {
                        val waiting = list.count { it.queueStatus == "waiting" || it.queueStatus == "called" }
                        Text(stringResource(R.string.queue_waiting_count, waiting), style = MaterialTheme.typography.labelLarge, color = Hc.colors.textSecondary)
                    }
                    items(list, key = { it.id }) { v -> VisitCard(v) { go(Routes.encounter(v.id)) } }
                    item { Spacer(Modifier.height(16.dp)) }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CallNextBar(vm: QueueViewModel, onOpen: (Long) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ExposedDropdownMenuBox(open, { open = it }, Modifier.weight(1f)) {
            OutlinedTextField(
                vm.specialty, {}, readOnly = true, singleLine = true, label = { Text(stringResource(R.string.call_specialty)) },
                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) }, shape = RoundedCornerShape(8.dp),
                modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable).fillMaxWidth()
            )
            ExposedDropdownMenu(open, { open = false }) {
                vm.specialties.forEach { s -> DropdownMenuItem(text = { Text(s) }, onClick = { vm.specialtyPick = s; open = false }) }
            }
        }
        Button(onClick = { vm.callNext(onOpen) }, enabled = !vm.busy, shape = RoundedCornerShape(8.dp), modifier = Modifier.height(56.dp)) {
            Icon(Icons.Outlined.Campaign, null); Spacer(Modifier.size(6.dp)); Text(stringResource(R.string.call_next))
        }
    }
}

@Composable
private fun VisitCard(v: Visit, onClick: () -> Unit) {
    GlassCard(onClick = onClick, contentPadding = 12.dp, highlight = if (v.queueStatus == "called") Hc.colors.accent else null) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(if (v.queueStatus == "called") Hc.colors.accent else Hc.colors.infoBg),
                contentAlignment = Alignment.Center
            ) {
                Text(v.queueNumber?.toString() ?: "–", style = MaterialTheme.typography.titleLarge,
                    color = if (v.queueStatus == "called") androidx.compose.ui.graphics.Color.White else Hc.colors.accent)
            }
            Spacer(Modifier.size(12.dp))
            Column(Modifier.weight(1f)) {
                Text(v.patientName ?: "#${v.patientId}", style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                Text(listOfNotNull(v.specialty, v.patientMrn, v.doctorName).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }
            Column(horizontalAlignment = Alignment.End) {
                StatusPill(queueStatusLabel(v.queueStatus), if (v.queueStatus == "called") Tone.Info else Tone.Neutral)
                Spacer(Modifier.height(4.dp))
                Text(Fmt.ago(v.openedAt), style = MaterialTheme.typography.labelSmall, color = Hc.colors.textSecondary)
            }
        }
    }
}
