package com.hospital.staff.ui.screens.alerts

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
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
import com.hospital.staff.data.model.CriticalResult
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.LocalSnackbar
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.AppTopBar
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.labFlagLabel
import com.hospital.staff.ui.components.labFlagTone
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.refreshing
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.launch

class AlertsViewModel(app: AppContainer) : AppViewModel(app) {
    var critical by mutableStateOf<Loadable<List<CriticalResult>>>(Loadable.Loading)
        private set

    init { load() }

    fun load() = viewModelScope.launch {
        critical = critical.refreshing()
        critical = app.clinical.criticalResults().toLoadable()
    }
}

/** Critical lab values waiting for a doctor to act; the web app clears them once acted on. */
@Composable
fun AlertsScreen(go: (String) -> Unit, back: () -> Unit) {
    val vm = appViewModel { AlertsViewModel(it) }
    CollectMessages(vm)
    Scaffold(
        containerColor = Color.Transparent,
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = { AppTopBar(stringResource(R.string.alerts_title), onBack = back) { IconButton(onClick = { vm.load() }) { Icon(Icons.Outlined.Refresh, stringResource(R.string.refresh)) } } }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            LoadableContent(vm.critical, { vm.load() }) { list ->
                if (list.isEmpty()) EmptyBox(stringResource(R.string.no_critical), body = stringResource(R.string.no_critical_body))
                list.forEach { r ->
                    GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp, highlight = Hc.colors.danger,
                        onClick = { go(r.visitId?.let { Routes.encounter(it) } ?: Routes.patient(r.patientId)) }) {
                        Text(r.patientName, style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
                        Text(listOfNotNull(r.mrn, Fmt.dateTime(r.enteredAt), Fmt.ago(r.enteredAt)).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                        r.items.forEach { t ->
                            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(t.name, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.weight(1f))
                                Text(listOfNotNull(t.value, t.unit).joinToString(" "), style = MaterialTheme.typography.titleSmall.copy(textDirection = TextDirection.Ltr), color = Hc.colors.danger)
                                Spacer(Modifier.width(6.dp))
                                StatusPill(labFlagLabel(t.flag), labFlagTone(t.flag))
                            }
                        }
                    }
                }
            }
        }
    }
}
