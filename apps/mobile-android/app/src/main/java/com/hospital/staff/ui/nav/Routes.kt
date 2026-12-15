package com.hospital.staff.ui.nav

object Routes {
    const val HOME = "home"
    const val CLINIC = "clinic"
    const val WARD = "ward"
    const val ER = "er"
    const val PATIENTS = "patients"
    const val MORE = "more"
    const val REFERRALS = "referrals"
    const val APPOINTMENTS = "appointments"
    const val SURGERIES = "surgeries"
    const val ALERTS = "alerts"
    const val SETTINGS = "settings"
    const val HANDOVER = "handover"
    /** The ER list opened from another screen (with a back arrow) when ER is not a bottom tab. */
    const val ER_LIST = "er_list"

    const val ENCOUNTER = "encounter/{visitId}"
    const val PATIENT = "patient/{patientId}"
    const val ADMISSION = "admission/{admissionId}"
    const val ER_TICKET = "er/{ticketId}"
    const val SURGERY = "surgery/{surgeryId}"

    fun encounter(visitId: Long) = "encounter/$visitId"
    fun patient(patientId: Long) = "patient/$patientId"
    fun admission(id: Long) = "admission/$id"
    fun erTicket(id: Long) = "er/$id"
    fun surgery(id: Long) = "surgery/$id"

    private val fixed = setOf(HOME, CLINIC, WARD, ER, PATIENTS, MORE, REFERRALS, APPOINTMENTS, SURGERIES, ALERTS, SETTINGS, HANDOVER, ER_LIST)
    private val withId = Regex("^(encounter|patient|admission|er|surgery)/\\d{1,18}$")

    /** Routes another app may open through the launcher intent (notifications): only the app's own screens. */
    fun isKnown(route: String?) = route != null && (route in fixed || withId.matches(route))

    /** ER is its own tab unless the account already has both the clinic and the ward tabs. */
    fun erEntry(access: com.hospital.staff.domain.Access) = if (access.er && !(access.clinic && access.ward)) ER else ER_LIST
}
