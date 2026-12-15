package com.hospital.staff.ui.screens.clinic

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.model.FormularyDrug
import com.hospital.staff.data.model.NewPrescription
import com.hospital.staff.data.model.NewRxItem
import com.hospital.staff.data.model.Prescription
import com.hospital.staff.data.model.RxAlert
import com.hospital.staff.data.model.RxCheckRequest
import com.hospital.staff.data.net.ApiException
import com.hospital.staff.domain.Doses
import com.hospital.staff.ui.AppViewModel
import com.hospital.staff.ui.CollectMessages
import com.hospital.staff.ui.appViewModel
import com.hospital.staff.ui.components.EmptyBox
import com.hospital.staff.ui.components.Field
import com.hospital.staff.ui.components.GlassCard
import com.hospital.staff.ui.components.LoadableContent
import com.hospital.staff.ui.components.LtrField
import com.hospital.staff.ui.components.ROUTES
import com.hospital.staff.ui.components.ReasonDialog
import com.hospital.staff.ui.components.SectionTitle
import com.hospital.staff.ui.components.StatusPill
import com.hospital.staff.ui.components.Tone
import com.hospital.staff.ui.components.isSerious
import com.hospital.staff.ui.components.routeLabel
import com.hospital.staff.ui.components.rxStatusLabel
import com.hospital.staff.ui.components.rxStatusTone
import com.hospital.staff.ui.components.severityLabel
import com.hospital.staff.ui.components.severityTone
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.UiText
import com.hospital.staff.util.toLoadable
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One drug line while writing. Quantity follows times × days until the prescriber types it. */
data class RxLine(
    val key: Long,
    val itemId: Long? = null,
    val drugName: String = "",
    val genericName: String = "",
    val strengthMg: String = "",
    val timesPerDay: String = "",
    val durationDays: String = "",
    val quantity: String = "",
    val quantityTouched: Boolean = false,
    val route: String = "oral",
    val instructions: String = ""
) {
    fun toItem() = NewRxItem(
        itemId = itemId, drugName = drugName.trim(), genericName = genericName.trim().ifEmpty { null },
        strengthMg = strengthMg.ifEmpty { null }, timesPerDay = timesPerDay.ifEmpty { null },
        durationDays = durationDays.ifEmpty { null }, quantity = quantity.ifEmpty { null },
        route = route, instructions = instructions.trim().ifEmpty { null }
    )
}

class RxViewModel(app: AppContainer, val patientId: Long, val visitId: Long?, val admissionId: Long?) : AppViewModel(app) {
    private var seq = 0L
    val lines = mutableStateListOf(RxLine(++seq))
    var alerts by mutableStateOf<List<RxAlert>>(emptyList())
        private set
    var override by mutableStateOf("")
    var notes by mutableStateOf("")
    var suggestions by mutableStateOf<List<FormularyDrug>>(emptyList())
        private set
    var list by mutableStateOf<Loadable<List<Prescription>>>(Loadable.Loading)
        private set
    private var checkJob: Job? = null
    private var lookupJob: Job? = null

    val serious get() = alerts.any { isSerious(it.severity) }

    init { loadList() }

    fun loadList() = viewModelScope.launch { list = app.clinical.prescriptions(patientId).toLoadable() }

    fun add() { lines += RxLine(++seq) }

    fun remove(key: Long) {
        lines.removeAll { it.key == key }
        if (lines.isEmpty()) lines += RxLine(++seq)
        scheduleCheck()
    }

    fun update(key: Long, change: (RxLine) -> RxLine) {
        val i = lines.indexOfFirst { it.key == key }
        if (i < 0) return
        val before = lines[i]
        var l = change(before)
        if (!l.quantityTouched && (l.timesPerDay != before.timesPerDay || l.durationDays != before.durationDays)) {
            l = l.copy(quantity = Doses.quantity(l.timesPerDay, l.durationDays) ?: l.quantity)
        }
        lines[i] = l
        if (l.drugName != before.drugName) lookup(l.drugName)
        scheduleCheck()
    }

    fun pick(key: Long, d: FormularyDrug) = update(key) { it.copy(drugName = d.name, itemId = d.itemId, genericName = it.genericName.ifEmpty { d.genericName.orEmpty() }) }
        .also { suggestions = emptyList() }

    private fun lookup(q: String) {
        lookupJob?.cancel()
        if (q.trim().length < 2) { suggestions = emptyList(); return }
        lookupJob = viewModelScope.launch {
            delay(250)
            suggestions = app.clinical.formulary(q.trim()).getOrDefault(emptyList()).take(6)
        }
    }

