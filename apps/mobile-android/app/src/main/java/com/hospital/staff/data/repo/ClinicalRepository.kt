package com.hospital.staff.data.repo

import com.hospital.staff.data.model.BedStatusBody
import com.hospital.staff.data.model.BreakGlassRequest
import com.hospital.staff.data.model.ChecklistBody
import com.hospital.staff.data.model.DischargeBody
import com.hospital.staff.data.model.ErCloseBody
import com.hospital.staff.data.model.ErStartBody
import com.hospital.staff.data.model.MarRequest
import com.hospital.staff.data.model.ModulesView
import com.hospital.staff.data.model.NewHandover
import com.hospital.staff.data.model.NewNote
import com.hospital.staff.data.model.NewNursingNote
import com.hospital.staff.data.model.NewOrder
import com.hospital.staff.data.model.NewPrescription
import com.hospital.staff.data.model.NewReferral
import com.hospital.staff.data.model.ReasonBody
import com.hospital.staff.data.model.RxCheckRequest
import com.hospital.staff.data.model.SpecialtyBody
import com.hospital.staff.data.model.StatusChange
import com.hospital.staff.data.model.TriageBody
import com.hospital.staff.data.net.HospitalApi
import java.time.LocalDate
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Every clinical call the app makes, each returning a [Result]. */
class ClinicalRepository(private val api: HospitalApi) {
    @Volatile private var modulesCache: ModulesView? = null

    suspend fun modules(force: Boolean = false): Result<ModulesView> {
        modulesCache?.takeIf { !force }?.let { return Result.success(it) }
        return apiCall { api.modules() }.onSuccess { modulesCache = it }
    }

    suspend fun specialties() = apiCall { api.specialties() }

    // Patients
    suspend fun findPatients(q: String) = apiCall {
        val t = q.trim()
        // A scanned wristband carries the MRN: look it up exactly first.
        if (t.startsWith("MRN", ignoreCase = true)) api.findPatients(null, mrn = t).ifEmpty { api.findPatients(t) } else api.findPatients(t)
    }
    suspend fun patient(id: Long) = apiCall { api.patient(id) }
    suspend fun timeline(id: Long) = apiCall { api.timeline(id) }
    suspend fun patientNotes(id: Long) = apiCall { api.patientNotes(id) }
    suspend fun vitals(id: Long) = apiCall { api.patientVitals(id) }
    suspend fun labResults(id: Long) = apiCall { api.labResults(id) }
    suspend fun radiology(id: Long) = apiCall { api.radiologyReports(id) }
    suspend fun prescriptions(id: Long) = apiCall { api.prescriptions(id) }
    suspend fun breakGlass(id: Long, reason: String) = apiCall { api.breakGlass(id, BreakGlassRequest(reason)); Unit }

    // Clinic
    suspend fun openVisits(mine: Boolean) = apiCall { api.openVisits(if (mine) "1" else null) }
    suspend fun callNext(specialty: String) = apiCall { api.callNext(SpecialtyBody(specialty)) }
    suspend fun encounter(visitId: Long) = apiCall { api.encounter(visitId) }
    suspend fun completeVisit(visitId: Long) = apiCall { api.completeVisit(visitId); Unit }
    suspend fun recordVitals(visitId: Long, values: Map<String, JsonElement>) = apiCall { api.recordVitals(visitId, JsonObject(values)); Unit }
    suspend fun createNote(note: NewNote) = apiCall { api.createNote(note) }
    suspend fun createOrder(order: NewOrder) = apiCall { api.createOrder(order); Unit }
    suspend fun setOrderStatus(orderId: Long, status: String, note: String? = null) = apiCall { api.orderStatus(orderId, StatusChange(status, note)); Unit }
    suspend fun refer(referral: NewReferral) = apiCall { api.createReferral(referral) }
    suspend fun referralsInbox() = apiCall { api.referrals("1") }
    suspend fun setReferralStatus(id: Long, status: String, note: String?) = apiCall { api.referralStatus(id, StatusChange(status, note)); Unit }

    // Prescriptions
    suspend fun formulary(q: String) = apiCall { api.formulary(q) }
    suspend fun checkPrescription(req: RxCheckRequest) = apiCall { api.checkPrescription(req) }
    suspend fun prescribe(rx: NewPrescription) = apiCall { api.createPrescription(rx) }
    suspend fun cancelPrescription(id: String, reason: String) = apiCall { api.cancelPrescription(id, ReasonBody(reason)); Unit }
    suspend fun mar(patientId: Long) = apiCall { api.mar(patientId) }
    suspend fun administer(req: MarRequest) = apiCall { api.administer(req); Unit }

    // Lab alerts
    suspend fun criticalResults() = apiCall { api.criticalResults() }

    // Inpatient
    suspend fun beds() = apiCall { api.beds() }
    suspend fun setBedStatus(id: Long, status: String) = apiCall { api.bedStatus(id, BedStatusBody(status)); Unit }
    suspend fun admissions() = apiCall { api.admissions() }
    suspend fun admission(id: Long) = apiCall { api.admission(id) }
    suspend fun discharge(id: Long, reason: String, type: String) = apiCall { api.discharge(id, DischargeBody(reason, type)) }
    suspend fun nursingNotes(id: Long) = apiCall { api.nursingNotes(id) }
    suspend fun addNursingNote(id: Long, note: NewNursingNote) = apiCall { api.addNursingNote(id, note); Unit }
    suspend fun handovers() = apiCall { api.handovers() }
    suspend fun createHandover(h: NewHandover) = apiCall { api.createHandover(h); Unit }
    suspend fun acknowledgeHandover(id: Long) = apiCall { api.acknowledgeHandover(id); Unit }

    // Emergency
    suspend fun erTickets() = apiCall { api.erTickets() }
    suspend fun erTicket(id: Long) = apiCall { api.erTicket(id) }
    suspend fun triage(id: Long, body: TriageBody) = apiCall { api.triage(id, body); Unit }
    suspend fun startTreatment(id: Long) = apiCall { api.startTreatment(id, ErStartBody()); Unit }
    suspend fun closeTicket(id: Long, status: String, disposition: String?) = apiCall { api.closeTicket(id, ErCloseBody(status, disposition)); Unit }

    // Appointments and operating rooms
    suspend fun appointments(date: LocalDate) = apiCall { api.appointments(date.toString()) }
    suspend fun surgeries(date: LocalDate) = apiCall { api.surgeries(date.toString()) }
    suspend fun surgery(id: Long) = apiCall { api.surgery(id) }
    suspend fun signChecklist(id: Long, stage: String, items: List<String>) = apiCall { api.signChecklist(id, ChecklistBody(stage, items)); Unit }
}
