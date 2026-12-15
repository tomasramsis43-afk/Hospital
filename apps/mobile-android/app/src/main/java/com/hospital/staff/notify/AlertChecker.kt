package com.hospital.staff.notify

import android.content.Context
import com.hospital.staff.AppContainer
import com.hospital.staff.R
import com.hospital.staff.data.session.SessionState
import com.hospital.staff.domain.Access
import com.hospital.staff.ui.nav.Routes

/** Looks for new work for this account and posts one notification per new item. Used by the worker and in-app polling. */
class AlertChecker(private val context: Context, private val app: AppContainer) {

    data class Counts(val critical: Int = 0, val queue: Int = 0, val handover: Int = 0, val er: Int = 0)

    suspend fun check(notify: Boolean = true): Counts? {
        val user = (app.session.state.value as? SessionState.SignedIn)?.user ?: return null
        val modules = app.clinical.modules().getOrNull()
        val access = Access(user, modules?.disabledModules?.toSet() ?: emptySet())
        val s = app.settings.settings.value
        var counts = Counts()

        if (access.labAlerts) app.clinical.criticalResults().onSuccess { list ->
            counts = counts.copy(critical = list.size)
            val fresh = app.alertState.diff("critical", list.map { it.resultId.toString() }.toSet())
            if (notify && s.notifyCritical) list.filter { it.resultId.toString() in fresh }.forEach { r ->
                Notifier.post(context, Notifier.CH_CRITICAL, 10_000 + r.resultId.toInt(),
                    context.getString(R.string.notify_critical_title),
                    context.getString(R.string.notify_critical_text, r.patientName, r.mrn.orEmpty()),
                    Routes.patient(r.patientId))
            }
        }
        if (access.clinic && access.isDoctor) app.clinical.openVisits(mine = true).onSuccess { list ->
            val waiting = list.filter { it.queueStatus == "waiting" || it.queueStatus == "called" }
            counts = counts.copy(queue = waiting.size)
            val fresh = app.alertState.diff("queue", waiting.map { it.id.toString() }.toSet())
            if (notify && s.notifyQueue && fresh.isNotEmpty()) {
                Notifier.post(context, Notifier.CH_QUEUE, 20_000,
                    context.getString(R.string.notify_queue_title),
                    context.resources.getQuantityString(R.plurals.notify_queue_text, waiting.size, waiting.size),
                    Routes.CLINIC)
            }
        }
        if (access.ward && access.nursingRead) app.clinical.handovers().onSuccess { list ->
            val open = list.filter { it.acknowledgedAt == null && it.createdBy != user.id }
            counts = counts.copy(handover = open.size)
            val fresh = app.alertState.diff("handover", open.map { it.id.toString() }.toSet())
            if (notify && s.notifyWard && access.nursingWrite) open.filter { it.id.toString() in fresh }.forEach { h ->
                Notifier.post(context, Notifier.CH_WARD, 30_000 + h.id.toInt(),
                    context.getString(R.string.notify_handover_title),
                    context.getString(R.string.notify_handover_text, h.createdByName.orEmpty()),
                    Routes.WARD)
            }
        }
        if (access.er) app.clinical.erTickets().onSuccess { list ->
            val waiting = list.filter { it.status == "waiting" }
            counts = counts.copy(er = waiting.size)
            val fresh = app.alertState.diff("er", waiting.map { it.id.toString() }.toSet())
            if (notify && s.notifyEr) waiting.filter { it.id.toString() in fresh }.forEach { t ->
                Notifier.post(context, Notifier.CH_ER, 40_000 + t.id.toInt(),
                    context.getString(R.string.notify_er_title),
                    context.getString(R.string.notify_er_text, t.ticketNumber, t.triageLevel?.toString() ?: "—"),
                    Routes.erTicket(t.id))
            }
        }
        return counts
    }
}