    /** The server's safety checks (allergy, duplicate, interaction, dose) while still writing. */
    private fun scheduleCheck() {
        checkJob?.cancel()
        val items = lines.filter { it.drugName.isNotBlank() }.map { it.toItem() }
        if (items.isEmpty()) { alerts = emptyList(); return }
        checkJob = viewModelScope.launch {
            delay(500)
            app.clinical.checkPrescription(RxCheckRequest(patientId, items)).onSuccess { alerts = it }
        }
    }

    fun save() {
        val items = lines.filter { it.drugName.isNotBlank() }.map { it.toItem() }
        if (items.isEmpty()) { say(UiText.Res(R.string.rx_need_drug)); return }
        if (serious && override.trim().length < 3) { say(UiText.Res(R.string.rx_need_override)); return }
        act(block = {
            app.clinical.prescribe(NewPrescription(patientId, visitId, admissionId, items, notes.trim().ifEmpty { null }, override.trim().ifEmpty { null }))
        }, onError = { e -> (e as? ApiException.Server)?.rxAlerts?.takeIf { it.isNotEmpty() }?.let { alerts = it } }) { rx ->
            say(UiText.Res(R.string.rx_saved, listOf(rx.rxNumber)))
            lines.clear(); lines += RxLine(++seq); override = ""; notes = ""; alerts = emptyList()
            loadList()
        }
    }

    fun cancel(rx: Prescription, reason: String) {
        val id = rx.id ?: return
        act(UiText.Res(R.string.rx_cancelled_done), { app.clinical.cancelPrescription(id, reason) }) { loadList() }
    }
}

@Composable
fun rxDose(i: com.hospital.staff.data.model.RxItem): String = listOfNotNull(
    i.strengthMg?.let { stringResource(R.string.mg_n, it) } ?: i.doseText,
    routeLabel(i.route).ifEmpty { null },
    i.timesPerDay?.let { stringResource(R.string.times_per_day_n, it) },
    i.durationDays?.let { stringResource(R.string.days_n, it) },
    i.quantity?.let { stringResource(R.string.qty_n, it) }
).joinToString(" · ")

