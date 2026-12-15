package com.hospital.staff.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.hospital.staff.R
import com.hospital.staff.data.model.VitalRow
import com.hospital.staff.data.net.textOf
import com.hospital.staff.domain.Vital
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Fmt
import kotlinx.serialization.json.JsonElement

@Composable
fun vitalLabel(v: Vital) = when (v) {
    Vital.BpSys -> stringResource(R.string.vital_bp_sys)
    Vital.BpDia -> stringResource(R.string.vital_bp_dia)
    Vital.Pulse -> stringResource(R.string.vital_pulse)
    Vital.Temp -> stringResource(R.string.vital_temp)
    Vital.Rr -> stringResource(R.string.vital_rr)
    Vital.Spo2 -> stringResource(R.string.vital_spo2)
    Vital.Weight -> stringResource(R.string.vital_weight)
    Vital.Height -> stringResource(R.string.vital_height)
    Vital.Glucose -> stringResource(R.string.vital_glucose)
    Vital.Pain -> stringResource(R.string.vital_pain)
}

/** Number fields for each vital, two per row; values out of the physical range are flagged before sending. */
@Composable
fun VitalsForm(values: SnapshotStateMap<String, String>, vitals: List<Vital> = Vital.entries) {
    vitals.chunked(2).forEach { pair ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            pair.forEach { v ->
                val text = values[v.key].orEmpty()
                val n = text.toDoubleOrNull()
                val bad = text.isNotEmpty() && (n == null || !v.inRange(n))
                LtrField(
                    text, { values[v.key] = it.filter { c -> c.isDigit() || c == '.' }.take(6) },
                    vitalLabel(v) + if (v.unit.isNotEmpty()) " (${v.unit})" else "",
                    modifier = Modifier.weight(1f),
                    keyboardOptions = KeyboardOptions(keyboardType = if (v.decimals) KeyboardType.Decimal else KeyboardType.Number),
                    isError = bad,
                    supportingText = if (bad) stringResource(R.string.vital_range, Fmt.num(v.min), Fmt.num(v.max)) else null
                )
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

/** True when every typed value is a number inside the vital's physical range. */
fun vitalsValid(values: Map<String, String>): Boolean = values.all { (k, t) ->
    t.isBlank() || (t.toDoubleOrNull()?.let { n -> Vital.entries.firstOrNull { it.key == k }?.inRange(n) ?: true } ?: false)
}

/** "BP 120/80 · Pulse 72 · Temp 37.2° · SpO₂ 98%" from the structured readings. */
@Composable
fun vitalsLine(values: Map<String, Double?>): String {
    fun f(k: String) = values[k]?.let { Fmt.num(it) }
    return listOfNotNull(
        if (f("bpSys") != null && f("bpDia") != null) "${stringResource(R.string.bp_short)} ${f("bpSys")}/${f("bpDia")}" else null,
        f("pulse")?.let { "${stringResource(R.string.pulse_short)} $it" },
        f("temp")?.let { "${stringResource(R.string.temp_short)} $it°" },
        f("spo2")?.let { "SpO₂ $it%" },
        f("rr")?.let { "${stringResource(R.string.rr_short)} $it" },
        f("glucose")?.let { "${stringResource(R.string.glucose_short)} $it" },
        f("weightKg")?.let { "${stringResource(R.string.weight_short)} $it" }
    ).joinToString(" · ")
}

/** The same line from free-form ER and nursing vitals ({"bp":"120/80","hr":84}). */
@Composable
fun looseVitalsLine(v: Map<String, JsonElement>): String = listOfNotNull(
    v.textOf("bp")?.let { "${stringResource(R.string.bp_short)} $it" },
    v.textOf("pulse", "hr")?.let { "${stringResource(R.string.pulse_short)} $it" },
    v.textOf("temp")?.let { "${stringResource(R.string.temp_short)} $it°" },
    v.textOf("spo2")?.let { "SpO₂ $it%" },
    v.textOf("rr")?.let { "${stringResource(R.string.rr_short)} $it" }
).joinToString(" · ")

/** Latest reading per vital with its trend, then the readings in time order. */
@Composable
fun VitalsHistory(rows: List<VitalRow>) {
    if (rows.isEmpty()) { EmptyBox(stringResource(R.string.no_vitals)); return }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(Vital.BpSys, Vital.Pulse, Vital.Temp, Vital.Spo2, Vital.Glucose, Vital.Weight).forEach { v ->
            val last = rows.firstOrNull { it.values[v.key] != null } ?: return@forEach
            val value = last.values[v.key]!!
            val shown = if (v == Vital.BpSys) "${Fmt.num(value)}/${last.values["bpDia"]?.let(Fmt::num) ?: "—"}" else Fmt.num(value)
            val warn = if (v == Vital.BpSys) Vital.abnormal("bpSys", value) || Vital.abnormal("bpDia", last.values["bpDia"]) else Vital.abnormal(v.key, value)
            GlassCard(Modifier.width(132.dp), contentPadding = 12.dp, highlight = if (warn) Hc.colors.warning else null) {
                Text(if (v == Vital.BpSys) stringResource(R.string.bp) else vitalLabel(v), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary)
                Text(shown, style = MaterialTheme.typography.titleLarge, color = if (warn) Hc.colors.warning else Hc.colors.text)
                if (warn) Text(stringResource(R.string.out_of_range), style = MaterialTheme.typography.labelSmall, color = Hc.colors.warning)
                Sparkline(rows.mapNotNull { it.values[v.key] }.take(12).reversed())
            }
        }
    }
    Spacer(Modifier.height(12.dp))
    GlassCard(contentPadding = 12.dp) {
        rows.take(20).forEachIndexed { i, r ->
            if (i > 0) HorizontalDivider(color = Hc.colors.border)
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Row {
                    Text(Fmt.dateTime(r.at), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary, modifier = Modifier.weight(1f))
                    Text(vitalSourceLabel(r.source) + (r.by?.let { " · $it" } ?: ""), style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary)
                }
                Text(vitalsLine(r.values).ifEmpty { "—" }, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.text)
                if (!r.note.isNullOrBlank()) Text(r.note, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
            }
        }
    }
}
