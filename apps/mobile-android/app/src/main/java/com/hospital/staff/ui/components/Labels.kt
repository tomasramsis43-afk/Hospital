package com.hospital.staff.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.hospital.staff.R

/** Server codes shown in the user's language. Unknown codes are shown as sent, never hidden. */

@Composable
fun orderStatusLabel(s: String) = when (s) {
    "pending" -> stringResource(R.string.order_pending)
    "paid" -> stringResource(R.string.order_paid)
    "in_progress" -> stringResource(R.string.order_in_progress)
    "completed" -> stringResource(R.string.order_completed)
    "cancelled" -> stringResource(R.string.order_cancelled)
    else -> s
}

fun orderStatusTone(s: String) = when (s) {
    "completed" -> Tone.Success
    "cancelled" -> Tone.Neutral
    "in_progress" -> Tone.Info
    else -> Tone.Warning
}

@Composable
fun orderTypeLabel(t: String) = when (t) {
    "lab" -> stringResource(R.string.order_type_lab)
    "radiology" -> stringResource(R.string.order_type_radiology)
    "procedure" -> stringResource(R.string.order_type_procedure)
    else -> t
}

@Composable
fun priorityLabel(p: String) = when (p) {
    "stat" -> stringResource(R.string.priority_stat)
    "urgent" -> stringResource(R.string.priority_urgent)
    else -> stringResource(R.string.priority_normal)
}

val ROUTES = listOf("oral", "iv", "im", "sc", "topical", "inhaled", "rectal", "sublingual", "ophthalmic", "otic", "nasal", "other")

@Composable
fun routeLabel(r: String?) = when (r) {
    null, "" -> ""
    "oral" -> stringResource(R.string.route_oral)
    "iv" -> stringResource(R.string.route_iv)
    "im" -> stringResource(R.string.route_im)
    "sc" -> stringResource(R.string.route_sc)
    "topical" -> stringResource(R.string.route_topical)
    "inhaled" -> stringResource(R.string.route_inhaled)
    "rectal" -> stringResource(R.string.route_rectal)
    "sublingual" -> stringResource(R.string.route_sublingual)
    "ophthalmic" -> stringResource(R.string.route_ophthalmic)
    "otic" -> stringResource(R.string.route_otic)
    "nasal" -> stringResource(R.string.route_nasal)
    "other" -> stringResource(R.string.route_other)
    else -> r
}

@Composable
fun rxStatusLabel(s: String) = when (s) {
    "active" -> stringResource(R.string.rx_active)
    "partially_dispensed" -> stringResource(R.string.rx_partial)
    "dispensed" -> stringResource(R.string.rx_dispensed)
    "cancelled" -> stringResource(R.string.rx_cancelled)
    "completed" -> stringResource(R.string.rx_completed)
    else -> s
}

fun rxStatusTone(s: String) = when (s) {
    "active" -> Tone.Info
    "partially_dispensed" -> Tone.Warning
    "dispensed" -> Tone.Success
    "cancelled" -> Tone.Danger
    else -> Tone.Neutral
}

@Composable
fun severityLabel(s: String) = when (s) {
    "contraindicated" -> stringResource(R.string.sev_contraindicated)
    "major" -> stringResource(R.string.sev_major)
    "moderate" -> stringResource(R.string.sev_moderate)
    "minor" -> stringResource(R.string.sev_minor)
    else -> s
}

fun severityTone(s: String) = when (s) {
    "contraindicated", "major" -> Tone.Danger
    "moderate" -> Tone.Warning
    else -> Tone.Info
}

fun isSerious(s: String) = s == "contraindicated" || s == "major"

@Composable
fun queueStatusLabel(s: String?) = when (s) {
    "waiting" -> stringResource(R.string.queue_waiting)
    "called" -> stringResource(R.string.queue_called)
    "in_service" -> stringResource(R.string.queue_in_service)
    else -> s.orEmpty()
}

@Composable
fun genderLabel(g: String?) = when (g) {
    "male" -> stringResource(R.string.male)
    "female" -> stringResource(R.string.female)
    else -> ""
}

@Composable
fun vitalSourceLabel(s: String) = when (s) {
    "clinic" -> stringResource(R.string.source_clinic)
    "nursing" -> stringResource(R.string.source_nursing)
    "er" -> stringResource(R.string.source_er)
    else -> s
}

@Composable
fun labFlagLabel(f: String) = when (f) {
    "critical" -> stringResource(R.string.flag_critical)
    "high" -> stringResource(R.string.flag_high)
    "low" -> stringResource(R.string.flag_low)
    "abnormal" -> stringResource(R.string.flag_abnormal)
    else -> stringResource(R.string.flag_normal)
}

fun labFlagTone(f: String) = when (f) {
    "critical" -> Tone.Danger
    "high", "low", "abnormal" -> Tone.Warning
    else -> Tone.Success
}

@Composable
fun listSep() = stringResource(R.string.list_sep)