@Composable
fun PrescriptionPane(patientId: Long, visitId: Long?, admissionId: Long?, canWrite: Boolean) {
    val vm = appViewModel(key = "rx-$patientId-$visitId-$admissionId") { RxViewModel(it, patientId, visitId, admissionId) }
    CollectMessages(vm)
    var cancelling by rememberSaveable { mutableStateOf<String?>(null) }

    if (canWrite) {
        GlassCard {
            Text(stringResource(R.string.rx_new), style = MaterialTheme.typography.titleMedium, color = Hc.colors.text)
            vm.lines.forEachIndexed { i, l ->
                if (i > 0) HorizontalDivider(Modifier.padding(vertical = 12.dp), color = Hc.colors.border)
                RxLineEditor(vm, l)
            }
            TextButton(onClick = vm::add) { Icon(Icons.Outlined.Add, null); Text(stringResource(R.string.rx_add_drug)) }

            if (vm.alerts.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                vm.alerts.forEach { a ->
                    Row(Modifier.padding(vertical = 3.dp)) {
                        StatusPill(severityLabel(a.severity), severityTone(a.severity))
                        Spacer(Modifier.padding(4.dp))
                        Text(a.message, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text, modifier = Modifier.weight(1f))
                    }
                }
            }
            if (vm.serious) Field(vm.override, { vm.override = it }, stringResource(R.string.rx_override), supportingText = stringResource(R.string.rx_override_hint))
            Field(vm.notes, { vm.notes = it }, stringResource(R.string.rx_notes))
            Spacer(Modifier.height(12.dp))
            Button(onClick = vm::save, enabled = !vm.busy, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp)) { Text(stringResource(R.string.rx_save)) }
        }
        Spacer(Modifier.height(12.dp))
    }

    SectionTitle(stringResource(R.string.rx_history))
    LoadableContent(vm.list, onRetry = { vm.loadList() }) { list ->
        if (list.isEmpty()) EmptyBox(stringResource(R.string.rx_none))
        list.forEach { rx ->
            GlassCard(Modifier.padding(bottom = 8.dp), contentPadding = 12.dp) {
                Row {
                    Column(Modifier.weight(1f)) {
                        Text(rx.rxNumber, style = MaterialTheme.typography.titleSmall.copy(textDirection = TextDirection.Ltr), color = Hc.colors.text)
                        Text("${Fmt.dateTime(rx.createdAt)} · ${rx.prescriberName.orEmpty()}", style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                    }
                    StatusPill(rxStatusLabel(rx.status), rxStatusTone(rx.status))
                }
                rx.items.forEach { i ->
                    Text("• ${i.drugName}", style = MaterialTheme.typography.bodyMedium.copy(textDirection = TextDirection.Ltr), color = Hc.colors.text, modifier = Modifier.padding(top = 4.dp))
                    Text(rxDose(i), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                    if (!i.instructions.isNullOrBlank()) Text(i.instructions, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
                }
                if (rx.alerts.isNotEmpty()) Text(stringResource(R.string.rx_alerts_n, rx.alerts.size), style = MaterialTheme.typography.labelMedium, color = Hc.colors.warning, modifier = Modifier.padding(top = 4.dp))
                if (canWrite && rx.status == "active") OutlinedButton(onClick = { cancelling = rx.id }, modifier = Modifier.padding(top = 8.dp)) { Text(stringResource(R.string.rx_cancel)) }
            }
        }
    }

    cancelling?.let { id ->
        val rx = vm.list.value?.firstOrNull { it.id == id }
        ReasonDialog(stringResource(R.string.rx_cancel), stringResource(R.string.rx_cancel_reason), stringResource(R.string.rx_cancel),
            onDismiss = { cancelling = null }, onConfirm = { r -> rx?.let { vm.cancel(it, r) }; cancelling = null })
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun RxLineEditor(vm: RxViewModel, l: RxLine) {
    Row {
        LtrField(l.drugName, { v -> vm.update(l.key) { it.copy(drugName = v, itemId = null) } }, stringResource(R.string.rx_drug), Modifier.weight(1f))
        IconButton(onClick = { vm.remove(l.key) }) { Icon(Icons.Outlined.Delete, stringResource(R.string.rx_remove_drug)) }
    }
    if (vm.suggestions.isNotEmpty() && l.drugName.isNotBlank() && l.itemId == null) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            vm.suggestions.forEach { d ->
                androidx.compose.material3.AssistChip(onClick = { vm.pick(l.key, d) }, label = {
                    Text(d.name + if (d.inStock == false) " · ${stringResource(R.string.not_in_stock)}" else "")
                })
            }
        }
    }
    LtrField(l.genericName, { v -> vm.update(l.key) { it.copy(genericName = v) } }, stringResource(R.string.rx_generic), Modifier.fillMaxWidth())
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val num = KeyboardOptions(keyboardType = KeyboardType.Decimal)
        LtrField(l.strengthMg, { v -> vm.update(l.key) { it.copy(strengthMg = v.filter { c -> c.isDigit() || c == '.' }) } }, stringResource(R.string.rx_strength), Modifier.weight(1f), keyboardOptions = num)
        LtrField(l.timesPerDay, { v -> vm.update(l.key) { it.copy(timesPerDay = v.filter { c -> c.isDigit() || c == '.' }) } }, stringResource(R.string.rx_times), Modifier.weight(1f), keyboardOptions = num)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val num = KeyboardOptions(keyboardType = KeyboardType.Number)
        LtrField(l.durationDays, { v -> vm.update(l.key) { it.copy(durationDays = v.filter(Char::isDigit)) } }, stringResource(R.string.rx_days), Modifier.weight(1f), keyboardOptions = num)
        LtrField(l.quantity, { v -> vm.update(l.key) { it.copy(quantity = v.filter(Char::isDigit), quantityTouched = true) } }, stringResource(R.string.rx_quantity), Modifier.weight(1f), keyboardOptions = num)
    }
    var open by rememberSaveable(l.key) { mutableStateOf(false) }
    ExposedDropdownMenuBox(open, { open = it }) {
        OutlinedTextField(routeLabel(l.route), {}, readOnly = true, label = { Text(stringResource(R.string.rx_route)) }, singleLine = true,
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(open) }, shape = RoundedCornerShape(8.dp),
            modifier = Modifier.menuAnchor(MenuAnchorType.PrimaryNotEditable).fillMaxWidth())
        ExposedDropdownMenu(open, { open = false }) {
            ROUTES.forEach { r -> DropdownMenuItem(text = { Text(routeLabel(r)) }, onClick = { vm.update(l.key) { it.copy(route = r) }; open = false }) }
        }
    }
    Field(l.instructions, { v -> vm.update(l.key) { it.copy(instructions = v.take(300)) } }, stringResource(R.string.rx_instructions), placeholder = stringResource(R.string.rx_instructions_hint))
}
